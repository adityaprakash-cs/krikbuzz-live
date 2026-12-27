import React from 'react';
import { Bell, BellOff, LogOut, Radio, User, Users } from 'lucide-react';

export default function Header({
  scoreboard,
  viewers,
  connectionState,
  user,
  onOpenAuth,
  onLogout,
  notifSupported,
  notifEnabled,
  onToggleNotif,
}) {
  const statusLabel =
    connectionState === 'live'
      ? 'LIVE'
      : connectionState === 'reconnecting'
        ? 'SYNCING'
        : connectionState === 'offline'
          ? 'OFFLINE'
          : 'CONNECTING';

  return (
    <header className="topbar" role="banner">
      <div className="topbar-inner">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <Radio size={18} color="#fff" />
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="brand-title">
              Krikbuzz <span>Live</span>
            </div>
            <div className="brand-sub">
              {scoreboard ? scoreboard.title : 'Real-Time Match Centre'}
            </div>
          </div>
        </div>

        <div className="topbar-actions">
          <span
            className={`status-pill ${connectionState}`}
            role="status"
            aria-live="polite"
            title={`Connection status: ${statusLabel}`}
          >
            <span className="pulse-dot" aria-hidden="true" />
            {statusLabel}
          </span>

          <span className="status-pill tabular" title="Connected live fans" aria-label={`${viewers} fans watching`}>
            <Users size={13} aria-hidden="true" />
            {viewers}
          </span>

          {notifSupported && (
            <button
              type="button"
              className={`icon-btn ${notifEnabled ? 'active' : ''}`}
              onClick={onToggleNotif}
              aria-label={notifEnabled ? 'Disable wicket notifications' : 'Enable wicket notifications'}
              title={notifEnabled ? 'Wicket alerts ON' : 'Enable wicket alerts'}
            >
              {notifEnabled ? <Bell size={16} /> : <BellOff size={16} />}
            </button>
          )}

          {user ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                className="status-pill"
                title={`${user.name} (${user.role})`}
                style={{ maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                <User size={13} aria-hidden="true" />
                {user.name.split(' ')[0]}
              </span>
              <button
                type="button"
                className="icon-btn"
                onClick={onLogout}
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut size={15} />
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
              Sign in
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
