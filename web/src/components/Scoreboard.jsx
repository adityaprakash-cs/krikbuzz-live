import React from 'react';
import { Flame, MapPin, Trophy } from 'lucide-react';

function getBallClass(ball) {
  if (ball.wicket || ball.label === 'W') return 'wicket';
  if (ball.label === '6') return 'six';
  if (ball.label === '4') return 'four';
  if (!ball.legal || /wd|nb|lb|b/i.test(ball.label)) return 'extra';
  return '';
}

export default function Scoreboard({ scoreboard, lastBallFlash }) {
  if (!scoreboard) return null;

  const isChase = scoreboard.innings === 2 && scoreboard.target != null;
  const inn1 = scoreboard.innings1;

  return (
    <section className="card scoreboard" aria-label="Live scoreboard">
      {lastBallFlash && (
        <div className={`flash-banner ${lastBallFlash.kind}`} role="status" aria-live="assertive">
          {lastBallFlash.label}
        </div>
      )}

      <div className="scoreboard-top">
        <span className="venue-text" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <MapPin size={13} aria-hidden="true" />
          {scoreboard.venue} · {scoreboard.oversLimit}-Over Thriller · Match #{scoreboard.matchCycle}
        </span>
        <span className="badge emerald">
          {scoreboard.status === 'live'
            ? `Innings ${scoreboard.innings}`
            : scoreboard.status === 'innings_break'
              ? 'Innings Break'
              : 'Final'}
        </span>
      </div>

      <div className="score-row">
        <div>
          <div className="team-label">
            <span className="team-chip">{scoreboard.battingShort}</span>
            <span className="team-name">{scoreboard.battingTeam}</span>
          </div>
          <div className="big-score tabular" aria-live="polite" aria-atomic="true">
            <span>
              {scoreboard.runs}/{scoreboard.wickets}
            </span>
            <span className="big-overs">({scoreboard.overs} ov)</span>
          </div>
          {isChase && inn1 && (
            <div className="muted tabular" style={{ marginTop: 6 }}>
              {inn1.short} scored {inn1.runs}/{inn1.wickets} ({inn1.overs} ov)
            </div>
          )}
        </div>

        <div className="metrics-grid">
          <div className="metric-box">
            <div className="metric-label">CRR</div>
            <div className="metric-val tabular">{scoreboard.runRate.toFixed(2)}</div>
          </div>
          <div className="metric-box">
            <div className="metric-label">{isChase ? 'RRR' : '4s / 6s'}</div>
            <div className="metric-val tabular">
              {isChase ? (scoreboard.requiredRunRate ?? 0).toFixed(2) : `${scoreboard.fours}/${scoreboard.sixes}`}
            </div>
          </div>
          <div className="metric-box">
            <div className="metric-label">{isChase ? 'Target' : 'Seq'}</div>
            <div className="metric-val tabular">{isChase ? scoreboard.target : `#${scoreboard.lastSeq}`}</div>
          </div>
        </div>
      </div>

      {scoreboard.status === 'completed' && scoreboard.winner && (
        <div className="chase-bar" role="status">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Trophy size={15} aria-hidden="true" />
            {scoreboard.winner}
          </span>
          <span className="badge amber">Next match starts automatically</span>
        </div>
      )}

      {isChase && scoreboard.status === 'live' && (
        <div className="chase-bar tabular">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Flame size={15} aria-hidden="true" />
            {scoreboard.battingShort} need {scoreboard.requiredRuns} run{scoreboard.requiredRuns === 1 ? '' : 's'} in{' '}
            {scoreboard.remainingBalls} ball{scoreboard.remainingBalls === 1 ? '' : 's'}
          </span>
          <span className="muted" style={{ color: '#fde68a' }}>
            Target {scoreboard.target}
          </span>
        </div>
      )}

      <div className="crease-grid">
        <div className="crease-item">
          <span className="crease-name">
            <span className="striker-dot" aria-hidden="true" />
            {scoreboard.striker?.name}*
          </span>
          <span className="crease-stat tabular">
            <strong>{scoreboard.striker?.runs ?? 0}</strong> ({scoreboard.striker?.balls ?? 0}) · SR{' '}
            {scoreboard.striker?.strikeRate ?? 0}
          </span>
        </div>

        <div className="crease-item">
          <span className="crease-name" style={{ color: 'var(--text-secondary)' }}>
            {scoreboard.nonStriker?.name}
          </span>
          <span className="crease-stat tabular">
            <strong>{scoreboard.nonStriker?.runs ?? 0}</strong> ({scoreboard.nonStriker?.balls ?? 0}) · SR{' '}
            {scoreboard.nonStriker?.strikeRate ?? 0}
          </span>
        </div>

        <div className="crease-item">
          <span className="crease-name" style={{ color: 'var(--sky)' }}>
            Bowling: {scoreboard.bowler?.name}
          </span>
          <span className="crease-stat tabular">
            <strong>
              {scoreboard.bowler?.wickets ?? 0}/{scoreboard.bowler?.runs ?? 0}
            </strong>{' '}
            ({scoreboard.bowler?.overs ?? '0.0'}) · Econ {scoreboard.bowler?.economy ?? 0}
          </span>
        </div>
      </div>

      <div className="over-strip">
        <span className="muted" style={{ fontWeight: 600 }}>
          Current over
        </span>
        <div className="over-pills" aria-label="Deliveries in current over">
          {(scoreboard.recentOver || []).length === 0 ? (
            <span className="muted">Waiting for first ball…</span>
          ) : (
            scoreboard.recentOver.map((b) => (
              <span key={b.seq} className={`ball-pill ${getBallClass(b)}`}>
                {b.label}
              </span>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
