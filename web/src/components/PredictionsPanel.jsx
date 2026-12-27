import React, { useEffect, useState, useCallback } from 'react';
import { AlertCircle, CheckCircle2, Lock, Target } from 'lucide-react';
import { api } from '../api.js';

const BUCKETS = [
  { id: '0-5', label: '0–5', sub: 'Tight over' },
  { id: '6-10', label: '6–10', sub: 'Par over' },
  { id: '11+', label: '11+', sub: 'Big over' },
];

export default function PredictionsPanel({ matchId, scoreboard, user, onOpenAuth }) {
  const [selectedBucket, setSelectedBucket] = useState('6-10');
  const [myPredictions, setMyPredictions] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const loadMine = useCallback(async () => {
    if (!user) {
      setMyPredictions([]);
      return;
    }
    try {
      const res = await api.getMyPredictions(matchId);
      setMyPredictions(res.predictions || []);
    } catch {
      // ignore
    }
  }, [matchId, user]);

  useEffect(() => {
    loadMine();
  }, [loadMine, scoreboard?.currentOver, scoreboard?.innings, scoreboard?.matchCycle]);

  const targetOver = scoreboard?.nextPredictableOver;
  const targetInnings = scoreboard?.innings;
  const existingForTarget = myPredictions.find(
    (p) =>
      p.matchCycle === scoreboard?.matchCycle &&
      p.innings === targetInnings &&
      p.over === targetOver,
  );

  const handleSubmit = async () => {
    if (!user) {
      onOpenAuth();
      return;
    }
    if (!targetOver) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.submitPrediction(matchId, {
        innings: targetInnings,
        over: targetOver,
        bucket: selectedBucket,
      });
      setMyPredictions((prev) => [res.prediction, ...prev]);
      setFeedback({
        type: 'success',
        text: `Locked in ${selectedBucket} runs for Innings ${targetInnings}, Over ${targetOver}!`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Could not save prediction.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="card" aria-label="Next-over predictions">
      <div className="card-header">
        <h2 className="card-title">
          <Target size={17} color="#f5a623" aria-hidden="true" />
          Predict Next Over
        </h2>
        <span className="badge amber">10 pts exact · 3 pts close</span>
      </div>

      {!targetOver || scoreboard?.status !== 'live' ? (
        <div className="empty-state">
          <Lock size={18} style={{ marginBottom: 6, opacity: 0.7 }} />
          <div>
            {scoreboard?.status === 'live'
              ? 'Final over of the innings is underway — next predictions open soon!'
              : 'Waiting for the next innings to begin.'}
          </div>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.84rem' }}>
            <span>
              Innings <strong>{targetInnings}</strong> · Over <strong>{targetOver}</strong>
            </span>
            <span className="badge emerald">Open until ball 1</span>
          </div>

          <div className="bucket-grid" role="radiogroup" aria-label="Runs bucket prediction">
            {BUCKETS.map((b) => {
              const selected = (existingForTarget?.bucket || selectedBucket) === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={Boolean(existingForTarget)}
                  className={`bucket-btn ${selected ? 'selected' : ''}`}
                  onClick={() => setSelectedBucket(b.id)}
                >
                  <div className="bucket-label">{b.label}</div>
                  <div className="bucket-sub">{b.sub}</div>
                </button>
              );
            })}
          </div>

          {existingForTarget ? (
            <div className="feedback-msg success">
              <CheckCircle2 size={15} />
              <span>
                Your pick for Over {targetOver} is locked: <strong>{existingForTarget.bucket} runs</strong>.
              </span>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%' }}
              onClick={handleSubmit}
              disabled={submitting}
            >
              {user
                ? submitting
                  ? 'Locking pick…'
                  : `Lock "${selectedBucket}" for Over ${targetOver}`
                : 'Sign in to submit prediction'}
            </button>
          )}
        </>
      )}

      {feedback && (
        <div className={`feedback-msg ${feedback.type}`} role="alert">
          {feedback.type === 'error' ? <AlertCircle size={14} /> : <CheckCircle2 size={14} />}
          <span>{feedback.text}</span>
        </div>
      )}

      {myPredictions.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div className="muted" style={{ fontWeight: 600, marginBottom: 4 }}>
            Your picks
          </div>
          <div className="pred-list">
            {myPredictions.slice(0, 6).map((p) => (
              <div key={p.id} className="pred-row tabular">
                <span>
                  Inn {p.innings} · Ov {p.over} · <strong>{p.bucket}</strong>
                </span>
                {p.status === 'scored' ? (
                  <span className={`badge ${p.pointsAwarded === 10 ? 'emerald' : p.pointsAwarded === 3 ? 'amber' : ''}`}>
                    {p.actualRuns} ({p.actualBucket}) · +{p.pointsAwarded} pts
                  </span>
                ) : (
                  <span className="badge sky">Pending</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
