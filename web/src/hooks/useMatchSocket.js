import { useEffect, useRef, useState, useCallback } from 'react';
import { api } from '../api.js';

const CACHE_KEY_PREFIX = 'krikbuzz_cache_';

function loadCachedState(matchId) {
  try {
    const raw = localStorage.getItem(`${CACHE_KEY_PREFIX}${matchId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveCachedState(matchId, payload) {
  try {
    localStorage.setItem(`${CACHE_KEY_PREFIX}${matchId}`, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

function buildWsUrl(matchId, since) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ matchId });
  if (since !== null && since !== undefined && since >= 0) {
    params.set('since', String(since));
  }
  return `${protocol}//${window.location.host}/ws?${params.toString()}`;
}

/**
 * Manages a resilient WebSocket connection with:
 * - Instant offline scorecard hydration from localStorage
 * - Automatic reconnect with exponential backoff
 * - Strict `since=<lastSeq>` replay so reconnecting fans never miss a ball
 * - Ordered deduplication by `seq`
 */
export function useMatchSocket(matchId = 'demo', { onWicket, onBallEvent } = {}) {
  const cached = useRef(loadCachedState(matchId));
  const [scoreboard, setScoreboard] = useState(cached.current?.scoreboard || null);
  const [balls, setBalls] = useState(cached.current?.balls || []);
  const [chatMessages, setChatMessages] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [summaries, setSummaries] = useState(cached.current?.summaries || []);
  const [viewers, setViewers] = useState(1);
  const [connectionState, setConnectionState] = useState('connecting'); // connecting | live | reconnecting | offline
  const [lastReplayedCount, setLastReplayedCount] = useState(0);
  const [loading, setLoading] = useState(!cached.current?.scoreboard);
  const [error, setError] = useState('');
  const [aiProvider, setAiProvider] = useState('grounded-local');
  const [simulatorRunning, setSimulatorRunning] = useState(true);
  const [lastBallFlash, setLastBallFlash] = useState(null);

  const lastSeqRef = useRef(cached.current?.lastSeq ?? null);
  const onWicketRef = useRef(onWicket);
  const onBallEventRef = useRef(onBallEvent);
  onWicketRef.current = onWicket;
  onBallEventRef.current = onBallEvent;

  const mergeBall = useCallback((prevBalls, incoming) => {
    const idx = prevBalls.findIndex((b) => b.seq === incoming.seq);
    if (idx >= 0) {
      const copy = [...prevBalls];
      copy[idx] = { ...copy[idx], ...incoming };
      return copy;
    }
    const next = [...prevBalls, incoming].sort((a, b) => a.seq - b.seq);
    return next.slice(-80);
  }, []);

  // Initial REST hydration for leaderboard, chat & authoritative match state
  const refreshAux = useCallback(async () => {
    try {
      const [matchRes, lbRes, chatRes] = await Promise.all([
        api.getMatch(matchId),
        api.getLeaderboard(matchId),
        api.getChat(matchId),
      ]);
      if (matchRes?.scoreboard) {
        setScoreboard(matchRes.scoreboard);
        setAiProvider(matchRes.aiProvider || 'grounded-local');
        setSimulatorRunning(Boolean(matchRes.simulatorRunning));
        setSummaries(matchRes.inningsSummaries || []);
        setViewers(matchRes.match?.viewers || 1);
      }
      if (Array.isArray(matchRes?.recentBalls) && matchRes.recentBalls.length > 0) {
        setBalls((prev) => {
          let merged = [...prev];
          for (const b of matchRes.recentBalls) {
            merged = mergeBall(merged, b);
          }
          const maxSeq = merged.at(-1)?.seq ?? lastSeqRef.current ?? 0;
          lastSeqRef.current = Math.max(lastSeqRef.current ?? 0, maxSeq);
          return merged;
        });
      }
      if (lbRes?.leaderboard) setLeaderboard(lbRes.leaderboard);
      if (chatRes?.messages) setChatMessages(chatRes.messages);
      setError('');
      setLoading(false);
    } catch (err) {
      setLoading(false);
      if (!cached.current?.scoreboard) {
        setError(err.message || 'Unable to load match data.');
      }
    }
  }, [matchId, mergeBall]);

  useEffect(() => {
    refreshAux();
  }, [refreshAux]);

  // Persist offline cache whenever scoreboard/balls update
  useEffect(() => {
    if (!scoreboard) return;
    saveCachedState(matchId, {
      scoreboard,
      balls: balls.slice(-40),
      summaries,
      lastSeq: lastSeqRef.current,
      savedAt: Date.now(),
    });
  }, [matchId, scoreboard, balls, summaries]);

  // Resilient WebSocket lifecycle with `since=<lastSeq>` replay
  useEffect(() => {
    let ws = null;
    let reconnectTimer = null;
    let retryCount = 0;
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      if (!navigator.onLine) {
        setConnectionState('offline');
        reconnectTimer = setTimeout(connect, 2500);
        return;
      }

      setConnectionState(retryCount === 0 ? 'connecting' : 'reconnecting');
      const since = lastSeqRef.current;
      ws = new WebSocket(buildWsUrl(matchId, since));

      ws.onopen = () => {
        retryCount = 0;
        setConnectionState('live');
        setError('');
      };

      ws.onmessage = (evt) => {
        let msg;
        try {
          msg = JSON.parse(evt.data);
        } catch {
          return;
        }

        if (msg.type === 'ball') {
          const prevMax = lastSeqRef.current ?? -1;
          if (msg.seq > prevMax) lastSeqRef.current = msg.seq;

          setBalls((prev) => mergeBall(prev, msg));
          if (msg.scoreboard) {
            setScoreboard(msg.scoreboard);
          }
          setLoading(false);

          if (!msg.replayed) {
            setLastBallFlash({
              seq: msg.seq,
              label: msg.wicket
                ? 'WICKET!'
                : msg.runsBatter === 6
                  ? 'SIX!'
                  : msg.runsBatter === 4
                    ? 'FOUR!'
                    : msg.extraType
                      ? msg.extraType.toUpperCase()
                      : `${msg.totalRuns}`,
              kind: msg.wicket
                ? 'wicket'
                : msg.runsBatter === 6
                  ? 'six'
                  : msg.runsBatter === 4
                    ? 'four'
                    : 'normal',
            });
            onBallEventRef.current?.(msg);
            if (msg.wicket) onWicketRef.current?.(msg);
          }
        } else if (msg.type === 'commentary_update') {
          setBalls((prev) =>
            prev.map((b) =>
              b.seq === msg.seq
                ? { ...b, commentary: msg.commentary, commentarySource: msg.commentarySource }
                : b,
            ),
          );
        } else if (msg.type === 'snapshot') {
          if (msg.scoreboard) setScoreboard(msg.scoreboard);
          if (typeof msg.lastSeq === 'number') {
            lastSeqRef.current = Math.max(lastSeqRef.current ?? 0, msg.lastSeq);
          }
          if (msg.replayedCount > 0) {
            setLastReplayedCount(msg.replayedCount);
            setTimeout(() => setLastReplayedCount(0), 4000);
          }
          if (typeof msg.viewers === 'number') setViewers(msg.viewers);
          setLoading(false);
        } else if (msg.type === 'chat' && msg.message) {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message].slice(-120);
          });
        } else if (msg.type === 'prediction_update' && msg.leaderboard) {
          setLeaderboard(msg.leaderboard);
        } else if (msg.type === 'innings_summary' && msg.summary) {
          setSummaries((prev) => {
            if (prev.some((s) => s.id === msg.summary.id)) return prev;
            return [...prev, msg.summary];
          });
        } else if (msg.type === 'viewers') {
          setViewers(msg.count);
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        retryCount += 1;
        setConnectionState(navigator.onLine ? 'reconnecting' : 'offline');
        const delay = Math.min(1000 * Math.pow(1.6, retryCount - 1), 8000);
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    const handleOnline = () => {
      if (ws?.readyState !== WebSocket.OPEN) {
        clearTimeout(reconnectTimer);
        retryCount = 0;
        connect();
      }
    };
    const handleOffline = () => setConnectionState('offline');

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      unmounted = true;
      clearTimeout(reconnectTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      ws?.close();
    };
  }, [matchId, mergeBall]);

  // Clear flash badge cleanly after brief animation
  useEffect(() => {
    if (!lastBallFlash) return;
    const t = setTimeout(() => setLastBallFlash(null), 1600);
    return () => clearTimeout(t);
  }, [lastBallFlash]);

  const appendChatMessage = useCallback((message) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === message.id)) return prev;
      return [...prev, message].slice(-120);
    });
  }, []);

  return {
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
    setLeaderboard,
    appendChatMessage,
    refreshAux,
  };
}
