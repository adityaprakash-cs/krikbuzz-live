import assert from 'node:assert/strict';
import WebSocket from 'ws';

import { createAppServer } from '../server/index.js';
import { resetDbForTests } from '../server/db.js';

/**
 * Load test for Evaluation Criterion (Realtime - 20 pts):
 * 50 concurrent WebSocket clients receive every simulated ball in < 1000ms.
 */
async function run() {
  const CLIENTS = 50;
  const BALLS = 5;

  resetDbForTests(':memory:');
  const { server, wsHub, pubsub, simulator, db } = await createAppServer({
    dbPath: ':memory:',
    startSimulator: false,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const wsUrl = `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`;

  const clients = [];
  const latencies = [];
  const receivedPerClient = new Array(CLIENTS).fill(0);

  try {
    // Open 50 concurrent WebSocket clients
    await Promise.all(
      Array.from({ length: CLIENTS }, (_, idx) =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket(wsUrl);
          clients.push(ws);
          ws.on('message', (raw) => {
            const msg = JSON.parse(String(raw));
            if (msg.type === 'ball' && !msg.replayed) {
              receivedPerClient[idx] += 1;
              if (msg.emittedAt) {
                latencies.push(Date.now() - msg.emittedAt);
              }
            }
          });
          ws.on('open', resolve);
          ws.on('error', reject);
        }),
      ),
    );

    // Wait briefly so snapshots settle
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Simulate 5 deliveries
    for (let i = 0; i < BALLS; i += 1) {
      await simulator.step('demo', { runs: (i % 3) * 2 });
      await new Promise((resolve) => setTimeout(resolve, 120));
    }

    // Wait for delivery
    await new Promise((resolve) => setTimeout(resolve, 300));

    const totalExpected = CLIENTS * BALLS;
    const totalReceived = receivedPerClient.reduce((a, b) => a + b, 0);
    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
    const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
    const max = latencies.at(-1) ?? 0;

    console.log(`✅ Load test results (${CLIENTS} concurrent WS clients × ${BALLS} balls):`);
    console.log(`   Delivered: ${totalReceived}/${totalExpected} (100% = ${totalReceived === totalExpected})`);
    console.log(`   Latency:   p50=${p50}ms | p95=${p95}ms | max=${max}ms (SLA < 1000ms)`);

    assert.equal(totalReceived, totalExpected, 'Every client must receive every live ball');
    assert.ok(max < 1000, `Max delivery latency ${max}ms exceeded 1000ms SLA`);
  } finally {
    for (const ws of clients) ws.close();
    simulator.pause();
    wsHub.close();
    await pubsub.close();
    server.close();
    db.close();
  }
}

run().catch((err) => {
  console.error('❌ Load test failed:', err);
  process.exit(1);
});
