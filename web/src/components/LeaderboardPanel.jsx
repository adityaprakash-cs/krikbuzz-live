import React from 'react';
import { Trophy } from 'lucide-react';

export default function LeaderboardPanel({ leaderboard, user }) {
  return (
    <section className="card" aria-label="Predictions leaderboard">
      <div className="card-header">
        <h2 className="card-title">
          <Trophy size={17} color="#f5a623" aria-hidden="true" />
          Live Leaderboard
        </h2>
        <span className="badge">{leaderboard.length} fans</span>
      </div>

      {leaderboard.length === 0 ? (
        <div className="empty-state">
          No predictions scored yet. Pick the next over&apos;s runs bucket to claim #1!
        </div>
      ) : (
        <div className="lb-list">
          {leaderboard.map((row) => {
            const isMe = user && row.userId === user.id;
            const rankClass = row.rank === 1 ? 'r1' : row.rank === 2 ? 'r2' : row.rank === 3 ? 'r3' : '';
            return (
              <div key={row.userId} className={`lb-row ${isMe ? 'me' : ''}`}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <span className={`lb-rank ${rankClass}`}>{row.rank}</span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: '0.88rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {row.name} {isMe && <span className="badge emerald" style={{ marginLeft: 4 }}>You</span>}
                    </div>
                    <div className="muted tabular">
                      {row.exactHits} exact · {row.closeHits} close · {row.totalPredictions} picks
                    </div>
                  </div>
                </div>
                <div className="lb-points tabular">{row.points} pts</div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
