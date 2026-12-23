// Clean up any legacy token previously stored in localStorage (now using HttpOnly; SameSite=Strict Cookie)
try {
  localStorage.removeItem('nexusops_token');
} catch {}

export const machineId = window.location.pathname.match(/^\/node\/([a-f0-9]+)\//)?.[1];
export const machinePrefix = machineId ? `/api/machines/${machineId}` : '';
export const nodePath = machineId ? `/node/${machineId}` : '';
export const screenPrefsKey = 'nexusops_screen_prefs_v1' + nodePath;

export async function apiFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...((options.headers as Record<string, string>) || {}),
  };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(machinePrefix + path, {
    ...options,
    headers,
    credentials: 'same-origin',
  });
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (res.status === 401 && path !== '/api/auth/login') {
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

// Same-origin WebSocket URL (browser automatically attaches HttpOnly; SameSite=Strict session cookie)
export function wsUrl(path: string, params: Record<string, string> = {}): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const search = new URLSearchParams(params);
  const qs = search.toString();
  return `${proto}//${window.location.host}${machinePrefix}${path}${qs ? `?${qs}` : ''}`;
}

// Same-origin file download/preview URL (authenticated via HttpOnly session cookie, zero token in URL)
export function rawFileUrl(filePath: string): string {
  const search = new URLSearchParams({ path: filePath });
  return `${machinePrefix}/api/storage/raw?${search.toString()}`;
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
