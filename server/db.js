import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { hashPassword } from './auth.js';

let dbInstance = null;

export function getDb(customPath) {
  if (dbInstance && !customPath) return dbInstance;
  const targetPath = customPath || config.dbPath;
  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function resetDbForTests(customPath = ':memory:') {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
  }
  const db = getDb(customPath);
  dbInstance = db;
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'fan' CHECK(role IN ('fan', 'admin')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      team_a TEXT NOT NULL,
      team_b TEXT NOT NULL,
      short_a TEXT NOT NULL,
      short_b TEXT NOT NULL,
      venue TEXT NOT NULL,
      overs_limit INTEGER NOT NULL DEFAULT 5,
      status TEXT NOT NULL DEFAULT 'live' CHECK(status IN ('live', 'innings_break', 'completed')),
      current_cycle INTEGER NOT NULL DEFAULT 1,
      current_innings INTEGER NOT NULL DEFAULT 1,
      target INTEGER,
      last_seq INTEGER NOT NULL DEFAULT 0,
      batting_team TEXT NOT NULL,
      bowling_team TEXT NOT NULL,
      winner TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS balls (
      seq INTEGER NOT NULL,
      match_id TEXT NOT NULL,
      match_cycle INTEGER NOT NULL DEFAULT 1,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      ball_in_over INTEGER NOT NULL,
      legal INTEGER NOT NULL CHECK(legal IN (0, 1)),
      runs_batter INTEGER NOT NULL DEFAULT 0,
      extras INTEGER NOT NULL DEFAULT 0,
      extra_type TEXT,
      total_runs INTEGER NOT NULL DEFAULT 0,
      wicket INTEGER NOT NULL DEFAULT 0 CHECK(wicket IN (0, 1)),
      wicket_type TEXT,
      dismissed_batter TEXT,
      batter TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      commentary TEXT NOT NULL,
      commentary_source TEXT NOT NULL DEFAULT 'grounded-local',
      created_at TEXT NOT NULL,
      PRIMARY KEY (match_id, seq),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_innings_seq
      ON balls(match_id, match_cycle, innings, seq);

    CREATE TABLE IF NOT EXISTS predictions (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      match_cycle INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'scored')),
      actual_runs INTEGER,
      actual_bucket TEXT,
      points_awarded INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      scored_at TEXT,
      UNIQUE(match_id, match_cycle, user_id, innings, over_num),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_predictions_lookup
      ON predictions(match_id, match_cycle, innings, over_num, status);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_chat_match_time
      ON chat_messages(match_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      match_cycle INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      batting_team TEXT NOT NULL,
      bowling_team TEXT NOT NULL,
      total_runs INTEGER NOT NULL,
      wickets INTEGER NOT NULL,
      overs TEXT NOT NULL,
      headline TEXT NOT NULL,
      highlights_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'grounded-local',
      created_at TEXT NOT NULL,
      UNIQUE(match_id, match_cycle, innings),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );
  `);
}

export function seedInitialData(db) {
  const now = new Date().toISOString();

  // Seed admin user (never created via public signup)
  const existingAdmin = db.prepare('SELECT id FROM users WHERE email = ?').get(config.adminEmail);
  if (!existingAdmin) {
    db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, created_at)
      VALUES (?, ?, ?, ?, 'admin', ?)
    `).run(
      'user-admin-seed',
      config.adminEmail,
      config.adminName,
      hashPassword(config.adminPassword),
      now,
    );
  }

  // Seed demo match (always live, id = "demo")
  const existingDemo = db.prepare('SELECT id FROM matches WHERE id = ?').get('demo');
  if (!existingDemo) {
    db.prepare(`
      INSERT INTO matches (
        id, title, team_a, team_b, short_a, short_b, venue, overs_limit,
        status, current_cycle, current_innings, target, last_seq,
        batting_team, bowling_team, winner, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'live', 1, 1, NULL, 0, ?, ?, NULL, ?, ?)
    `).run(
      'demo',
      'Mumbai Mavericks vs Bengaluru Royals',
      'Mumbai Mavericks',
      'Bengaluru Royals',
      'MUM',
      'BLR',
      'Wankhede Stadium, Mumbai',
      config.matchOversLimit,
      'Mumbai Mavericks',
      'Bengaluru Royals',
      now,
      now,
    );
  }

  // Seed a couple of realistic fan accounts + starter leaderboard only if empty
  const chatCount = db.prepare('SELECT COUNT(*) AS c FROM chat_messages WHERE match_id = ?').get('demo').c;
  const fanSeeds = [
    { id: 'user-fan-seed-1', email: 'arjun.seed@krikbuzz.live', name: 'Arjun M.' },
    { id: 'user-fan-seed-2', email: 'priya.seed@krikbuzz.live', name: 'Priya S.' },
    { id: 'user-fan-seed-3', email: 'rohan.seed@krikbuzz.live', name: 'Rohan K.' },
  ];
  const randomSeedPass = hashPassword(crypto.randomBytes(24).toString('hex'));
  for (const f of fanSeeds) {
    const exists = db.prepare('SELECT id FROM users WHERE id = ?').get(f.id);
    if (!exists) {
      db.prepare(`
        INSERT OR IGNORE INTO users (id, email, name, password_hash, role, created_at)
        VALUES (?, ?, ?, ?, 'fan', ?)
      `).run(f.id, f.email, f.name, randomSeedPass, now);
    }
  }

  if (chatCount === 0) {
    const seedMessages = [
      { user: fanSeeds[0], text: 'Wankhede atmosphere is electric tonight! Who takes the powerplay?' },
      { user: fanSeeds[1], text: 'Calling 11+ in the next over, the pitch looks like a belter.' },
    ];
    const insertChat = db.prepare(`
      INSERT INTO chat_messages (id, match_id, user_id, user_name, user_role, text, created_at)
      VALUES (?, 'demo', ?, ?, 'fan', ?, ?)
    `);
    seedMessages.forEach((m, i) => {
      insertChat.run(
        `chat-seed-${i + 1}`,
        m.user.id,
        m.user.name,
        m.text,
        new Date(Date.now() - (seedMessages.length - i) * 15_000).toISOString(),
      );
    });
  }
}
