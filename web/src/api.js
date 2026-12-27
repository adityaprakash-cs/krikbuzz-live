const TOKEN_KEY = 'krikbuzz_token';
const USER_KEY = 'krikbuzz_user';

export function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function getStoredUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSession(token, user) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // ignore storage quota
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {
    // ignore
  }
}

export class ApiError extends Error {
  constructor(message, status, code, data) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function request(path, { method = 'GET', body, token } = {}) {
  const authToken = token !== undefined ? token : getStoredToken();
  const headers = { 'Content-Type': 'application/json' };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      data.error || `Request failed (${res.status})`,
      res.status,
      data.code,
      data,
    );
  }
  return data;
}

export const api = {
  health: () => request('/api/health'),
  signup: (payload) => request('/api/auth/signup', { method: 'POST', body: payload }),
  login: (payload) => request('/api/auth/login', { method: 'POST', body: payload }),
  me: () => request('/api/auth/me'),
  getMatches: () => request('/api/matches'),
  getMatch: (id = 'demo') => request(`/api/matches/${encodeURIComponent(id)}`),
  getBallsSince: (id = 'demo', since = 0) =>
    request(`/api/matches/${encodeURIComponent(id)}/balls?since=${since}`),
  getLeaderboard: (id = 'demo') =>
    request(`/api/matches/${encodeURIComponent(id)}/leaderboard`),
  getMyPredictions: (id = 'demo') =>
    request(`/api/matches/${encodeURIComponent(id)}/predictions/me`),
  submitPrediction: (id = 'demo', payload) =>
    request(`/api/matches/${encodeURIComponent(id)}/predictions`, {
      method: 'POST',
      body: payload,
    }),
  getChat: (id = 'demo') => request(`/api/matches/${encodeURIComponent(id)}/chat?limit=60`),
  postChat: (id = 'demo', text) =>
    request(`/api/matches/${encodeURIComponent(id)}/chat`, {
      method: 'POST',
      body: { text },
    }),
  askMatch: (id = 'demo', question) =>
    request(`/api/matches/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      body: { question },
    }),
  simulate: (id = 'demo', payload = {}) =>
    request(`/api/matches/${encodeURIComponent(id)}/simulate`, {
      method: 'POST',
      body: payload,
    }),
};
