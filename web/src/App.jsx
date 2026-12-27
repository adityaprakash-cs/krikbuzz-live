import React, { useEffect, useState } from 'react';
import {
  Activity,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Target,
  Trophy,
  WifiOff,
} from 'lucide-react';
import { api, clearSession, getStoredToken, getStoredUser, saveSession } from './api.js';
import { useMatchSocket } from './hooks/useMatchSocket.js';
import { useWicketNotifications } from './hooks/useNotifications.js';
import Header from './components/Header.jsx';
import Scoreboard from './components/Scoreboard.jsx';
import InningsSummary from './components/InningsSummary.jsx';
import BallFeed from './components/BallFeed.jsx';
import PredictionsPanel from './components/PredictionsPanel.jsx';
import LeaderboardPanel from './components/LeaderboardPanel.jsx';
import ChatPanel from './components/ChatPanel.jsx';
import AskPanel from './components/AskPanel.jsx';
import AdminPanel from './components/AdminPanel.jsx';
import AuthModal from './components/AuthModal.jsx';

const MATCH_ID = 'demo';

export default function App() {
  const [user, setUser] = useState(() => getStoredUser());
  const [authOpen, setAuthOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState('feed'); // feed | predict | chat | ask | board
  const [desktopDock, setDesktopDock] = useState('predict'); // predict | chat | ask | board
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 980 : true,
  );

  const notif = useWicketNotifications();

  const {
    scoreboard,
    balls,
    chatMessages,
    leaderboard,
    summaries,
    viewers,
    connectionState,
    lastReplayedCount,
    loading,
    error,
    aiProvider,
    simulatorRunning,
    setSimulatorRunning,
    lastBallFlash,
    appendChatMessage,
    refreshAux,
  } = useMatchSocket(MATCH_ID, {
    onWicket: (ball) => notif.notifyWicket(ball),
  });

  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 980);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Revalidate stored session on load
  useEffect(() => {
    if (!getStoredToken()) return;
    api
      .me()
      .then((res) => {
        if (res?.user) setUser(res.user);
      })
      .catch(() => {
        clearSession();
        setUser(null);
      });
  }, []);

  const handleAuthSuccess = (token, nextUser) => {
    saveSession(token, nextUser);
    setUser(nextUser);
  };

  const handleLogout = () => {
    clearSession();
    setUser(null);
  };

  const activeDock = isDesktop ? desktopDock : mobileTab;

  return (
    <div className="app-shell">
      <Header
        scoreboard={scoreboard}
        viewers={viewers}
        connectionState={connectionState}
        user={user}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={handleLogout}
        notifSupported={notif.supported}
        notifEnabled={notif.enabled}
        onToggleNotif={notif.toggle}
      />

      {connectionState === 'offline' && (
        <div className="banner" role="alert">
          <div className="banner-inner warn">
            <WifiOff size={15} />
            <span>
              You&apos;re offline — showing the last cached scorecard. Missed balls will replay automatically when you reconnect.
            </span>
          </div>
        </div>
      )}

      {lastReplayedCount > 0 && connectionState === 'live' && (
        <div className="banner" role="status">
          <div className="banner-inner info">
            <RefreshCw size={14} />
            <span>Caught up! Replayed {lastReplayedCount} ball{lastReplayedCount === 1 ? '' : 's'} with zero gaps.</span>
          </div>
        </div>
      )}

      {error && (
        <div className="banner" role="alert">
          <div className="banner-inner error">
            <span>{error}</span>
            <button type="button" className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={refreshAux}>
              Retry
            </button>
          </div>
        </div>
      )}

      <main className="main-layout">
        {/* Left / Primary Column */}
        <div className="left-column">
          {loading && !scoreboard ? (
            <div className="card empty-state" role="status">
              Loading live match centre…
            </div>
          ) : (
            <Scoreboard scoreboard={scoreboard} lastBallFlash={lastBallFlash} />
          )}

          {isDesktop ? (
            <>
              <InningsSummary summaries={summaries} />
              <BallFeed balls={balls} aiProvider={aiProvider} />
            </>
          ) : (
            mobileTab === 'feed' && (
              <>
                <InningsSummary summaries={summaries} />
                <BallFeed balls={balls} aiProvider={aiProvider} />
                <AdminPanel
                  matchId={MATCH_ID}
                  user={user}
                  simulatorRunning={simulatorRunning}
                  setSimulatorRunning={setSimulatorRunning}
                />
              </>
            )
          )}
        </div>

        {/* Right / Engagement Dock */}
        {(isDesktop || mobileTab !== 'feed') && (
          <aside className="right-column" aria-label="Interactive match panels">
            <nav className="dock-tabs" aria-label="Match centre panels">
              <button
                type="button"
                className={`dock-tab ${desktopDock === 'predict' ? 'active' : ''}`}
                onClick={() => setDesktopDock('predict')}
              >
                <Target size={15} /> Predict
              </button>
              <button
                type="button"
                className={`dock-tab ${desktopDock === 'chat' ? 'active' : ''}`}
                onClick={() => setDesktopDock('chat')}
              >
                <MessageSquare size={15} /> Chat
              </button>
              <button
                type="button"
                className={`dock-tab ${desktopDock === 'ask' ? 'active' : ''}`}
                onClick={() => setDesktopDock('ask')}
              >
                <Sparkles size={15} /> Ask AI
              </button>
              <button
                type="button"
                className={`dock-tab ${desktopDock === 'board' ? 'active' : ''}`}
                onClick={() => setDesktopDock('board')}
              >
                <Trophy size={15} /> Board
              </button>
            </nav>

            {activeDock === 'predict' && (
              <PredictionsPanel
                matchId={MATCH_ID}
                scoreboard={scoreboard}
                user={user}
                onOpenAuth={() => setAuthOpen(true)}
              />
            )}
            {activeDock === 'chat' && (
              <ChatPanel
                matchId={MATCH_ID}
                messages={chatMessages}
                user={user}
                onOpenAuth={() => setAuthOpen(true)}
                onMessageSent={appendChatMessage}
              />
            )}
            {activeDock === 'ask' && <AskPanel matchId={MATCH_ID} />}
            {activeDock === 'board' && (
              <LeaderboardPanel leaderboard={leaderboard} user={user} />
            )}

            {isDesktop && (
              <AdminPanel
                matchId={MATCH_ID}
                user={user}
                simulatorRunning={simulatorRunning}
                setSimulatorRunning={setSimulatorRunning}
              />
            )}
          </aside>
        )}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="bottom-nav" aria-label="Mobile navigation">
        {[
          { id: 'feed', label: 'Feed', Icon: Activity },
          { id: 'predict', label: 'Predict', Icon: Target },
          { id: 'chat', label: 'Chat', Icon: MessageSquare },
          { id: 'ask', label: 'Ask AI', Icon: Sparkles },
          { id: 'board', label: 'Board', Icon: Trophy },
        ].map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            className={`nav-item ${mobileTab === id ? 'active' : ''}`}
            onClick={() => setMobileTab(id)}
            aria-current={mobileTab === id ? 'page' : undefined}
          >
            <Icon size={18} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {authOpen && (
        <AuthModal onClose={() => setAuthOpen(false)} onSuccess={handleAuthSuccess} />
      )}
    </div>
  );
}
