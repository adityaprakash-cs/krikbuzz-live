import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatOvers,
  getBucketForRuns,
  scorePredictionBucket,
  computeInningsStats,
} from '../server/cricket.js';
import {
  generateLocalCommentary,
  answerFromSnapshot,
  moderateChatMessage,
  numbersAreGrounded,
} from '../server/ai.js';
import { SlidingWindowRateLimiter } from '../server/chat.js';
import { hashPassword, verifyPassword, signToken, verifyToken } from '../server/auth.js';

test('formatOvers counts legal balls only', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(1), '0.1');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(13), '2.1');
});

test('prediction buckets and scoring follow exact 10/3/0 rules', () => {
  assert.equal(getBucketForRuns(0), '0-5');
  assert.equal(getBucketForRuns(5), '0-5');
  assert.equal(getBucketForRuns(6), '6-10');
  assert.equal(getBucketForRuns(10), '6-10');
  assert.equal(getBucketForRuns(11), '11+');
  assert.equal(getBucketForRuns(24), '11+');

  assert.equal(scorePredictionBucket('0-5', '0-5'), 10);
  assert.equal(scorePredictionBucket('6-10', '6-10'), 10);
  assert.equal(scorePredictionBucket('11+', '11+'), 10);

  assert.equal(scorePredictionBucket('0-5', '6-10'), 3);
  assert.equal(scorePredictionBucket('6-10', '0-5'), 3);
  assert.equal(scorePredictionBucket('6-10', '11+'), 3);
  assert.equal(scorePredictionBucket('11+', '6-10'), 3);

  assert.equal(scorePredictionBucket('0-5', '11+'), 0);
  assert.equal(scorePredictionBucket('11+', '0-5'), 0);
});

test('computeInningsStats handles wides, no-balls, wickets, overs, and run rate', () => {
  const balls = [
    { over_num: 1, legal: 1, runs_batter: 4, extras: 0, extra_type: null, total_runs: 4, wicket: 0, batter: 'A', non_striker: 'B', bowler: 'X' },
    { over_num: 1, legal: 0, runs_batter: 0, extras: 1, extra_type: 'wd', total_runs: 1, wicket: 0, batter: 'A', non_striker: 'B', bowler: 'X' },
    { over_num: 1, legal: 0, runs_batter: 0, extras: 1, extra_type: 'nb', total_runs: 1, wicket: 0, batter: 'A', non_striker: 'B', bowler: 'X' },
    { over_num: 1, legal: 1, runs_batter: 6, extras: 0, extra_type: null, total_runs: 6, wicket: 0, batter: 'A', non_striker: 'B', bowler: 'X' },
    { over_num: 1, legal: 1, runs_batter: 0, extras: 0, extra_type: null, total_runs: 0, wicket: 1, wicket_type: 'bowled', dismissed_batter: 'A', batter: 'A', non_striker: 'B', bowler: 'X' },
  ];

  const stats = computeInningsStats(balls, 5);
  assert.equal(stats.runs, 12);
  assert.equal(stats.wickets, 1);
  assert.equal(stats.legalBalls, 3);
  assert.equal(stats.overs, '0.3');
  assert.equal(stats.runRate, 24);
  assert.equal(stats.fours, 1);
  assert.equal(stats.sixes, 1);
  assert.equal(stats.extras.total, 2);
  assert.equal(stats.extras.wides, 1);
  assert.equal(stats.extras.noBalls, 1);
  assert.equal(stats.nextPredictableOver, 2);
  assert.equal(stats.batters.find((b) => b.name === 'A').runs, 10);
  assert.equal(stats.batters.find((b) => b.name === 'A').balls, 4); // wide doesn't count as ball faced
  assert.equal(stats.bowlers.find((b) => b.name === 'X').wickets, 1);
});

test('auth password hashing and JWT verification work securely', () => {
  const hash = hashPassword('Secret123!');
  assert.equal(verifyPassword('Secret123!', hash), true);
  assert.equal(verifyPassword('WrongPass', hash), false);

  const token = signToken({ id: 'u1', email: 'fan@test.com', name: 'Fan', role: 'fan' });
  const claims = verifyToken(token);
  assert.equal(claims.sub, 'u1');
  assert.equal(claims.role, 'fan');

  // Tampered token rejected
  assert.equal(verifyToken(`${token.slice(0, -2)}xx`), null);
});

test('chat sliding-window rate limiter enforces 5 messages per 10 seconds', () => {
  const limiter = new SlidingWindowRateLimiter(5, 10_000);
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i += 1) {
    assert.equal(limiter.check('u1', t0 + i * 500).allowed, true);
  }
  const sixth = limiter.check('u1', t0 + 3000);
  assert.equal(sixth.allowed, false);
  assert.ok(sixth.retryAfterSeconds >= 1);

  // Different user unaffected
  assert.equal(limiter.check('u2', t0 + 3000).allowed, true);

  // Window expires cleanly
  assert.equal(limiter.check('u1', t0 + 10_001).allowed, true);
});

test('AI moderation blocks abuse & obfuscated profanity but allows cricket banter', async () => {
  assert.equal((await moderateChatMessage('What a glorious six by Rohit!')).allowed, true);
  assert.equal((await moderateChatMessage('Terrible shot, should have defended.')).allowed, true);
  assert.equal((await moderateChatMessage('You are an idiot loser')).allowed, false);
  assert.equal((await moderateChatMessage('f*** you')).allowed, false);
  assert.equal((await moderateChatMessage('I will kill you')).allowed, false);
  assert.equal((await moderateChatMessage('Click free crypto telegram link')).allowed, false);
});

test('AI commentary and Ask the Match stay grounded and refuse out-of-scope questions', () => {
  const line = generateLocalCommentary({
    seq: 7,
    batter: 'V. Kohli',
    bowler: 'J. Bumrah',
    runsBatter: 4,
    extras: 0,
    extraType: null,
    wicket: false,
  });
  assert.match(line, /Kohli/);
  assert.match(line, /Bumrah/);

  const snap = {
    title: 'Mumbai Mavericks vs Bengaluru Royals',
    status: 'live',
    innings: 1,
    battingTeam: 'Mumbai Mavericks',
    bowlingTeam: 'Bengaluru Royals',
    runs: 28,
    wickets: 1,
    overs: '2.0',
    runRate: 14,
    totalBallsRecorded: 12,
    fours: 3,
    sixes: 2,
    currentInningsFours: 3,
    currentInningsSixes: 2,
    extras: { total: 1, wides: 1, noBalls: 0, byes: 0, legByes: 0 },
    topScorer: { name: 'R. Sharma', team: 'Mumbai Mavericks', innings: 1, runs: 22, balls: 8, fours: 2, sixes: 2, strikeRate: 275 },
    topWicketTaker: { name: 'M. Siraj', team: 'Bengaluru Royals', innings: 1, wickets: 1, runs: 10, overs: '1.0', economy: 10 },
    batters: [{ name: 'R. Sharma', team: 'Mumbai Mavericks', innings: 1, runs: 22, balls: 8, fours: 2, sixes: 2, strikeRate: 275, out: false }],
    bowlers: [{ name: 'M. Siraj', team: 'Bengaluru Royals', innings: 1, wickets: 1, runs: 10, overs: '1.0', economy: 10 }],
    innings1Summary: { fallOfWickets: [], oversBreakdown: [] },
    innings2Summary: { fallOfWickets: [], oversBreakdown: [] },
    recentBalls: [],
    leaderboard: [],
  };

  const topQ = answerFromSnapshot('Who is the top scorer?', snap);
  assert.equal(topQ.refused, false);
  assert.match(topQ.answer, /R\. Sharma/);
  assert.match(topQ.answer, /22/);

  const weatherQ = answerFromSnapshot('What is the weather forecast tomorrow?', snap);
  assert.equal(weatherQ.refused, true);

  const salaryQ = answerFromSnapshot('What is Sharma salary in the auction?', snap);
  assert.equal(salaryQ.refused, true);

  // Numeric grounding verifier catches hallucinated speeds/numbers
  assert.equal(numbersAreGrounded('R. Sharma hit 22 off 8 balls', snap), true);
  assert.equal(numbersAreGrounded('Bowled at 149.3 km/h and hit 108 meters', snap), false);
});
