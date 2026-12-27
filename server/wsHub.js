import { WebSocketServer, WebSocket } from 'ws';
import { formatBallRow, buildScoreboard } from './cricket.js';

/**
 * WebSocket Hub for /ws?matchId=<id>&since=<seq>
 *
 * Guarantees for reconnecting clients (M3):
 * 1. Register client in `replaying` state BEFORE reading missed balls from DB.
 * 2. Any live event arriving during replay is buffered in `client.queue`.
 * 3. Send every stored ball with `seq > since` strictly ordered ascending.
 * 4. Drain `client.queue`, deduplicating any ball with `seq <= lastSentSeq`.
 * 5. Switch to direct live fan-out so zero balls are ever dropped or duplicated.
 */
export class MatchWsHub {
  constructor(server, { getDb, pubsub }) {
    this.getDb = getDb;
    this.pubsub = pubsub;
    this.rooms = new Map(); // matchId -> Set<clientState>
    this.subscribedMatches = new Set();

    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      maxPayload: 64 * 1024,
    });

    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));

    // Keepalive heartbeat every 25s to clean up dead mobile sockets
    this.heartbeatTimer = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (ws.isAlive === false) {
          ws.terminate();
          continue;
        }
        ws.isAlive = false;
        ws.ping();
      }
    }, 25_000);
    this.heartbeatTimer.unref?.();
  }

  async ensureMatchSubscribed(matchId) {
    if (this.subscribedMatches.has(matchId)) return;
    this.subscribedMatches.add(matchId);
    const channel = `krikbuzz:match:${matchId}`;
    await this.pubsub.subscribe(channel, (event) => {
      this.fanOutLocal(matchId, event);
    });
  }

  async publishEvent(matchId, event) {
    await this.ensureMatchSubscribed(matchId);
    const channel = `krikbuzz:match:${matchId}`;
    await this.pubsub.publish(channel, event);
  }

  fanOutLocal(matchId, event) {
    const clients = this.rooms.get(matchId);
    if (!clients || clients.size === 0) return;

    const payload = JSON.stringify(event);
    for (const client of clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;

      if (client.replaying) {
        client.queue.push(event);
        continue;
      }

      if (event.type === 'ball') {
        if (event.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = event.seq;
      }

      client.ws.send(payload);
    }
  }

  async handleConnection(ws, req) {
    let url;
    try {
      url = new URL(req.url || '/ws', 'http://localhost');
    } catch {
      ws.close(1008, 'Invalid URL');
      return;
    }

    const matchId = (url.searchParams.get('matchId') || 'demo').trim();
    const sinceRaw = url.searchParams.get('since');
    const sinceParsed = sinceRaw !== null && sinceRaw !== '' ? Number(sinceRaw) : null;
    const since = sinceParsed !== null && Number.isFinite(sinceParsed) && sinceParsed >= 0
      ? Math.floor(sinceParsed)
      : null;

    const db = this.getDb();
    const match = db.prepare('SELECT id, last_seq FROM matches WHERE id = ?').get(matchId);
    if (!match) {
      ws.send(JSON.stringify({ type: 'error', error: `Match "${matchId}" not found.` }));
      ws.close(1008, 'Match not found');
      return;
    }

    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    await this.ensureMatchSubscribed(matchId);

    const client = {
      ws,
      matchId,
      replaying: true,
      queue: [],
      lastSentSeq: since ?? -1,
    };

    if (!this.rooms.has(matchId)) {
      this.rooms.set(matchId, new Set());
    }
    this.rooms.get(matchId).add(client);

    const cleanup = () => {
      const room = this.rooms.get(matchId);
      if (room) {
        room.delete(client);
        if (room.size === 0) this.rooms.delete(matchId);
      }
      this.broadcastViewerCountDebounced(matchId);
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg?.type === 'ping') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
          }
        }
      } catch {
        // ignore invalid client frame
      }
    });

    // Replay missed balls strictly in ascending sequence order BEFORE live events.
    // If no `since` parameter was given, still send current snapshot + last 25 balls for fast initial render.
    const replayRows =
      since !== null
        ? db
            .prepare(
              `SELECT * FROM balls
               WHERE match_id = ? AND seq > ?
               ORDER BY seq ASC`,
            )
            .all(matchId, since)
        : db
            .prepare(
              `SELECT * FROM (
                 SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT 25
               ) ORDER BY seq ASC`,
            )
            .all(matchId);

    const currentScoreboard = buildScoreboard(db, matchId);

    if (ws.readyState === WebSocket.OPEN) {
      // Send replay balls directly in exact ascending order
      for (const row of replayRows) {
        const formatted = formatBallRow(row);
        if (formatted.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = formatted.seq;
        ws.send(JSON.stringify({ ...formatted, replayed: true }));
      }

      // Send authoritative current snapshot once replay finishes
      ws.send(
        JSON.stringify({
          type: 'snapshot',
          matchId,
          scoreboard: currentScoreboard,
          replayedCount: replayRows.length,
          lastSeq: match.last_seq,
          viewers: this.getViewerCount(matchId),
        }),
      );

      // Flush any live events buffered during replay, deduplicating by seq
      const pending = client.queue;
      client.queue = [];
      client.replaying = false;

      for (const event of pending) {
        if (event.type === 'ball') {
          if (event.seq <= client.lastSentSeq) continue;
          client.lastSentSeq = event.seq;
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(event));
        }
      }
    } else {
      client.replaying = false;
      client.queue = [];
    }

    this.broadcastViewerCountDebounced(matchId);
  }

  getViewerCount(matchId) {
    return this.rooms.get(matchId)?.size || 0;
  }

  broadcastViewerCountDebounced(matchId) {
    if (!this._viewerTimers) this._viewerTimers = new Map();
    if (this._viewerTimers.has(matchId)) return;
    const t = setTimeout(() => {
      this._viewerTimers.delete(matchId);
      const room = this.rooms.get(matchId);
      if (!room || room.size === 0) return;
      const msg = JSON.stringify({
        type: 'viewers',
        matchId,
        count: room.size,
      });
      for (const c of room) {
        if (c.ws.readyState === WebSocket.OPEN && !c.replaying) {
          c.ws.send(msg);
        }
      }
    }, 250);
    t.unref?.();
    this._viewerTimers.set(matchId, t);
  }

  close() {
    clearInterval(this.heartbeatTimer);
    for (const ws of this.wss.clients) {
      ws.close(1001, 'Server shutting down');
    }
    this.wss.close();
  }
}
