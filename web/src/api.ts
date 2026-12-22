const TOKEN_KEY = 'nexusops_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export async function apiFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (res.status === 401 && path !== '/api/auth/login') {
    clearToken();
    window.dispatchEvent(new Event('nexus-unauthorized'));
  }

  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`) as Error & {
      output?: string;
      status?: number;
      retryAfter?: number;
    };
    err.output = data?.output;
    err.status = res.status;
    if (typeof data?.retryAfter === 'number') {
      err.retryAfter = data.retryAfter;
    }
    throw err;
  }
  return data as T;
}

export function wsUrl(path: string, params: Record<string, string> = {}): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = getToken() || '';
  const search = new URLSearchParams({ ...params, token });
  return `${proto}//${window.location.host}${path}?${search.toString()}`;
}

export function rawFileUrl(filePath: string): string {
  const token = getToken() || '';
  const search = new URLSearchParams({ path: filePath, token });
  return `/api/storage/raw?${search.toString()}`;
}

export function formatBytes(bytes: number, decimals = 1): string {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(decimals))} ${sizes[i]}`;
}

export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatUptime(sec: number): string {
  if (!sec || sec <= 0) return '0s';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m ${Math.floor(sec % 60)}s`;
}
