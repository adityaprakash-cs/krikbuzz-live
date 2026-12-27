import React, { useState } from 'react';
import { Pause, Play, Shield, Zap } from 'lucide-react';
import { api } from '../api.js';

export default function AdminPanel({ matchId, user, simulatorRunning, setSimulatorRunning }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  if (!user || user.role !== 'admin') return null;

  const trigger = async (payload, label) => {
    setBusy(true);
    setStatus('');
    try {
      const res = await api.simulate(matchId, payload);
      if (typeof res.simulatorRunning === 'boolean') {
        setSimulatorRunning(res.simulatorRunning);
      }
      setStatus(label);
    } catch (err) {
      setStatus(err.message || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" aria-label="Admin simulator controls">
      <div className="card-header" style={{ marginBottom: 8 }}>
        <h2 className="card-title">
          <Shield size={16} color="#f5a623" aria-hidden="true" />
          Admin Match Control
        </h2>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() =>
            trigger(
              { action: simulatorRunning ? 'pause' : 'start' },
              simulatorRunning ? 'Auto-simulator paused' : 'Auto-simulator resumed',
            )
          }
        >
          {simulatorRunning ? <Pause size={13} /> : <Play size={13} />}
          {simulatorRunning ? 'Pause Auto' : 'Resume Auto'}
        </button>
      </div>

      <div className="muted">Inject a live delivery instantly (admin-only endpoint):</div>
      <div className="admin-grid">
        <button className="btn btn-sm" disabled={busy} onClick={() => trigger({ runs: 0 }, 'Dot ball')}>0</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => trigger({ runs: 1 }, '1 run')}>1</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => trigger({ runs: 4 }, 'FOUR!')}>4</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => trigger({ runs: 6 }, 'SIX!')}>6</button>
        <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => trigger({ wicket: true, wicketType: 'caught' }, 'WICKET!')}>W</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => trigger({ extraType: 'wd', extras: 1 }, 'Wide')}>Wd</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => trigger({ extraType: 'nb', extras: 1 }, 'No ball')}>Nb</button>
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => trigger({}, 'Random ball')}>
          <Zap size={12} /> Sim
        </button>
      </div>
      {status && <div className="muted" style={{ marginTop: 8, color: 'var(--emerald)' }}>{status}</div>}
    </section>
  );
}
