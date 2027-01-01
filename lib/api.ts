const API_URL = process.env.NEXT_PUBLIC_API_URL || 'https://parcelwalah.in';

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('pw_admin_token');
}

export function setToken(token: string): void {
  localStorage.setItem('pw_admin_token', token);
}

export function getRefreshToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('pw_admin_refresh_token');
}

export function setRefreshToken(token: string): void {
  localStorage.setItem('pw_admin_refresh_token', token);
}

export function clearAuth(): void {
  localStorage.removeItem('pw_admin_token');
  localStorage.removeItem('pw_admin_refresh_token');
  localStorage.removeItem('pw_admin_user');
}

export interface AdminUser {
  id: string;
  phoneNumber: string;
  name?: string;
  role: string;
}

export function getStoredUser(): AdminUser | null {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem('pw_admin_user');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function setStoredUser(user: AdminUser): void {
  localStorage.setItem('pw_admin_user', JSON.stringify(user));
}

/**
 * Access tokens live 15 minutes. Painting a zone or writing a notification
 * easily takes longer than that, and without a refresh the Save at the end
 * failed with a bare 401 — the work looked done and simply never saved.
 * So: on a 401, swap the refresh token for a fresh access token and replay
 * the request once. Only if that also fails is the session really over.
 */
let refreshing: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) return null;
    try {
      const res = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      const json = await res.json().catch(() => ({}));
      const token = json?.data?.accessToken || json?.accessToken;
      if (!res.ok || !token) return null;
      setToken(token);
      return token as string;
    } catch {
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function rawRequest(path: string, options: RequestInit, token: string | null) {
  const isNgrok = API_URL.includes('ngrok');
  return fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(isNgrok ? { 'ngrok-skip-browser-warning': 'true' } : {}),
      ...(options.headers as Record<string, string> | undefined ?? {}),
    },
  });
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  let res = await rawRequest(path, options, getToken());

  // Session expired mid-work: refresh once and replay, instead of losing
  // whatever the admin was about to save. Auth endpoints themselves are
  // excluded — a 401 there means bad OTP, not an expired session.
  if (res.status === 401 && !path.startsWith('/auth/')) {
    const token = await refreshAccessToken();
    if (token) res = await rawRequest(path, options, token);
  }

  let json: any;
  try { json = await res.json(); } catch { json = {}; }

  if (!res.ok) {
    const msg = json?.error?.message || json?.message || `Request failed (${res.status})`;
    if (res.status === 401) {
      clearAuth();
      // Say so plainly and go back to login, rather than leaving a dead
      // page where every button silently fails.
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
        window.location.href = '/login?expired=1';
      }
      throw new Error('Session khatm ho gaya — dobara login karo, phir Save dabao');
    }
    throw new Error(msg);
  }

  return (json.data ?? json) as T;
}
