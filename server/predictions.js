import crypto from 'node:crypto';
import { getBucketForRuns, scorePredictionBucket } from './cricket.js';

const VALID_BUCKETS = new Set(['0-5', '6-10', '11+']);

export function submitPrediction(db, { matchId, userId, innings, over, bucket }) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) {
    return { status: 404, error: 'Match not found.' };
  }

  const inningsNum = Number(innings);
  const overNum = Number(over);
  const normalizedBucket = String(bucket || '').trim();

  if (!Number.isInteger(inningsNum) || (inningsNum !== 1 && inningsNum !== 2)) {
    return { status: 400, error: 'innings must be 1 or 2.' };
  }
  if (!Number.isInteger(overNum) || overNum < 1 || overNum > match.overs_limit) {
    return {
      status: 400,
      error: `over must be an integer between 1 and ${match.overs_limit}.`,
    };
  }
  if (!VALID_BUCKETS.has(normalizedBucket)) {
    return { status: 400, error: 'bucket must be one of "0-5", "6-10", or "11+".' };
  }

  if (match.status === 'completed') {
    return { status: 409, error: 'Match is completed. Wait for the next match cycle.' };
  }

  // Cannot predict an innings that already finished
  if (inningsNum < match.current_innings) {
    return { status: 409, error: `Innings ${inningsNum} has already finished.` };
  }

  // Lock check: once ANY ball in (matchCycle, innings, over) exists, that over is locked!
  const startedRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM balls
       WHERE match_id = ? AND match_cycle = ? AND innings = ? AND over_num = ?`,
    )
    .get(matchId, match.current_cycle, inningsNum, overNum);

  if (startedRow.c > 0) {
    return {
      status: 409,
      error: `Predictions for innings ${inningsNum}, over ${overNum} are locked because the over has already started.`,
      code: 'OVER_LOCKED',
    };
  }

  const now = new Date().toISOString();
  const id = `pred-${crypto.randomUUID()}`;

  try {
    db.prepare(`
      INSERT INTO predictions (
        id, match_id, match_cycle, user_id, innings, over_num,
        bucket, status, points_awarded, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)
    `).run(id, matchId, match.current_cycle, userId, inningsNum, overNum, normalizedBucket, now);
  } catch (err) {
    if (String(err.message).includes('UNIQUE constraint failed')) {
      return {
        status: 409,
        error: `You already submitted a prediction for innings ${inningsNum}, over ${overNum}.`,
        code: 'DUPLICATE_PREDICTION',
      };
    }
    throw err;
  }

  return {
    status: 201,
    prediction: {
      id,
      matchId,
      matchCycle: match.current_cycle,
      userId,
      innings: inningsNum,
      over: overNum,
      bucket: normalizedBucket,
      status: 'pending',
      pointsAwarded: 0,
      createdAt: now,
    },
  };
}

export function scoreOverPredictions(db, matchId, matchCycle, innings, overNum) {
  const overBalls = db
    .prepare(
      `SELECT total_runs FROM balls
       WHERE match_id = ? AND match_cycle = ? AND innings = ? AND over_num = ?`,
    )
    .all(matchId, matchCycle, innings, overNum);

  if (overBalls.length === 0) return { scoredCount: 0, actualRuns: 0, actualBucket: null };

  const actualRuns = overBalls.reduce((sum, b) => sum + b.total_runs, 0);
  const actualBucket = getBucketForRuns(actualRuns);
  const pending = db
    .prepare(
      `SELECT id, user_id, bucket FROM predictions
       WHERE match_id = ? AND match_cycle = ? AND innings = ? AND over_num = ? AND status = 'pending'`,
    )
    .all(matchId, matchCycle, innings, overNum);

  const now = new Date().toISOString();
  const updateStmt = db.prepare(`
    UPDATE predictions
    SET status = 'scored',
        actual_runs = ?,
        actual_bucket = ?,
        points_awarded = ?,
        scored_at = ?
    WHERE id = ?
  `);

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const p of pending) {
      const pts = scorePredictionBucket(p.bucket, actualBucket);
      updateStmt.run(actualRuns, actualBucket, pts, now, p.id);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return {
    scoredCount: pending.length,
    actualRuns,
    actualBucket,
    leaderboard: getLeaderboard(db, matchId),
  };
}

export function getLeaderboard(db, matchId, limit = 25) {
  const rows = db
    .prepare(
      `SELECT u.id AS userId,
              u.name AS name,
              COALESCE(SUM(p.points_awarded), 0) AS points,
              SUM(CASE WHEN p.status = 'scored' AND p.points_awarded = 10 THEN 1 ELSE 0 END) AS exactHits,
              SUM(CASE WHEN p.status = 'scored' AND p.points_awarded = 3 THEN 1 ELSE 0 END) AS closeHits,
              SUM(CASE WHEN p.status = 'scored' THEN 1 ELSE 0 END) AS scoredPredictions,
              COUNT(p.id) AS totalPredictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ?
       GROUP BY u.id
       ORDER BY points DESC, exactHits DESC, closeHits DESC, u.name ASC
       LIMIT ?`,
    )
    .all(matchId, limit);

  return rows.map((r, i) => ({
    rank: i + 1,
    userId: r.userId,
    name: r.name,
    points: r.points,
    exactHits: r.exactHits,
    closeHits: r.closeHits,
    scoredPredictions: r.scoredPredictions,
    totalPredictions: r.totalPredictions,
  }));
}

export function getUserPredictions(db, matchId, userId) {
  const rows = db
    .prepare(
      `SELECT id, match_id AS matchId, match_cycle AS matchCycle,
              innings, over_num AS over, bucket, status,
              actual_runs AS actualRuns, actual_bucket AS actualBucket,
              points_awarded AS pointsAwarded, created_at AS createdAt, scored_at AS scoredAt
       FROM predictions
       WHERE match_id = ? AND user_id = ?
       ORDER BY match_cycle DESC, innings DESC, over_num DESC
       LIMIT 30`,
    )
    .all(matchId, userId);

  return rows;
}
