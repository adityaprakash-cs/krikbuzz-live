import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';

import { config, getActiveLLMProvider } from './config.js';
import { getDb, seedInitialData } from './db.js';
import {
  createAuthMiddleware,
  hashPassword,
  verifyPassword,
  signToken,
  sanitizeUser,
} from './auth.js';
import { PubSubBus } from './pubsub.js';
import { MatchWsHub } from './wsHub.js';
import { MatchSimulator } from './simulator.js';
import { buildScoreboard, formatBallRow } from './cricket.js';
import { submitPrediction, getLeaderboard, getUserPredictions } from './predictions.js';
import { postChatMessage, getChatHistory } from './chat.js';
import { askTheMatch } from './ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function createAppServer({
  dbPath,
  startSimulator = config.simulatorEnabled,
  simulatorIntervalMs = config.simulatorIntervalMs,
  redisUrl = config.redisUrl,
} = {}) {
  const db = getDb(dbPath);
  seedInitialData(db);

  const pubsub = new PubSubBus(redisUrl);
  await pubsub.init();

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '256kb' }));

  const server = http.createServer(app);
  const wsHub = new MatchWsHub(server, { getDb: () => db, pubsub });
  const simulator = new MatchSimulator({
    getDb: () => db,
    wsHub,
    matchId: 'demo',
    intervalMs: simulatorIntervalMs,
  });

  const { requireAuth, optionalAuth, requireAdmin } = createAuthMiddleware(() => db);

  // ---------- Health ----------
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      instanceId: config.instanceId,
      pubsubMode: pubsub.mode,
      aiProvider: getActiveLLMProvider(),
      simulatorRunning: simulator.isRunning(),
      timestamp: new Date().toISOString(),
    });
  });

  // ---------- Auth (M1) ----------
  app.post('/api/auth/signup', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Please provide a valid email address.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (!name || name.length < 2 || name.length > 60) {
      return res.status(400).json({ error: 'Name must be between 2 and 60 characters.' });
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const id = `user-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    // Always enforce role = 'fan' on public signup (never trust client-supplied role!)
    db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, created_at)
      VALUES (?, ?, ?, ?, 'fan', ?)
    `).run(id, email, name, hashPassword(password), now);

    const user = sanitizeUser({ id, email, name, role: 'fan', created_at: now });
    const token = signToken(user);
    return res.status(201).json({ token, user });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const row = db
      .prepare('SELECT id, email, name, password_hash, role, created_at FROM users WHERE email = ?')
      .get(email);
    if (!row || !verifyPassword(password, row.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = sanitizeUser(row);
    const token = signToken(user);
    return res.json({ token, user });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // ---------- Matches & Live Feed (M2) ----------
  app.get('/api/matches', (_req, res) => {
    const rows = db.prepare('SELECT id FROM matches ORDER BY id ASC').all();
    const matches = rows.map((r) => {
      const sb = buildScoreboard(db, r.id);
      return {
        ...sb,
        id: r.id,
        viewers: wsHub.getViewerCount(r.id),
      };
    });
    res.json({ matches });
  });

  app.get('/api/matches/:id', (req, res) => {
    const matchId = req.params.id;
    const scoreboard = buildScoreboard(db, matchId);
    if (!scoreboard) return res.status(404).json({ error: 'Match not found.' });

    const recentRows = db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT 30
         ) ORDER BY seq ASC`,
      )
      .all(matchId);

    const summaries = db
      .prepare(
        `SELECT id, match_id AS matchId, match_cycle AS matchCycle, innings,
                batting_team AS battingTeam, bowling_team AS bowlingTeam,
                total_runs AS totalRuns, wickets, overs, headline,
                highlights_json, source, created_at AS createdAt
         FROM innings_summaries
         WHERE match_id = ? AND match_cycle = ?
         ORDER BY innings ASC`,
      )
      .all(matchId, scoreboard.matchCycle)
      .map((s) => ({
        ...s,
        highlights: JSON.parse(s.highlights_json),
      }));

    res.json({
      match: { ...scoreboard, id: matchId, viewers: wsHub.getViewerCount(matchId) },
      scoreboard,
      recentBalls: recentRows.map(formatBallRow),
      inningsSummaries: summaries,
      simulatorRunning: simulator.isRunning(),
      aiProvider: getActiveLLMProvider(),
    });
  });

  app.get('/api/matches/:id/balls', (req, res) => {
    const matchId = req.params.id;
    const match = db.prepare('SELECT id, last_seq FROM matches WHERE id = ?').get(matchId);
    if (!match) return res.status(404).json({ error: 'Match not found.' });

    const sinceRaw = req.query.since;
    const since = sinceRaw !== undefined && sinceRaw !== '' ? Number(sinceRaw) : 0;
    if (!Number.isFinite(since) || since < 0) {
      return res.status(400).json({ error: 'Query param "since" must be a non-negative integer.' });
    }

    const rows = db
      .prepare(
        `SELECT * FROM balls
         WHERE match_id = ? AND seq > ?
         ORDER BY seq ASC`,
      )
      .all(matchId, Math.floor(since));

    res.json({
      matchId,
      since: Math.floor(since),
      lastSeq: match.last_seq,
      balls: rows.map(formatBallRow),
    });
  });

  // ---------- Predictions & Leaderboard (M4) ----------
  app.post('/api/matches/:id/predictions', requireAuth, (req, res) => {
    const result = submitPrediction(db, {
      matchId: req.params.id,
      userId: req.user.id,
      innings: req.body?.innings,
      over: req.body?.over,
      bucket: req.body?.bucket,
    });
    if (result.error) {
      return res.status(result.status).json({ error: result.error, code: result.code });
    }
    return res.status(201).json({ prediction: result.prediction });
  });

  app.get('/api/matches/:id/predictions/me', requireAuth, (req, res) => {
    const matchId = req.params.id;
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(matchId);
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    res.json({ predictions: getUserPredictions(db, matchId, req.user.id) });
  });

  app.get('/api/matches/:id/leaderboard', (req, res) => {
    const matchId = req.params.id;
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(matchId);
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    res.json({ matchId, leaderboard: getLeaderboard(db, matchId) });
  });

  // ---------- Fan Chat (M5) ----------
  app.get('/api/matches/:id/chat', (req, res) => {
    const matchId = req.params.id;
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(matchId);
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    res.json({ matchId, messages: getChatHistory(db, matchId, req.query.limit || 50) });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
    const matchId = req.params.id;
    const result = await postChatMessage(db, {
      matchId,
      user: req.user,
      text: req.body?.text,
    });

    if (result.error) {
      if (result.status === 429 && result.retryAfterSeconds) {
        res.set('Retry-After', String(result.retryAfterSeconds));
      }
      return res.status(result.status).json({
        error: result.error,
        code: result.code,
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }

    await wsHub.publishEvent(matchId, {
      type: 'chat',
      matchId,
      message: result.message,
    });

    return res.status(201).json({
      message: result.message,
      remaining: result.remaining,
    });
  });

  // ---------- Ask the Match (M6b) ----------
  app.post('/api/matches/:id/ask', optionalAuth, async (req, res) => {
    const matchId = req.params.id;
    const question = String(req.body?.question || '').trim();
    if (!question) {
      return res.status(400).json({ error: 'Please provide a question.' });
    }
    const result = await askTheMatch(db, matchId, question);
    return res.json(result);
  });

  // ---------- Admin Simulate (M1 + simulator control) ----------
  app.post('/api/matches/:id/simulate', requireAdmin, async (req, res) => {
    const matchId = req.params.id;
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(matchId);
    if (!match) return res.status(404).json({ error: 'Match not found.' });

    const action = req.body?.action;
    if (action === 'pause') {
      simulator.pause();
      return res.json({ status: 'paused', simulatorRunning: false });
    }
    if (action === 'start') {
      simulator.start();
      return res.json({ status: 'running', simulatorRunning: true });
    }

    const result = await simulator.step(matchId, req.body || {});
    if (!result) return res.status(500).json({ error: 'Failed to simulate delivery.' });
    return res.status(201).json({
      ball: result.ball,
      scoreboard: result.scoreboard,
      completedOver: result.completedOver,
      inningsEnded: result.inningsEnded,
      simulatorRunning: simulator.isRunning(),
    });
  });

  // Seed initial opening balls if DB is brand new so first visitor immediately sees rich data
  const initialBallCount = db
    .prepare('SELECT COUNT(*) AS c FROM balls WHERE match_id = ?')
    .get('demo').c;
  if (initialBallCount === 0 && startSimulator) {
    for (let i = 0; i < 4; i += 1) {
      // synchronous delivery seed without waiting for external network
      await simulator.step('demo');
    }
  }

  // ---------- Serve Built Frontend SPA ----------
  const distDir = path.resolve(__dirname, '../dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false }));
    app.get(/^(?!\/api\/|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Error handler
  app.use((err, _req, res, _next) => {
    console.error('[server] unhandled error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  if (startSimulator) {
    simulator.start();
  }

  return { app, server, db, wsHub, pubsub, simulator };
}

// Start when executed directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  createAppServer().then(({ server, simulator, wsHub, pubsub, db }) => {
    server.listen(config.port, '0.0.0.0', () => {
      console.log(`🏏 Krikbuzz Live server listening on http://localhost:${config.port}`);
      console.log(`   WebSocket hub: ws://localhost:${config.port}/ws?matchId=demo&since=0`);
      console.log(`   AI provider:   ${getActiveLLMProvider()}`);
      console.log(`   Pub/Sub mode:  ${pubsub.mode}`);
      console.log(`   Admin login:   ${config.adminEmail}`);
    });

    const shutdown = async () => {
      console.log('\nShutting down Krikbuzz Live...');
      simulator.pause();
      wsHub.close();
      await pubsub.close();
      server.close(() => {
        try {
          db.close();
        } catch {
          // ignore
        }
        process.exit(0);
      });
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
}
