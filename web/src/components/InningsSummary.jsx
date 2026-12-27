import React from 'react';
import { Sparkles } from 'lucide-react';

export default function InningsSummary({ summaries }) {
  if (!summaries || summaries.length === 0) return null;
  const latest = summaries.at(-1);

  return (
    <section className="card summary-card" aria-label="AI innings summary">
      <div className="card-header" style={{ marginBottom: 6 }}>
        <h2 className="card-title">
          <Sparkles size={16} color="#f5a623" aria-hidden="true" />
          Innings {latest.innings} AI Summary
        </h2>
        <span className="badge amber">3 Highlights</span>
      </div>
      <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>{latest.headline}</div>
      <ul className="highlight-list">
        {latest.highlights.map((h, i) => (
          <li key={i}>{h}</li>
        ))}
      </ul>
    </section>
  );
}
