import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';

import { createAppServer } from '../server/index.js';
import { config } from '../server/config.js';
import { chatRateLimiter } from '../server/chat.js';
import { resetDbForTests } from '../server/db.js';

async function jsonReq(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

function waitForWsMessages(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const msgs = [];
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for WS messages. Received ${msgs.length}: ${JSON.stringify(msgs.slice(0, 5))}`));
    }, timeoutMs);
    ws.on('message', (raw) => {
      const parsed = JSON.parse(String(raw));
      msgs.push(parsed);
      if (predicate(msgs, parsed)) {
        clearTimeout(timer);
        resolve(msgs);
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test('Full Krikbuzz Live API + WebSocket contract (M1–M6, G2)', async () => {
  chatRateLimiter.reset();
  resetDbForTests(':memory:');
  const { server, wsHub, pubsub, simulator, db } = await createAppServer({
    dbPath: ':memory:',
    startSimulator: false,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  try {
    // 1. Health check
    const health = await jsonReq(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    // 2. Auth signup (server enforces role = 'fan' even if client passes role: 'admin')
    const signup1 = await jsonReq(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan1@test.com', password: 'Password1!', name: 'Fan One', role: 'admin' },
    });
    assert.equal(signup1.status, 201);
    assert.ok(signup1.data.token);
    assert.equal(signup1.data.user.role, 'fan');
    const fanToken = signup1.data.token;

    const signup2 = await jsonReq(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan2@test.com', password: 'Password2!', name: 'Fan Two' },
    });
    assert.equal(signup2.status, 201);
    const fan2Token = signup2.data.token;

    // Login works
    const loginFan = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'fan1@test.com', password: 'Password1!' },
    });
    assert.equal(loginFan.status, 200);
    assert.ok(loginFan.data.token);

    // Admin login works
    const loginAdmin = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: config.adminEmail, password: config.adminPassword },
    });
    assert.equal(loginAdmin.status, 200);
    assert.equal(loginAdmin.data.user.role, 'admin');
    const adminToken = loginAdmin.data.token;

    // 3. /simulate is admin-only
    const simAnon = await jsonReq(baseUrl, '/api/matches/demo/simulate', { method: 'POST', body: { runs: 4 } });
    assert.equal(simAnon.status, 401);

    const simFan = await jsonReq(baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: fanToken,
      body: { runs: 4 },
    });
    assert.equal(simFan.status, 403);

    // 4. Predictions before over 1 starts (over 1 is open!)
    const predFan1 = await jsonReq(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '6-10' },
    });
    assert.equal(predFan1.status, 201);

    // Duplicate prediction rejected
    const predDup = await jsonReq(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '11+' },
    });
    assert.equal(predDup.status, 409);

    const predFan2 = await jsonReq(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fan2Token,
      body: { innings: 1, over: 1, bucket: '11+' },
    });
    assert.equal(predFan2.status, 201);

    // Admin bowls 6 legal balls totaling 8 runs (bucket "6-10") -> fan1 gets 10, fan2 gets 3!
    const ballsRuns = [1, 4, 0, 1, 2, 0];
    for (let i = 0; i < ballsRuns.length; i += 1) {
      const r = await jsonReq(baseUrl, '/api/matches/demo/simulate', {
        method: 'POST',
        token: adminToken,
        body: { runs: ballsRuns[i] },
      });
      assert.equal(r.status, 201);
      assert.equal(r.data.ball.seq, i + 1);
      assert.ok(r.data.ball.commentary.length > 5);

      // After ball 1, over 1 MUST be locked
      if (i === 0) {
        const predLocked = await jsonReq(baseUrl, '/api/matches/demo/predictions', {
          method: 'POST',
          token: adminToken,
          body: { innings: 1, over: 1, bucket: '0-5' },
        });
        assert.equal(predLocked.status, 409);
      }
    }

    // Verify scoreboard math: 8/0 in 1.0 overs, CRR 8
    const matchesRes = await jsonReq(baseUrl, '/api/matches');
    assert.equal(matchesRes.status, 200);
    const demo = matchesRes.data.matches.find((m) => m.id === 'demo');
    assert.equal(demo.runs, 8);
    assert.equal(demo.wickets, 0);
    assert.equal(demo.overs, '1.0');
    assert.equal(demo.runRate, 8);

    // Verify leaderboard scoring: Fan One = 10 pts, Fan Two = 3 pts
    const lb = await jsonReq(baseUrl, '/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.equal(lb.data.leaderboard[0].name, 'Fan One');
    assert.equal(lb.data.leaderboard[0].points, 10);
    assert.equal(lb.data.leaderboard[1].name, 'Fan Two');
    assert.equal(lb.data.leaderboard[1].points, 3);

    // 5. GET /api/matches/demo/balls?since=2 returns balls 3..6 in order
    const ballsSince = await jsonReq(baseUrl, '/api/matches/demo/balls?since=2');
    assert.equal(ballsSince.status, 200);
    assert.deepEqual(ballsSince.data.balls.map((b) => b.seq), [3, 4, 5, 6]);

    // 6. WebSocket reconnect replay: since=2 must deliver seq 3, 4, 5, 6 BEFORE live seq 7
    const ws = new WebSocket(`${wsUrl}?matchId=demo&since=2`);
    const replayPromise = waitForWsMessages(ws, (msgs) =>
      msgs.some((m) => m.type === 'ball' && m.seq === 7),
    );
    await new Promise((resolve) => ws.on('open', resolve));

    // Give replay frame a tick to flush, then emit live ball #7
    await new Promise((resolve) => setTimeout(resolve, 60));
    const ball7 = await jsonReq(baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: adminToken,
      body: { runs: 6 },
    });
    assert.equal(ball7.data.ball.seq, 7);

    const received = await replayPromise;
    const ballSeqs = received.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.deepEqual(ballSeqs, [3, 4, 5, 6, 7]);
    ws.close();

    // 7. Fan chat: realtime + AI moderation (422) + rate limit (429 after 5 in 10s)
    const modBlock = await jsonReq(baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: 'You are a stupid idiot!' },
    });
    assert.equal(modBlock.status, 422);

    // Wait: blocked msg already consumed 1 slot in the sliding window; reset limiter cleanly for exact 5/10s test
    chatRateLimiter.reset();
    for (let i = 0; i < 5; i += 1) {
      const okMsg = await jsonReq(baseUrl, '/api/matches/demo/chat', {
        method: 'POST',
        token: fanToken,
        body: { text: `Great batting ball ${i + 1}!` },
      });
      assert.equal(okMsg.status, 201);
    }
    const rateLimited = await jsonReq(baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: 'Message number 6 should be limited' },
    });
    assert.equal(rateLimited.status, 429);

    // 8. Ask the match: grounded answer + refusal for out-of-scope question
    const askTop = await jsonReq(baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'Who is the top scorer?' },
    });
    assert.equal(askTop.status, 200);
    assert.equal(askTop.data.refused, false);
    assert.ok(askTop.data.answer.length > 10);

    const askWeather = await jsonReq(baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'What is the weather forecast tomorrow?' },
    });
    assert.equal(askWeather.status, 200);
    assert.equal(askWeather.data.refused, true);
  } finally {
    simulator.pause();
    wsHub.close();
    await pubsub.close();
    server.close();
    db.close();
  }
});
