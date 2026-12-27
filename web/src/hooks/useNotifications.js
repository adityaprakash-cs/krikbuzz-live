import { useCallback, useEffect, useState } from 'react';

const PREF_KEY = 'krikbuzz_wicket_alerts';

export function useWicketNotifications() {
  const supported = typeof window !== 'undefined' && 'Notification' in window;
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(PREF_KEY) === 'true' && supported && Notification.permission === 'granted';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (supported && Notification.permission !== 'granted' && enabled) {
      setEnabled(false);
    }
  }, [supported, enabled]);

  const toggle = useCallback(async () => {
    if (!supported) return false;
    if (enabled) {
      setEnabled(false);
      localStorage.setItem(PREF_KEY, 'false');
      return false;
    }
    const perm =
      Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
    const ok = perm === 'granted';
    setEnabled(ok);
    localStorage.setItem(PREF_KEY, ok ? 'true' : 'false');
    return ok;
  }, [supported, enabled]);

  const notifyWicket = useCallback(
    (ball) => {
      if (!supported || !enabled || Notification.permission !== 'granted') return;
      try {
        new Notification('WICKET! · Krikbuzz Live', {
          body: `${ball.batter} is ${ball.wicketType || 'out'} off ${ball.bowler}! Score: ${ball.scoreboard?.runs}/${ball.scoreboard?.wickets} (${ball.scoreboard?.overs})`,
          icon: '/icon.svg',
          tag: `wicket-${ball.seq}`,
        });
      } catch {
        // ignore notification errors on restricted environments
      }
    },
    [supported, enabled],
  );

  return { supported, enabled, toggle, notifyWicket };
}
