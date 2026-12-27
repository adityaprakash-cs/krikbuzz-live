import { generateLocalCommentary } from './ai.js';

export const TEAMS = {
  'Mumbai Mavericks': {
    short: 'MUM',
    batters: [
      'R. Sharma',
      'I. Kishan',
      'S. Yadav',
      'T. Varma',
      'H. Pandya',
      'T. David',
      'N. Wadhera',
      'P. Chawla',
      'J. Bumrah',
      'G. Coetzee',
      'A. Madhwal',
    ],
    bowlers: ['J. Bumrah', 'H. Pandya', 'G. Coetzee', 'P. Chawla', 'A. Madhwal'],
  },
  'Bengaluru Royals': {
    short: 'BLR',
    batters: [
      'V. Kohli',
      'F. du Plessis',
      'R. Patidar',
      'G. Maxwell',
      'C. Green',
      'D. Karthik',
      'M. Lomror',
      'K. Sharma',
      'M. Siraj',
      'Y. Dayal',
      'L. Ferguson',
    ],
    bowlers: ['M. Siraj', 'Y. Dayal', 'L. Ferguson', 'G. Maxwell', 'C. Green'],
  },
};

export function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

export function getBucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function bucketDistance(a, b) {
  const order = ['0-5', '6-10', '11+'];
  const ia = order.indexOf(a);
  const ib = order.indexOf(b);
  if (ia === -1 || ib === -1) return 99;
  return Math.abs(ia - ib);
}

export function scorePredictionBucket(predicted, actualBucket) {
  const dist = bucketDistance(predicted, actualBucket);
  if (dist === 0) return 10;
  if (dist === 1) return 3;
  return 0;
}

export function formatBallRow(row) {
  if (!row) return null;
  return {
    type: 'ball',
    seq: row.seq,
    matchId: row.match_id,
    matchCycle: row.match_cycle,
    innings: row.innings,
    over: row.over_num,
    ballInOver: row.ball_in_over,
    displayOver: `${row.over_num - 1}.${row.legal ? row.ball_in_over : row.ball_in_over}`,
    legal: Boolean(row.legal),
    runsBatter: row.runs_batter,
    runs: row.total_runs,
    extras: row.extras,
    extraType: row.extra_type || null,
    totalRuns: row.total_runs,
    wicket: Boolean(row.wicket),
    wicketType: row.wicket_type || null,
    dismissedBatter: row.dismissed_batter || null,
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    commentary: row.commentary,
    commentarySource: row.commentary_source || 'grounded-local',
    timestamp: row.created_at,
  };
}

/**
 * Pure, authoritative cricket stats & scoreboard calculator built ONLY from persisted balls.
 */
export function computeInningsStats(balls, oversLimit = 5) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let fours = 0;
  let sixes = 0;
  let dots = 0;
  const extras = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  const batters = new Map();
  const bowlers = new Map();
  const fallOfWickets = [];
  const overSummaries = new Map();

  const ensureBatter = (name) => {
    if (!batters.has(name)) {
      batters.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        out: false,
        dismissal: 'not out',
      });
    }
    return batters.get(name);
  };

  const ensureBowler = (name) => {
    if (!bowlers.has(name)) {
      bowlers.set(name, {
        name,
        legalBalls: 0,
        overs: '0.0',
        runs: 0,
        wickets: 0,
        economy: 0,
        wides: 0,
        noBalls: 0,
      });
    }
    return bowlers.get(name);
  };

  for (const b of balls) {
    const runsBatter = b.runs_batter ?? b.runsBatter ?? 0;
    const extraRuns = b.extras ?? 0;
    const extraType = b.extra_type ?? b.extraType ?? null;
    const totalRuns = b.total_runs ?? b.totalRuns ?? runsBatter + extraRuns;
    const isLegal = Boolean(b.legal);
    const isWicket = Boolean(b.wicket);
    const overNum = b.over_num ?? b.over ?? 1;
    const batterName = b.batter;
    const bowlerName = b.bowler;

    runs += totalRuns;
    if (isLegal) legalBalls += 1;

    if (extraRuns > 0) {
      extras.total += extraRuns;
      if (extraType === 'wd') extras.wides += extraRuns;
      else if (extraType === 'nb') extras.noBalls += extraRuns;
      else if (extraType === 'b') extras.byes += extraRuns;
      else if (extraType === 'lb') extras.legByes += extraRuns;
    }

    const batter = ensureBatter(batterName);
    if (b.non_striker || b.nonStriker) ensureBatter(b.non_striker || b.nonStriker);
    batter.runs += runsBatter;
    if (extraType !== 'wd') batter.balls += 1;
    if (runsBatter === 4) {
      batter.fours += 1;
      fours += 1;
    }
    if (runsBatter === 6) {
      batter.sixes += 1;
      sixes += 1;
    }
    if (totalRuns === 0 && isLegal && !isWicket) dots += 1;

    const bowler = ensureBowler(bowlerName);
    if (isLegal) bowler.legalBalls += 1;
    if (extraType !== 'b' && extraType !== 'lb') {
      bowler.runs += totalRuns;
    }
    if (extraType === 'wd') bowler.wides += extraRuns;
    if (extraType === 'nb') bowler.noBalls += extraRuns;

    if (isWicket) {
      wickets += 1;
      const wType = b.wicket_type ?? b.wicketType ?? 'caught';
      const dismissedName = b.dismissed_batter ?? b.dismissedBatter ?? batterName;
      const dismissed = ensureBatter(dismissedName);
      dismissed.out = true;
      dismissed.dismissal = `${wType} b ${bowlerName}`;
      if (wType !== 'run out') bowler.wickets += 1;
      fallOfWickets.push({
        wicket: wickets,
        runs,
        overs: formatOvers(legalBalls),
        batter: dismissedName,
        bowler: bowlerName,
        type: wType,
      });
    }

    if (!overSummaries.has(overNum)) {
      overSummaries.set(overNum, {
        over: overNum,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        bowler: bowlerName,
        balls: [],
      });
    }
    const os = overSummaries.get(overNum);
    os.runs += totalRuns;
    if (isWicket) os.wickets += 1;
    if (isLegal) os.legalBalls += 1;
    os.balls.push(formatBallChip(b));
  }

  const batterList = Array.from(batters.values()).map((bt) => ({
    ...bt,
    strikeRate: bt.balls > 0 ? Number(((bt.runs / bt.balls) * 100).toFixed(1)) : 0,
  }));

  const bowlerList = Array.from(bowlers.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy: bw.legalBalls > 0 ? Number(((bw.runs / bw.legalBalls) * 6).toFixed(2)) : 0,
  }));

  const runRate = legalBalls > 0 ? Number(((runs / legalBalls) * 6).toFixed(2)) : 0;
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsIntoCurrentOver = legalBalls % 6;
  const currentOverNum = completedOvers + 1;
  const isAllOut = wickets >= 10;
  const isOversComplete = legalBalls >= oversLimit * 6;

  // Next predictable over: fans can predict any upcoming over that has NOT started yet.
  // Before 0.1 of over 1, over 1 is open; once 0.1 is bowled, over 2 is the next predictable over.
  const nextPredictableOver =
    ballsIntoCurrentOver === 0 && !overSummaries.has(currentOverNum)
      ? currentOverNum
      : currentOverNum + 1;

  const overList = Array.from(overSummaries.values()).sort((a, b) => a.over - b.over);

  return {
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate,
    fours,
    sixes,
    dots,
    extras,
    batters: batterList,
    bowlers: bowlerList,
    fallOfWickets,
    oversBreakdown: overList,
    currentOver: Math.min(currentOverNum, oversLimit),
    ballsIntoCurrentOver,
    nextPredictableOver: nextPredictableOver <= oversLimit ? nextPredictableOver : null,
    isAllOut,
    isOversComplete,
  };
}

export function formatBallChip(b) {
  const isWicket = Boolean(b.wicket);
  const extraType = b.extra_type ?? b.extraType ?? null;
  const totalRuns = b.total_runs ?? b.totalRuns ?? 0;
  if (isWicket) return 'W';
  if (extraType === 'wd') return totalRuns > 1 ? `${totalRuns}wd` : 'Wd';
  if (extraType === 'nb') return totalRuns > 1 ? `${totalRuns}nb` : 'Nb';
  if (extraType === 'lb') return `${totalRuns}lb`;
  if (extraType === 'b') return `${totalRuns}b`;
  return String(totalRuns);
}

/**
 * Derive current crease state (striker, non-striker, bowler, next over/ball) from persisted balls.
 */
export function deriveCreaseState(balls, battingTeam, bowlingTeam) {
  const batSquad = TEAMS[battingTeam]?.batters || TEAMS['Mumbai Mavericks'].batters;
  const bowlSquad = TEAMS[bowlingTeam]?.bowlers || TEAMS['Bengaluru Royals'].bowlers;

  let strikerIdx = 0;
  let nonStrikerIdx = 1;
  let nextBatterIdx = 2;
  let legalBalls = 0;
  let lastBowler = null;

  for (let i = 0; i < balls.length; i += 1) {
    const b = balls[i];
    const isLegal = Boolean(b.legal);
    const isWicket = Boolean(b.wicket);
    const runsBatter = b.runs_batter ?? b.runsBatter ?? 0;
    const extraType = b.extra_type ?? b.extraType ?? null;
    const extraRuns = b.extras ?? 0;

    if (isWicket) {
      if (nextBatterIdx < batSquad.length) {
        strikerIdx = nextBatterIdx;
        nextBatterIdx += 1;
      }
    } else {
      // Rotate strike on odd batter runs or odd byes/leg-byes
      const rotateRuns =
        extraType === 'b' || extraType === 'lb' ? extraRuns : runsBatter;
      if (rotateRuns % 2 === 1) {
        [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
      }
    }

    if (isLegal) {
      legalBalls += 1;
      if (legalBalls % 6 === 0) {
        [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
        lastBowler = b.bowler;
      }
    }
  }

  const overNum = Math.floor(legalBalls / 6) + 1;
  const ballInOver = (legalBalls % 6) + 1;
  const bowler = bowlSquad[(overNum - 1) % bowlSquad.length];

  return {
    striker: batSquad[Math.min(strikerIdx, batSquad.length - 1)],
    nonStriker: batSquad[Math.min(nonStrikerIdx, batSquad.length - 1)],
    bowler: bowler === lastBowler ? bowlSquad[overNum % bowlSquad.length] : bowler,
    overNum,
    ballInOver,
    legalBalls,
  };
}

/**
 * Compute full live match scoreboard (including both innings summaries & chase equation).
 */
export function buildScoreboard(db, matchId) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) return null;

  const cycleBalls = db
    .prepare(
      `SELECT * FROM balls
       WHERE match_id = ? AND match_cycle = ?
       ORDER BY seq ASC`,
    )
    .all(matchId, match.current_cycle);

  const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
  const inn2Balls = cycleBalls.filter((b) => b.innings === 2);

  const inn1Stats = computeInningsStats(inn1Balls, match.overs_limit);
  const inn2Stats = computeInningsStats(inn2Balls, match.overs_limit);

  const activeBalls = match.current_innings === 1 ? inn1Balls : inn2Balls;
  const activeStats = match.current_innings === 1 ? inn1Stats : inn2Stats;
  const crease = deriveCreaseState(activeBalls, match.batting_team, match.bowling_team);

  const recentOverBalls = activeBalls
    .filter((b) => b.over_num === Math.max(1, activeStats.oversBreakdown.at(-1)?.over || 1))
    .map((b) => ({
      seq: b.seq,
      label: formatBallChip(b),
      wicket: Boolean(b.wicket),
      runs: b.total_runs,
      legal: Boolean(b.legal),
    }));

  const strikerStats = activeStats.batters.find((bt) => bt.name === crease.striker) || {
    name: crease.striker,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    strikeRate: 0,
  };
  const nonStrikerStats = activeStats.batters.find((bt) => bt.name === crease.nonStriker) || {
    name: crease.nonStriker,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    strikeRate: 0,
  };
  const bowlerStats = activeStats.bowlers.find((bw) => bw.name === crease.bowler) || {
    name: crease.bowler,
    overs: '0.0',
    runs: 0,
    wickets: 0,
    economy: 0,
  };

  let requiredRuns = null;
  let remainingBalls = null;
  let requiredRunRate = null;
  if (match.current_innings === 2 && match.target != null) {
    requiredRuns = Math.max(0, match.target - activeStats.runs);
    remainingBalls = Math.max(0, match.overs_limit * 6 - activeStats.legalBalls);
    requiredRunRate =
      remainingBalls > 0 ? Number(((requiredRuns / remainingBalls) * 6).toFixed(2)) : 0;
  }

  return {
    matchId: match.id,
    title: match.title,
    venue: match.venue,
    status: match.status,
    matchCycle: match.current_cycle,
    oversLimit: match.overs_limit,
    innings: match.current_innings,
    teamA: match.team_a,
    teamB: match.team_b,
    shortA: match.short_a,
    shortB: match.short_b,
    battingTeam: match.batting_team,
    bowlingTeam: match.bowling_team,
    battingShort: TEAMS[match.batting_team]?.short || match.short_a,
    bowlingShort: TEAMS[match.bowling_team]?.short || match.short_b,
    runs: activeStats.runs,
    wickets: activeStats.wickets,
    legalBalls: activeStats.legalBalls,
    overs: activeStats.overs,
    runRate: activeStats.runRate,
    target: match.target,
    requiredRuns,
    remainingBalls,
    requiredRunRate,
    winner: match.winner,
    lastSeq: match.last_seq,
    currentOver: activeStats.currentOver,
    nextPredictableOver: match.status === 'live' ? activeStats.nextPredictableOver : null,
    striker: strikerStats,
    nonStriker: nonStrikerStats,
    bowler: bowlerStats,
    recentOver: recentOverBalls,
    fours: activeStats.fours,
    sixes: activeStats.sixes,
    extras: activeStats.extras,
    innings1: {
      team: match.team_a,
      short: match.short_a,
      runs: inn1Stats.runs,
      wickets: inn1Stats.wickets,
      overs: inn1Stats.overs,
      runRate: inn1Stats.runRate,
      legalBalls: inn1Stats.legalBalls,
      batters: inn1Stats.batters,
      bowlers: inn1Stats.bowlers,
      fallOfWickets: inn1Stats.fallOfWickets,
      extras: inn1Stats.extras,
      oversBreakdown: inn1Stats.oversBreakdown,
    },
    innings2: {
      team: match.team_b,
      short: match.short_b,
      runs: inn2Stats.runs,
      wickets: inn2Stats.wickets,
      overs: inn2Stats.overs,
      runRate: inn2Stats.runRate,
      legalBalls: inn2Stats.legalBalls,
      batters: inn2Stats.batters,
      bowlers: inn2Stats.bowlers,
      fallOfWickets: inn2Stats.fallOfWickets,
      extras: inn2Stats.extras,
      oversBreakdown: inn2Stats.oversBreakdown,
    },
  };
}

/**
 * Generates a realistic T20-style ball outcome.
 */
export function rollRealisticBall(override = {}) {
  if (override && typeof override === 'object' && Object.keys(override).length > 0) {
    const hasExplicitOutcome =
      override.runs !== undefined ||
      override.runsBatter !== undefined ||
      override.wicket !== undefined ||
      override.extraType !== undefined;

    if (hasExplicitOutcome) {
      const extraType = override.extraType || null;
      const legal = extraType !== 'wd' && extraType !== 'nb';
      const wicket = Boolean(override.wicket);
      const runsBatter = wicket
        ? 0
        : Number(override.runsBatter ?? (extraType ? 0 : override.runs ?? 0));
      const extras =
        override.extras !== undefined
          ? Number(override.extras)
          : extraType
            ? Number(override.runs || 1)
            : 0;
      return {
        legal,
        runsBatter: Math.max(0, runsBatter),
        extras: Math.max(0, extras),
        extraType,
        wicket,
        wicketType: wicket ? override.wicketType || 'caught' : null,
      };
    }
  }

  const r = Math.random();
  if (r < 0.065) {
    const wTypes = ['caught', 'bowled', 'lbw', 'caught behind', 'run out'];
    return {
      legal: true,
      runsBatter: 0,
      extras: 0,
      extraType: null,
      wicket: true,
      wicketType: wTypes[Math.floor(Math.random() * wTypes.length)],
    };
  }
  if (r < 0.115) {
    const isWide = Math.random() < 0.65;
    return {
      legal: false,
      runsBatter: 0,
      extras: 1,
      extraType: isWide ? 'wd' : 'nb',
      wicket: false,
      wicketType: null,
    };
  }
  if (r < 0.36) return { legal: true, runsBatter: 0, extras: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.68) return { legal: true, runsBatter: 1, extras: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.80) return { legal: true, runsBatter: 2, extras: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.82) return { legal: true, runsBatter: 3, extras: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.93) return { legal: true, runsBatter: 4, extras: 0, extraType: null, wicket: false, wicketType: null };
  return { legal: true, runsBatter: 6, extras: 0, extraType: null, wicket: false, wicketType: null };
}

/**
 * Persists the next delivery atomically, advances innings/cycle as needed,
 * and returns the ball payload + events to emit.
 */
export function recordDelivery(db, matchId, override = {}) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) return null;

  const now = new Date().toISOString();

  // Handle seamless transition from innings break or completed match so demo loops forever with strictly increasing seq!
  let currentMatch = match;
  if (currentMatch.status === 'innings_break') {
    db.prepare(`
      UPDATE matches
      SET status = 'live',
          current_innings = 2,
          batting_team = team_b,
          bowling_team = team_a,
          updated_at = ?
      WHERE id = ?
    `).run(now, matchId);
    currentMatch = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  } else if (currentMatch.status === 'completed') {
    db.prepare(`
      UPDATE matches
      SET status = 'live',
          current_cycle = current_cycle + 1,
          current_innings = 1,
          target = NULL,
          batting_team = team_a,
          bowling_team = team_b,
          winner = NULL,
          updated_at = ?
      WHERE id = ?
    `).run(now, matchId);
    currentMatch = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  }

  const inningsBalls = db
    .prepare(
      `SELECT * FROM balls
       WHERE match_id = ? AND match_cycle = ? AND innings = ?
       ORDER BY seq ASC`,
    )
    .all(matchId, currentMatch.current_cycle, currentMatch.current_innings);

  const crease = deriveCreaseState(
    inningsBalls,
    currentMatch.batting_team,
    currentMatch.bowling_team,
  );
  const outcome = rollRealisticBall(override);
  const nextSeq = currentMatch.last_seq + 1;
  const totalRuns = outcome.runsBatter + outcome.extras;
  const batter = override.batter || crease.striker;
  const bowler = override.bowler || crease.bowler;
  const dismissedBatter = outcome.wicket ? batter : null;

  const baseBall = {
    seq: nextSeq,
    matchId,
    matchCycle: currentMatch.current_cycle,
    innings: currentMatch.current_innings,
    over: crease.overNum,
    ballInOver: outcome.legal ? crease.ballInOver : crease.ballInOver,
    legal: outcome.legal,
    runsBatter: outcome.runsBatter,
    extras: outcome.extras,
    extraType: outcome.extraType,
    totalRuns,
    wicket: outcome.wicket,
    wicketType: outcome.wicketType,
    dismissedBatter,
    batter,
    nonStriker: crease.nonStriker,
    bowler,
  };

  // Grounded instant line of commentary (never blocks live feed!)
  const instantCommentary = generateLocalCommentary(baseBall);

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(`
      INSERT INTO balls (
        seq, match_id, match_cycle, innings, over_num, ball_in_over,
        legal, runs_batter, extras, extra_type, total_runs,
        wicket, wicket_type, dismissed_batter, batter, non_striker, bowler,
        commentary, commentary_source, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'grounded-local', ?)
    `).run(
      nextSeq,
      matchId,
      currentMatch.current_cycle,
      currentMatch.current_innings,
      crease.overNum,
      baseBall.ballInOver,
      outcome.legal ? 1 : 0,
      outcome.runsBatter,
      outcome.extras,
      outcome.extraType,
      totalRuns,
      outcome.wicket ? 1 : 0,
      outcome.wicketType,
      dismissedBatter,
      batter,
      crease.nonStriker,
      bowler,
      instantCommentary,
      now,
    );

    db.prepare('UPDATE matches SET last_seq = ?, updated_at = ? WHERE id = ?').run(
      nextSeq,
      now,
      matchId,
    );
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  // Recompute innings stats after persisting
  const updatedInningsBalls = db
    .prepare(
      `SELECT * FROM balls
       WHERE match_id = ? AND match_cycle = ? AND innings = ?
       ORDER BY seq ASC`,
    )
    .all(matchId, currentMatch.current_cycle, currentMatch.current_innings);
  const stats = computeInningsStats(updatedInningsBalls, currentMatch.overs_limit);

  const completedOver =
    outcome.legal && stats.legalBalls > 0 && stats.legalBalls % 6 === 0
      ? crease.overNum
      : null;

  let inningsEnded = false;
  let matchEnded = false;
  let completedInningsNumber = null;

  if (currentMatch.current_innings === 1 && (stats.isOversComplete || stats.isAllOut)) {
    inningsEnded = true;
    completedInningsNumber = 1;
    const target = stats.runs + 1;
    db.prepare(`
      UPDATE matches
      SET status = 'innings_break',
          target = ?,
          updated_at = ?
      WHERE id = ?
    `).run(target, now, matchId);
  } else if (currentMatch.current_innings === 2) {
    const chased = currentMatch.target != null && stats.runs >= currentMatch.target;
    if (chased || stats.isOversComplete || stats.isAllOut) {
      inningsEnded = true;
      matchEnded = true;
      completedInningsNumber = 2;
      let winner = 'Match Tied';
      const inn1Runs = currentMatch.target - 1;
      if (stats.runs >= currentMatch.target) {
        winner = `${currentMatch.team_b} won by ${10 - stats.wickets} wicket${10 - stats.wickets === 1 ? '' : 's'}`;
      } else if (stats.runs < inn1Runs) {
        winner = `${currentMatch.team_a} won by ${inn1Runs - stats.runs} run${inn1Runs - stats.runs === 1 ? '' : 's'}`;
      }
      db.prepare(`
        UPDATE matches
        SET status = 'completed',
            winner = ?,
            updated_at = ?
        WHERE id = ?
      `).run(winner, now, matchId);
    }
  }

  const insertedRow = db
    .prepare('SELECT * FROM balls WHERE match_id = ? AND seq = ?')
    .get(matchId, nextSeq);
  const scoreboard = buildScoreboard(db, matchId);

  return {
    ball: { ...formatBallRow(insertedRow), scoreboard },
    scoreboard,
    completedOver,
    overJustStarted: outcome.legal && crease.ballInOver === 1 ? crease.overNum : null,
    inningsEnded,
    matchEnded,
    completedInningsNumber,
    matchCycle: currentMatch.current_cycle,
  };
}
