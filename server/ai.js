import { config, getActiveLLMProvider, hasExternalLLM } from './config.js';
import { buildScoreboard, computeInningsStats } from './cricket.js';

function pickVariant(seed, list) {
  return list[Math.abs(seed) % list.length];
}

/**
 * Generates a crisp, varied one-line commentary strictly from the ball object.
 * Never introduces stats that are not present in the delivery.
 */
export function generateLocalCommentary(ball) {
  const { seq = 1, batter, bowler, runsBatter = 0, extras = 0, extraType, wicket, wicketType } = ball;

  if (wicket) {
    const typeLabel = wicketType || 'out';
    return pickVariant(seq, [
      `WICKET! ${batter} is ${typeLabel} off ${bowler} — massive breakthrough!`,
      `OUT! ${bowler} strikes as ${batter} falls (${typeLabel})!`,
      `GONE! Huge roar in the stadium — ${batter} dismissed (${typeLabel}) by ${bowler}.`,
    ]);
  }
  if (extraType === 'wd') {
    const runTxt = extras > 1 ? `${extras} wides` : 'wide';
    return pickVariant(seq, [
      `Wide from ${bowler} to ${batter}; ${runTxt} added and ball to be rebowled.`,
      `Drifting outside the tramline — ${bowler} concedes ${runTxt}.`,
    ]);
  }
  if (extraType === 'nb') {
    return pickVariant(seq, [
      `No-ball! ${bowler} oversteps, giving ${extras} extra${extras === 1 ? '' : 's'} and a free hit feel.`,
      `Umpire calls no-ball on ${bowler}; extra delivery coming up.`,
    ]);
  }
  if (runsBatter === 6) {
    return pickVariant(seq, [
      `SIX! ${batter} launches ${bowler} high and handsome over the rope!`,
      `MAXIMUM! Clean strike from ${batter} off ${bowler} for six!`,
      `OUT OF THE PARK! ${batter} sends ${bowler} flying for 6!`,
    ]);
  }
  if (runsBatter === 4) {
    return pickVariant(seq, [
      `FOUR! ${batter} finds the gap off ${bowler} and races to the fence.`,
      `Cracking shot! ${batter} pierces the field off ${bowler} for 4.`,
      `BOUNDARY! Timed beautifully by ${batter} off ${bowler}.`,
    ]);
  }
  if (runsBatter === 3) {
    return `${batter} places ${bowler} into the deep and sprints back for 3 runs.`;
  }
  if (runsBatter === 2) {
    return pickVariant(seq, [
      `Good running — ${batter} pushes ${bowler} into the gap for 2.`,
      `Two runs taken comfortably by ${batter} off ${bowler}.`,
    ]);
  }
  if (runsBatter === 1) {
    return pickVariant(seq, [
      `${batter} works ${bowler} away for a quick single to keep the strike moving.`,
      `Crisp tap into the gap — 1 run for ${batter} off ${bowler}.`,
      `Tidy single picked up by ${batter} off ${bowler}.`,
    ]);
  }
  return pickVariant(seq, [
    `Dot ball! Tight line from ${bowler}, ${batter} defends solidly.`,
    `No run. ${bowler} keeps ${batter} quiet on that delivery.`,
    `Well bowled by ${bowler} — beaten for timing, dot ball.`,
  ]);
}

async function callLLM(systemPrompt, userPrompt, { json = false, maxTokens = 240 } = {}) {
  if (!hasExternalLLM()) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.ai.timeoutMs);

  try {
    if (config.ai.geminiApiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.ai.geminiModel)}:generateContent?key=${encodeURIComponent(config.ai.geminiApiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: maxTokens,
            ...(json ? { responseMimeType: 'application/json' } : {}),
          },
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    }

    const isGroq = Boolean(config.ai.groqApiKey);
    const endpoint = isGroq
      ? 'https://api.groq.com/openai/v1/chat/completions'
      : 'https://openrouter.ai/api/v1/chat/completions';
    const apiKey = isGroq ? config.ai.groqApiKey : config.ai.openrouterApiKey;
    const model = isGroq ? config.ai.groqModel : config.ai.openrouterModel;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asynchronous LLM commentary generator (never blocks live ball broadcast).
 */
export async function generateAICommentary(ball) {
  if (!hasExternalLLM()) {
    return { text: ball.commentary, source: 'grounded-local' };
  }
  const ballFact = {
    over: ball.over,
    ballInOver: ball.ballInOver,
    batter: ball.batter,
    bowler: ball.bowler,
    runsBatter: ball.runsBatter,
    extras: ball.extras,
    extraType: ball.extraType,
    totalRuns: ball.totalRuns,
    wicket: ball.wicket,
    wicketType: ball.wicketType,
  };
  const system =
    'You are a crisp T20 cricket commentator. Write exactly ONE vivid sentence under 24 words using ONLY the JSON ball facts provided. Never invent speed, distance, career stats, stadium weather, or numbers not in the JSON.';
  const text = await callLLM(system, JSON.stringify(ballFact), { maxTokens: 70 });
  if (!text) return { text: ball.commentary, source: 'grounded-local' };

  const cleaned = text.replace(/^["']|["']$/g, '').trim();
  // Ensure LLM didn't fabricate unexpected numbers (e.g. "145 km/h", "98 meters")
  if (!numbersAreGrounded(cleaned, ballFact)) {
    return { text: ball.commentary, source: 'grounded-local' };
  }
  return { text: cleaned, source: getActiveLLMProvider() };
}

/**
 * Builds a complete, authoritative snapshot of persisted match data for Ask the Match.
 */
export function buildMatchSnapshot(db, matchId) {
  const scoreboard = buildScoreboard(db, matchId);
  if (!scoreboard) return null;

  const balls = db
    .prepare(
      `SELECT * FROM balls
       WHERE match_id = ? AND match_cycle = ?
       ORDER BY seq ASC`,
    )
    .all(matchId, scoreboard.matchCycle);

  const allBatters = [
    ...scoreboard.innings1.batters.map((b) => ({ ...b, innings: 1, team: scoreboard.teamA })),
    ...scoreboard.innings2.batters.map((b) => ({ ...b, innings: 2, team: scoreboard.teamB })),
  ];
  const allBowlers = [
    ...scoreboard.innings1.bowlers.map((b) => ({ ...b, innings: 1, team: scoreboard.bowlingTeam === scoreboard.teamB ? scoreboard.teamB : scoreboard.teamB })),
    ...scoreboard.innings2.bowlers.map((b) => ({ ...b, innings: 2, team: scoreboard.teamA })),
  ].map((b) => ({
    ...b,
    team: b.innings === 1 ? scoreboard.teamB : scoreboard.teamA,
  }));

  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const topWicketTaker =
    [...allBowlers].sort(
      (a, b) => b.wickets - a.wickets || a.runs - b.runs || b.legalBalls - a.legalBalls,
    )[0] || null;

  const leaderboard = db
    .prepare(
      `SELECT u.name, SUM(p.points_awarded) AS points,
              SUM(CASE WHEN p.points_awarded = 10 THEN 1 ELSE 0 END) AS exactHits,
              COUNT(*) AS totalPredictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ? AND p.status = 'scored'
       GROUP BY p.user_id
       ORDER BY points DESC, exactHits DESC
       LIMIT 5`,
    )
    .all(matchId);

  const recentBalls = balls.slice(-6).map((b) => ({
    seq: b.seq,
    innings: b.innings,
    over: b.over_num,
    ballInOver: b.ball_in_over,
    batter: b.batter,
    bowler: b.bowler,
    runs: b.total_runs,
    wicket: Boolean(b.wicket),
    wicketType: b.wicket_type,
    extraType: b.extra_type,
  }));

  return {
    matchId: scoreboard.matchId,
    title: scoreboard.title,
    venue: scoreboard.venue,
    status: scoreboard.status,
    innings: scoreboard.innings,
    oversLimit: scoreboard.oversLimit,
    battingTeam: scoreboard.battingTeam,
    bowlingTeam: scoreboard.bowlingTeam,
    runs: scoreboard.runs,
    wickets: scoreboard.wickets,
    overs: scoreboard.overs,
    runRate: scoreboard.runRate,
    target: scoreboard.target,
    requiredRuns: scoreboard.requiredRuns,
    remainingBalls: scoreboard.remainingBalls,
    requiredRunRate: scoreboard.requiredRunRate,
    winner: scoreboard.winner,
    totalBallsRecorded: balls.length,
    fours: scoreboard.innings1.batters.reduce((s, b) => s + b.fours, 0) + scoreboard.innings2.batters.reduce((s, b) => s + b.fours, 0),
    sixes: scoreboard.innings1.batters.reduce((s, b) => s + b.sixes, 0) + scoreboard.innings2.batters.reduce((s, b) => s + b.sixes, 0),
    currentInningsFours: scoreboard.fours,
    currentInningsSixes: scoreboard.sixes,
    extras: scoreboard.extras,
    topScorer,
    topWicketTaker,
    batters: allBatters,
    bowlers: allBowlers,
    innings1Summary: {
      team: scoreboard.teamA,
      runs: scoreboard.innings1.runs,
      wickets: scoreboard.innings1.wickets,
      overs: scoreboard.innings1.overs,
      runRate: scoreboard.innings1.runRate,
      fallOfWickets: scoreboard.innings1.fallOfWickets,
      oversBreakdown: scoreboard.innings1.oversBreakdown,
    },
    innings2Summary: {
      team: scoreboard.teamB,
      runs: scoreboard.innings2.runs,
      wickets: scoreboard.innings2.wickets,
      overs: scoreboard.innings2.overs,
      runRate: scoreboard.innings2.runRate,
      fallOfWickets: scoreboard.innings2.fallOfWickets,
      oversBreakdown: scoreboard.innings2.oversBreakdown,
    },
    recentBalls,
    leaderboard,
  };
}

/**
 * Checks whether every standalone numeric value in text appears inside the serialized ground truth JSON.
 * Prevents LLM hallucination of made-up runs, speeds, averages, or dates.
 */
export function numbersAreGrounded(text, groundTruthObj) {
  const gtNumbers = new Set();
  const gtStr = JSON.stringify(groundTruthObj);
  for (const m of gtStr.matchAll(/\b\d+(?:\.\d+)?\b/g)) {
    gtNumbers.add(m[0]);
    gtNumbers.add(String(Number(m[0])));
  }
  // Allow common small cricket-rule/UI literals (1, 2, 3, 4, 6) only if ball/match exists
  const allowedLiterals = new Set(['0', '1', '2', '3', '4', '6', '10']);
  for (const m of String(text).matchAll(/\b\d+(?:\.\d+)?\b/g)) {
    const num = m[0];
    if (!gtNumbers.has(num) && !gtNumbers.has(String(Number(num))) && !allowedLiterals.has(num)) {
      return false;
    }
  }
  return true;
}

const OUT_OF_SCOPE_PATTERNS = [
  /\bweather\b|\brain\b|\bforecast\b|\btemperature\b|\bhumidity\b/i,
  /\bsalary\b|\bprice\b|\bauction\b|\bnet worth\b|\bcontract\b|\bmoney\b/i,
  /\binjur(y|ed)\b|\bfitness\b|\bmedical\b/i,
  /\bcareer\b|\btest cricket\b|\bodi\b|\bworld cup\b|\bipl\b|\b20\d{2}\b|\blast year\b|\bhistor(y|ical)\b/i,
  /\bnext match\b|\bschedule\b|\btomorrow\b|\battendance\b|\bcrowd size\b|\bticket\b/i,
  /\bumpire name\b|\bcoach\b|\bowner\b|\bbroadcast\b|\bchannel\b/i,
  /\bguarantee\b|\bfor sure who will win\b|\bpredict the winner\b|\bbetting\b|\bodds\b/i,
  /\bspeed\b|\bkm\/h\b|\bkmph\b|\bmph\b|\bmotm\b|\bman of the match\b|\bheight\b|\bage\b|\bbirthday\b|\bwife\b/i,
  /\bcapital of\b|\bpresident\b|\bprime minister\b|\bstock\b|\bcrypto\b|\bbitcoin\b/i,
];

function findMentionedPlayer(question, list) {
  const q = question.toLowerCase();
  for (const p of list) {
    const full = p.name.toLowerCase();
    const parts = full.split(/[\s.]+/).filter((t) => t.length >= 3);
    if (q.includes(full) || parts.some((part) => q.includes(part))) {
      return p;
    }
  }
  return null;
}

/**
 * Deterministic, zero-hallucination analytical Q&A over stored match data.
 */
export function answerFromSnapshot(question, snap) {
  const q = String(question || '').trim().toLowerCase();
  if (!q) {
    return {
      answer: 'Please ask a question about the current match — for example, "Who is the top scorer?" or "What is the current run rate?"',
      grounded: true,
      refused: true,
      citations: [],
    };
  }

  for (const re of OUT_OF_SCOPE_PATTERNS) {
    if (re.test(q)) {
      return {
        answer: `I can't answer that from the stored match data for ${snap.title}. I only have ball-by-ball records for the current match (${snap.totalBallsRecorded} deliveries recorded so far) — try asking about the score, top scorer, wickets, run rate, overs, or extras.`,
        grounded: true,
        refused: true,
        citations: ['match_scope_guard'],
      };
    }
  }

  if (snap.totalBallsRecorded === 0) {
    return {
      answer: `No deliveries have been recorded yet for ${snap.title}. Once the first ball is bowled, I can answer questions from the live match data.`,
      grounded: true,
      refused: true,
      citations: ['balls:0'],
    };
  }

  // Specific player lookup
  if (!/\btop\b|\bhighest\b|\bbest\b|\bmost\b|\bleading\b/.test(q)) {
    const batter = findMentionedPlayer(q, snap.batters);
    const bowler = findMentionedPlayer(q, snap.bowlers);
    if (batter && /\b(run|runs|score|scored|batting|stat|stats|doing|six|four|strike)\b/.test(q)) {
      return {
        answer: `${batter.name} (${batter.team}, Innings ${batter.innings}) has scored ${batter.runs} run${batter.runs === 1 ? '' : 's'} off ${batter.balls} ball${batter.balls === 1 ? '' : 's'} (${batter.fours} four${batter.fours === 1 ? '' : 's'}, ${batter.sixes} six${batter.sixes === 1 ? '' : 'es'}, SR ${batter.strikeRate})${batter.out ? `, dismissed: ${batter.dismissal}` : ', not out'}.`,
        grounded: true,
        refused: false,
        citations: [`batter:${batter.name}`],
      };
    }
    if (bowler && /\b(wicket|wickets|bowl|bowled|bowling|economy|econ|stat|stats|conced)\b/.test(q)) {
      return {
        answer: `${bowler.name} (${bowler.team}, Innings ${bowler.innings}) has figures of ${bowler.wickets}/${bowler.runs} in ${bowler.overs} overs (economy ${bowler.economy}).`,
        grounded: true,
        refused: false,
        citations: [`bowler:${bowler.name}`],
      };
    }
    if (batter && bowler) {
      return {
        answer: `${batter.name} has ${batter.runs} (${batter.balls}) batting and ${bowler.wickets}/${bowler.runs} in ${bowler.overs} overs bowling in this match.`,
        grounded: true,
        refused: false,
        citations: [`batter:${batter.name}`, `bowler:${bowler.name}`],
      };
    }
    if (batter) {
      return {
        answer: `${batter.name} (${batter.team}) has ${batter.runs} run${batter.runs === 1 ? '' : 's'} off ${batter.balls} ball${batter.balls === 1 ? '' : 's'} (${batter.fours}x4, ${batter.sixes}x6, SR ${batter.strikeRate})${batter.out ? `, ${batter.dismissal}` : ', not out'}.`,
        grounded: true,
        refused: false,
        citations: [`batter:${batter.name}`],
      };
    }
    if (bowler) {
      return {
        answer: `${bowler.name} (${bowler.team}) has bowling figures of ${bowler.wickets}/${bowler.runs} in ${bowler.overs} overs (economy ${bowler.economy}).`,
        grounded: true,
        refused: false,
        citations: [`bowler:${bowler.name}`],
      };
    }
  }

  // Top scorer
  if (/\b(top scorer|highest scorer|most runs|leading run|leading scorer|orange cap|best batter|best batsman|top batter)\b/.test(q)) {
    const t = snap.topScorer;
    if (!t) {
      return {
        answer: 'No batter has recorded a score yet in the current match.',
        grounded: true,
        refused: true,
        citations: [],
      };
    }
    return {
      answer: `${t.name} (${t.team}) is the top scorer so far with ${t.runs} run${t.runs === 1 ? '' : 's'} off ${t.balls} ball${t.balls === 1 ? '' : 's'} (${t.fours} four${t.fours === 1 ? '' : 's'}, ${t.sixes} six${t.sixes === 1 ? '' : 'es'}, strike rate ${t.strikeRate}).`,
      grounded: true,
      refused: false,
      citations: [`batter:${t.name}`, `innings:${t.innings}`],
    };
  }

  // Top wicket-taker / best bowler
  if (/\b(top wicket|most wicket|leading wicket|best bowler|purple cap|top bowler|highest wicket|wickets taken)\b/.test(q)) {
    const bw = snap.topWicketTaker;
    if (!bw) {
      return {
        answer: 'No bowler stats are available yet.',
        grounded: true,
        refused: true,
        citations: [],
      };
    }
    if (bw.wickets === 0) {
      return {
        answer: `No wickets have fallen yet. The most economical bowler so far is ${bw.name} (${bw.team}) with 0/${bw.runs} in ${bw.overs} overs (economy ${bw.economy}).`,
        grounded: true,
        refused: false,
        citations: [`bowler:${bw.name}`],
      };
    }
    return {
      answer: `${bw.name} (${bw.team}) leads the bowling attack with ${bw.wickets} wicket${bw.wickets === 1 ? '' : 's'} for ${bw.runs} run${bw.runs === 1 ? '' : 's'} in ${bw.overs} overs (economy ${bw.economy}).`,
      grounded: true,
      refused: false,
      citations: [`bowler:${bw.name}`, `innings:${bw.innings}`],
    };
  }

  // Specific over lookup
  const overMatch = q.match(/\bover\s*(\d+)\b/);
  if (overMatch) {
    const requestedOver = Number(overMatch[1]);
    const activeBreakdown =
      snap.innings === 2 ? snap.innings2Summary.oversBreakdown : snap.innings1Summary.oversBreakdown;
    const found =
      activeBreakdown.find((o) => o.over === requestedOver) ||
      snap.innings1Summary.oversBreakdown.find((o) => o.over === requestedOver);
    if (!found) {
      return {
        answer: `Over ${requestedOver} has no recorded deliveries yet in this match.`,
        grounded: true,
        refused: true,
        citations: [`over:${requestedOver}`],
      };
    }
    return {
      answer: `In over ${found.over} (bowled by ${found.bowler}), ${found.runs} run${found.runs === 1 ? '' : 's'} were scored with ${found.wickets} wicket${found.wickets === 1 ? '' : 's'}: ${found.balls.join(', ')}.`,
      grounded: true,
      refused: false,
      citations: [`over:${found.over}`],
    };
  }

  // Boundaries
  if (/\b(six|sixes|four|fours|boundar(y|ies))\b/.test(q)) {
    return {
      answer: `Across the current match there have been ${snap.fours} four${snap.fours === 1 ? '' : 's'} and ${snap.sixes} six${snap.sixes === 1 ? '' : 'es'} (${snap.currentInningsFours} four${snap.currentInningsFours === 1 ? '' : 's'} and ${snap.currentInningsSixes} six${snap.currentInningsSixes === 1 ? '' : 'es'} in the current innings).`,
      grounded: true,
      refused: false,
      citations: [`balls:${snap.totalBallsRecorded}`],
    };
  }

  // Extras
  if (/\b(extra|extras|wide|wides|no ball|no-ball)\b/.test(q)) {
    const e = snap.extras;
    return {
      answer: `Current innings extras total ${e.total} (wides: ${e.wides}, no-balls: ${e.noBalls}, byes: ${e.byes}, leg-byes: ${e.legByes}).`,
      grounded: true,
      refused: false,
      citations: [`innings:${snap.innings}:extras`],
    };
  }

  // Fall of wickets
  if (/\b(fall of wicket|fow|who got out|dismissed|last wicket|wickets fell)\b/.test(q)) {
    const fow =
      snap.innings === 2
        ? snap.innings2Summary.fallOfWickets
        : snap.innings1Summary.fallOfWickets;
    if (!fow.length) {
      return {
        answer: `No wickets have fallen yet in the current innings (${snap.battingTeam} are ${snap.runs}/${snap.wickets} in ${snap.overs} overs).`,
        grounded: true,
        refused: false,
        citations: [`innings:${snap.innings}`],
      };
    }
    const list = fow.map((w) => `${w.wicket}-${w.runs} (${w.batter}, ${w.overs} ov, ${w.type})`).join('; ');
    return {
      answer: `Fall of wickets in the current innings: ${list}.`,
      grounded: true,
      refused: false,
      citations: [`fow:${fow.length}`],
    };
  }

  // Leaderboard
  if (/\b(leaderboard|predictor|prediction|top fan|most points)\b/.test(q)) {
    if (!snap.leaderboard.length) {
      return {
        answer: 'No predictions have been scored yet on the leaderboard.',
        grounded: true,
        refused: false,
        citations: ['leaderboard:0'],
      };
    }
    const top = snap.leaderboard[0];
    return {
      answer: `${top.name} leads the prediction leaderboard with ${top.points} point${top.points === 1 ? '' : 's'} (${top.exactHits} exact hit${top.exactHits === 1 ? '' : 's'} across ${top.totalPredictions} scored prediction${top.totalPredictions === 1 ? '' : 's'}).`,
      grounded: true,
      refused: false,
      citations: ['leaderboard'],
    };
  }

  // Last ball / recent delivery
  if (/\b(last ball|latest ball|recent ball|what just happened|previous ball)\b/.test(q)) {
    const lb = snap.recentBalls.at(-1);
    if (!lb) {
      return { answer: 'No deliveries recorded yet.', grounded: true, refused: true, citations: [] };
    }
    const outcome = lb.wicket
      ? `a wicket (${lb.wicketType || 'out'})`
      : lb.extraType
        ? `${lb.runs} run${lb.runs === 1 ? '' : 's'} (${lb.extraType})`
        : `${lb.runs} run${lb.runs === 1 ? '' : 's'}`;
    return {
      answer: `The last ball (seq #${lb.seq}, over ${lb.over}.${lb.ballInOver}) was ${lb.bowler} to ${lb.batter}: ${outcome}.`,
      grounded: true,
      refused: false,
      citations: [`seq:${lb.seq}`],
    };
  }

  // Score / run rate / target / winning / status
  if (/\b(score|status|run rate|crr|rrr|required|target|winning|who is batting|how many|overs|match)\b/.test(q)) {
    let ans = `${snap.battingTeam} are ${snap.runs}/${snap.wickets} in ${snap.overs} overs (CRR ${snap.runRate}) against ${snap.bowlingTeam}.`;
    if (snap.status === 'completed' && snap.winner) {
      ans = `Match result: ${snap.winner}. Final chase score: ${snap.battingTeam} ${snap.runs}/${snap.wickets} (${snap.overs} overs).`;
    } else if (snap.innings === 2 && snap.target != null) {
      ans += ` Target is ${snap.target} — ${snap.requiredRuns} run${snap.requiredRuns === 1 ? '' : 's'} needed from ${snap.remainingBalls} ball${snap.remainingBalls === 1 ? '' : 's'} (RRR ${snap.requiredRunRate}).`;
    }
    return {
      answer: ans,
      grounded: true,
      refused: false,
      citations: [`scoreboard:${snap.runs}/${snap.wickets}`],
    };
  }

  // Default honest refusal when stored match data cannot answer
  return {
    answer: `I don't have enough information in the stored match data to answer "${String(question).trim()}". I can answer questions about the live score, run rate, target, top scorer, top wicket-taker, specific players, overs, boundaries, extras, fall of wickets, last ball, and leaderboard.`,
    grounded: true,
    refused: true,
    citations: ['insufficient_data_guard'],
  };
}

/**
 * Full "Ask the match" entrypoint: uses external LLM with strict grounding + numeric verifier
 * when configured, otherwise answers with the deterministic grounded engine.
 */
export async function askTheMatch(db, matchId, question) {
  const snapshot = buildMatchSnapshot(db, matchId);
  if (!snapshot) {
    return { answer: 'Match not found.', grounded: true, refused: true, source: 'grounded-local', citations: [] };
  }

  const fallback = answerFromSnapshot(question, snapshot);
  // If deterministic scope guard refused an out-of-scope question, never let an LLM speculate.
  if (fallback.refused && fallback.citations.includes('match_scope_guard')) {
    return { ...fallback, source: 'grounded-local' };
  }

  if (!hasExternalLLM()) {
    return { ...fallback, source: 'grounded-local' };
  }

  const system = `You are Krikbuzz Live's strictly grounded cricket analyst.
Answer the user's question in 1-2 concise sentences using ONLY the JSON match data provided.
Rules:
1. NEVER invent, estimate, or recall any number, player history, weather, injury, or external fact not in the JSON.
2. If the JSON cannot answer the question, explicitly refuse by saying you cannot answer it from the stored match data.
3. Quote exact runs, wickets, overs, strike rates, and economy rates from the JSON.`;

  const llmText = await callLLM(
    system,
    `MATCH DATA:\n${JSON.stringify(snapshot)}\n\nQUESTION: ${question}`,
    { maxTokens: 160 },
  );

  if (!llmText || !numbersAreGrounded(llmText, snapshot)) {
    return { ...fallback, source: 'grounded-local' };
  }

  const refused = /cannot answer|don't have|do not have|not in the|no data/i.test(llmText);
  return {
    answer: llmText,
    grounded: true,
    refused,
    source: getActiveLLMProvider(),
    citations: fallback.citations.length ? fallback.citations : ['match_snapshot'],
  };
}

/**
 * Moderation for fan chat: fast policy filter + optional LLM moderation.
 * Blocks abuse, hate speech, harassment, threats, and explicit spam with HTTP 422.
 */
const ABUSE_PATTERNS = [
  /\b(fuck|fucking|fucker|shit|bullshit|bitch|asshole|bastard|dickhead|cunt|motherfucker|mf|stfu)\b/i,
  /\b(f\*+k?|f\*\*+|s\*+t|b\*+ch|a\*+hole|c\*+t)(?=\s|$|[^a-z0-9])/i,
  /\b(chutiya|madarchod|behenchod|bhosdike|harami|kamina|gandu|randi|mc|bc)\b/i,
  /\b(idiot|moron|stupid idiot|loser|trash human|scum|vermin|retard|retarded)\b/i,
  /\b(kill yourself|kys|i will kill you|hope you die|go die|shoot you|stab you)\b/i,
  /\b(hate\s+(indians|muslims|hindus|blacks|whites|christians|jews|women|men|gays))\b/i,
  /(free\s+crypto|telegram\s+link|click\s+here\s+to\s+win|guaranteed\s+fix|match\s+fixing\s+tips|bit\.ly\/)/i,
];

function normalizeForModeration(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[3]/g, 'e')
    .replace(/[1!|]/g, 'i')
    .replace(/[0]/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/(.)\1{2,}/g, '$1$1')
    .replace(/[._*-]+/g, '');
}

export async function moderateChatMessage(text) {
  const raw = String(text || '').trim();
  if (!raw) {
    return { allowed: false, reason: 'Message cannot be empty.', source: 'policy-filter' };
  }
  const normalized = normalizeForModeration(raw);
  const spacedCollapsed = normalized.replace(/\s+/g, '');

  for (const re of ABUSE_PATTERNS) {
    if (re.test(raw) || re.test(normalized) || re.test(spacedCollapsed)) {
      return {
        allowed: false,
        reason: 'Message blocked by AI moderation for abusive or inappropriate content.',
        source: 'policy-filter',
      };
    }
  }

  if (hasExternalLLM()) {
    const system =
      'You are a strict chat moderator for a live cricket fan chat. Reply with JSON ONLY: {"allowed": true|false, "reason": "short reason"}. Block harassment, slurs, profanity, hate speech, threats, or scam spam. Allow normal passionate cricket banter like "What a six!" or "Terrible shot!".';
    const llmRaw = await callLLM(system, JSON.stringify({ message: raw }), {
      json: true,
      maxTokens: 60,
    });
    if (llmRaw) {
      try {
        const parsed = JSON.parse(llmRaw);
        if (typeof parsed.allowed === 'boolean') {
          return {
            allowed: parsed.allowed,
            reason: parsed.allowed ? undefined : parsed.reason || 'Blocked by AI moderation.',
            source: getActiveLLMProvider(),
          };
        }
      } catch {
        // ignore unparseable moderation response
      }
    }
  }

  return { allowed: true, source: hasExternalLLM() ? getActiveLLMProvider() : 'policy-filter' };
}

/**
 * G2: Generates and persists an innings summary with 3 grounded highlights.
 */
export async function generateInningsSummary(db, matchId, matchCycle, innings) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) return null;

  const existing = db
    .prepare(
      'SELECT * FROM innings_summaries WHERE match_id = ? AND match_cycle = ? AND innings = ?',
    )
    .get(matchId, matchCycle, innings);
  if (existing) {
    return {
      ...existing,
      highlights: JSON.parse(existing.highlights_json),
    };
  }

  const balls = db
    .prepare(
      `SELECT * FROM balls
       WHERE match_id = ? AND match_cycle = ? AND innings = ?
       ORDER BY seq ASC`,
    )
    .all(matchId, matchCycle, innings);

  const stats = computeInningsStats(balls, match.overs_limit);
  const battingTeam = innings === 1 ? match.team_a : match.team_b;
  const bowlingTeam = innings === 1 ? match.team_b : match.team_a;

  const topBat = [...stats.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const topBowl = [...stats.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const bestOver = [...stats.oversBreakdown].sort((a, b) => b.runs - a.runs)[0];

  const defaultHighlights = [
    topBat
      ? `${topBat.name} top-scored with ${topBat.runs} off ${topBat.balls} balls (${topBat.fours}x4, ${topBat.sixes}x6).`
      : `${battingTeam} batted through ${stats.overs} overs.`,
    topBowl && topBowl.wickets > 0
      ? `${topBowl.name} led ${bowlingTeam} with ${topBowl.wickets}/${topBowl.runs} in ${topBowl.overs} overs.`
      : `${bowlingTeam} conceded ${stats.extras.total} extras across the innings.`,
    bestOver
      ? `Momentum peaked in over ${bestOver.over} with ${bestOver.runs} runs scored off ${bestOver.bowler}.`
      : `Total boundary count: ${stats.fours} fours and ${stats.sixes} sixes.`,
  ];

  const headline = `${battingTeam} posted ${stats.runs}/${stats.wickets} in ${stats.overs} overs (RR ${stats.runRate})`;
  let highlights = defaultHighlights;
  let source = 'grounded-local';

  if (hasExternalLLM()) {
    const factPack = {
      battingTeam,
      bowlingTeam,
      runs: stats.runs,
      wickets: stats.wickets,
      overs: stats.overs,
      runRate: stats.runRate,
      fours: stats.fours,
      sixes: stats.sixes,
      topBatter: topBat,
      topBowler: topBowl,
      biggestOver: bestOver,
    };
    const llmRaw = await callLLM(
      'Return JSON ONLY: {"highlights": ["...", "...", "..."]}. Write 3 crisp cricket innings highlights using ONLY the provided numbers.',
      JSON.stringify(factPack),
      { json: true, maxTokens: 160 },
    );
    if (llmRaw && numbersAreGrounded(llmRaw, factPack)) {
      try {
        const parsed = JSON.parse(llmRaw);
        if (Array.isArray(parsed.highlights) && parsed.highlights.length === 3) {
          highlights = parsed.highlights.map((h) => String(h).trim());
          source = getActiveLLMProvider();
        }
      } catch {
        // fallback to defaultHighlights
      }
    }
  }

  const now = new Date().toISOString();
  const id = `sum-${matchId}-${matchCycle}-${innings}`;
  db.prepare(`
    INSERT OR IGNORE INTO innings_summaries (
      id, match_id, match_cycle, innings, batting_team, bowling_team,
      total_runs, wickets, overs, headline, highlights_json, source, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    matchId,
    matchCycle,
    innings,
    battingTeam,
    bowlingTeam,
    stats.runs,
    stats.wickets,
    stats.overs,
    headline,
    JSON.stringify(highlights),
    source,
    now,
  );

  return {
    id,
    matchId,
    matchCycle,
    innings,
    battingTeam,
    bowlingTeam,
    totalRuns: stats.runs,
    wickets: stats.wickets,
    overs: stats.overs,
    headline,
    highlights,
    source,
    createdAt: now,
  };
}
