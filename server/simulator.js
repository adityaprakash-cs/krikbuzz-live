import { recordDelivery } from './cricket.js';
import { scoreOverPredictions } from './predictions.js';
import { generateAICommentary, generateInningsSummary } from './ai.js';
import { config } from './config.js';

/**
 * Always-live match simulator driving the `demo` match (<= 3s per ball, looping forever).
 * Also exposes `step()` for admin manual simulation (`POST /api/matches/:id/simulate`).
 */
export class MatchSimulator {
  constructor({ getDb, wsHub, matchId = 'demo', intervalMs = config.simulatorIntervalMs }) {
    this.getDb = getDb;
    this.wsHub = wsHub;
    this.matchId = matchId;
    this.intervalMs = Math.min(intervalMs, 3000);
    this.timer = null;
    this.running = false;
    this.busy = false;
  }

  /**
   * Records a single ball, immediately broadcasts it over WS, scores completed overs,
   * triggers G2 innings summary if an innings ended, and asynchronously upgrades
   * ball commentary via LLM without blocking the live feed.
   */
  async step(matchId = this.matchId, override = {}) {
    const db = this.getDb();
    const result = recordDelivery(db, matchId, override);
    if (!result) return null;

    const {
      ball,
      scoreboard,
      completedOver,
      inningsEnded,
      completedInningsNumber,
      matchCycle,
    } = result;

    // 1. Immediately broadcast the ball (< 5ms fan-out, never waiting on AI!)
    await this.wsHub.publishEvent(matchId, {
      ...ball,
      emittedAt: Date.now(),
    });

    // 2. If an over just finished (6 legal balls), atomically score predictions & broadcast leaderboard
    if (completedOver !== null) {
      const scored = scoreOverPredictions(
        db,
        matchId,
        matchCycle,
        ball.innings,
        completedOver,
      );
      await this.wsHub.publishEvent(matchId, {
        type: 'prediction_update',
        matchId,
        matchCycle,
        innings: ball.innings,
        completedOver,
        actualRuns: scored.actualRuns,
        actualBucket: scored.actualBucket,
        scoredCount: scored.scoredCount,
        leaderboard: scored.leaderboard,
      });
    }

    // 3. Fire-and-forget async AI commentary upgrade (M6a: never blocks live feed!)
    generateAICommentary(ball)
      .then(async (enhanced) => {
        if (enhanced.source !== 'grounded-local' && enhanced.text !== ball.commentary) {
          db.prepare(
            `UPDATE balls SET commentary = ?, commentary_source = ?
             WHERE match_id = ? AND seq = ?`,
          ).run(enhanced.text, enhanced.source, matchId, ball.seq);

          await this.wsHub.publishEvent(matchId, {
            type: 'commentary_update',
            matchId,
            seq: ball.seq,
            commentary: enhanced.text,
            commentarySource: enhanced.source,
          });
        }
      })
      .catch(() => {
        // non-fatal
      });

    // 4. Fire-and-forget G2 AI innings summary when an innings ends
    if (inningsEnded && completedInningsNumber) {
      generateInningsSummary(db, matchId, matchCycle, completedInningsNumber)
        .then(async (summary) => {
          if (summary) {
            await this.wsHub.publishEvent(matchId, {
              type: 'innings_summary',
              matchId,
              summary,
            });
          }
        })
        .catch(() => {
          // non-fatal
        });
    }

    return { ball, scoreboard, completedOver, inningsEnded };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(async () => {
      if (this.busy || !this.running) return;
      this.busy = true;
      try {
        await this.step(this.matchId);
      } catch (err) {
        console.error('[simulator] tick failed:', err.message);
      } finally {
        this.busy = false;
      }
    }, this.intervalMs);
    this.timer.unref?.();
    console.log(`[simulator] Started match="${this.matchId}" every ${this.intervalMs}ms`);
  }

  pause() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    console.log(`[simulator] Paused match="${this.matchId}"`);
  }

  isRunning() {
    return this.running;
  }
}
