import React from 'react';
import { Activity, Sparkles } from 'lucide-react';

function ballBadge(ball) {
  if (ball.wicket) return { label: 'W', cls: 'wicket' };
  if (ball.extraType === 'wd') return { label: ball.extras > 1 ? `${ball.extras}wd` : 'Wd', cls: 'extra' };
  if (ball.extraType === 'nb') return { label: ball.extras > 1 ? `${ball.extras}nb` : 'Nb', cls: 'extra' };
  if (ball.runsBatter === 6) return { label: '6', cls: 'six' };
  if (ball.runsBatter === 4) return { label: '4', cls: 'four' };
  return { label: String(ball.totalRuns ?? ball.runs ?? 0), cls: '' };
}

export default function BallFeed({ balls, aiProvider }) {
  const ordered = [...balls].sort((a, b) => b.seq - a.seq);

  return (
    <section className="card" aria-label="Ball-by-ball commentary feed">
      <div className="card-header">
        <h2 className="card-title">
          <Activity size={17} color="#16c47f" aria-hidden="true" />
          Ball-by-Ball Commentary
        </h2>
        <span className="badge sky" title={`Commentary engine: ${aiProvider}`}>
          <Sparkles size={11} aria-hidden="true" />
          {aiProvider === 'grounded-local' ? 'Grounded AI' : aiProvider}
        </span>
      </div>

      {ordered.length === 0 ? (
        <div className="empty-state">Waiting for the opening delivery…</div>
      ) : (
        <div className="ball-list" role="log" aria-live="polite" aria-relevant="additions">
          {ordered.map((ball, idx) => {
            const b = ballBadge(ball);
            return (
              <article
                key={ball.seq}
                className={`ball-row ${idx === 0 ? 'latest' : ''}`}
              >
                <div className="ball-over tabular">
                  Inn {ball.innings}
                  <br />
                  {Math.max(0, ball.over - 1)}.{ball.ballInOver}
                </div>
                <div className={`ball-pill ${b.cls}`} aria-label={`Outcome ${b.label}`}>
                  {b.label}
                </div>
                <div style={{ minWidth: 0 }}>
                  <div className="ball-meta">
                    <span>
                      <strong>{ball.bowler}</strong> to <strong>{ball.batter}</strong>
                    </span>
                    <span className="tabular">#{ball.seq}</span>
                  </div>
                  <div className="ball-commentary">{ball.commentary}</div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
