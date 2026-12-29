import {
  enableStaticFallbackMode,
  getLocalMediaUrl,
  getLocalPosterUrl,
  handleLocalApiRequest,
  isStaticFallbackMode,
} from './localFallback';

const TOKEN_STORAGE_KEY = 'mpc_auth_token';
const TICKET_STORAGE_KEY = 'mpc_media_ticket';

function safeStorageGet(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (value) {
      window.sessionStorage.setItem(key, value);
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // ignore restricted storage contexts
  }
}

let memoryToken: string | null = safeStorageGet(TOKEN_STORAGE_KEY);
let memoryMediaTicket: string | null = safeStorageGet(TICKET_STORAGE_KEY);

export function setAuthMemory(token: string | null | undefined, mediaTicket: string | null | undefined): void {
  if (token !== undefined) {
    memoryToken = token;
    safeStorageSet(TOKEN_STORAGE_KEY, token);
  }
  if (mediaTicket !== undefined) {
    memoryMediaTicket = mediaTicket;
    safeStorageSet(TICKET_STORAGE_KEY, mediaTicket);
  }
}

export function clearAuthMemory(): void {
  memoryToken = null;
  memoryMediaTicket = null;
  safeStorageSet(TOKEN_STORAGE_KEY, null);
  safeStorageSet(TICKET_STORAGE_KEY, null);
}

export function getMediaRawUrl(fileId: string): string {
  if (isStaticFallbackMode()) return getLocalMediaUrl(fileId);
  const base = `/api/media/${encodeURIComponent(fileId)}/raw`;
  return memoryMediaTicket ? `${base}?ticket=${encodeURIComponent(memoryMediaTicket)}` : base;
}

export function getMediaDownloadUrl(fileId: string): string {
  if (isStaticFallbackMode()) return getLocalMediaUrl(fileId);
  const base = `/api/media/${encodeURIComponent(fileId)}/download`;
  return memoryMediaTicket ? `${base}?ticket=${encodeURIComponent(memoryMediaTicket)}` : base;
}

export function triggerMediaDownload(fileId: string, fileName: string): void {
  const url = getMediaDownloadUrl(fileId);
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function getMediaStreamUrl(fileId: string, startSec?: number): string {
  if (isStaticFallbackMode()) return getLocalMediaUrl(fileId);
  const base = `/api/media/${encodeURIComponent(fileId)}/stream`;
  const params = new URLSearchParams();
  if (memoryMediaTicket) params.set('ticket', memoryMediaTicket);
  if (startSec && startSec > 0) params.set('start', String(startSec.toFixed(2)));
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function getMediaTranscodeStreamUrl(fileId: string, startSec?: number): string {
  if (isStaticFallbackMode()) return getLocalMediaUrl(fileId);
  const base = `/api/media/${encodeURIComponent(fileId)}/transcode-stream`;
  const params = new URLSearchParams();
  if (memoryMediaTicket) params.set('ticket', memoryMediaTicket);
  if (startSec && startSec > 0) params.set('start', String(startSec.toFixed(2)));
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function getMediaHlsUrl(fileId: string): string {
  if (isStaticFallbackMode()) return getLocalMediaUrl(fileId);
  const base = `/api/media/${encodeURIComponent(fileId)}/hls/index.m3u8`;
  return memoryMediaTicket ? `${base}?ticket=${encodeURIComponent(memoryMediaTicket)}` : base;
}

export function getMediaPosterUrl(fileId: string): string {
  if (isStaticFallbackMode()) return getLocalPosterUrl(fileId);
  const base = `/api/media/${encodeURIComponent(fileId)}/poster`;
  return memoryMediaTicket ? `${base}?ticket=${encodeURIComponent(memoryMediaTicket)}` : base;
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  if (isStaticFallbackMode()) {
    return handleLocalApiRequest<T>(url, options);
  }

  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'my-private-cloud');
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (
    options.body &&
    typeof options.body === 'string' &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers,
      credentials: 'include',
    });
  } catch (networkErr) {
    // Only fall back on auth endpoints if network cannot reach backend
    if (url.startsWith('/api/auth/status') || url.startsWith('/api/auth/login')) {
      enableStaticFallbackMode();
      return handleLocalApiRequest<T>(url, options);
    }
    throw networkErr;
  }

  if (!res.ok) {
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isJson = contentType.includes('application/json');

    // Non-JSON 404/405 proves the host is serving static files without server.ts
    if (
      !isJson &&
      (res.status === 404 || res.status === 405) &&
      (url.startsWith('/api/auth/status') || url.startsWith('/api/auth/login'))
    ) {
      enableStaticFallbackMode();
      return handleLocalApiRequest<T>(url, options);
    }

    let payload: { error?: string; [key: string]: unknown } = {};
    try {
      payload = await res.json();
    } catch {
      if (res.status >= 500) {
        payload = { error: `서버 응답 오류가 발생했습니다. (${res.status}) 잠시 후 다시 시도해 주세요.` };
      } else {
        payload = { error: `요청 처리에 실패했습니다. (${res.status})` };
      }
    }
    const err = new Error(payload.error || `요청 오류 (${res.status})`) as Error & {
      status?: number;
      data?: Record<string, unknown>;
    };
    err.status = res.status;
    err.data = payload;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }

  // If a static SPA rewrite answered /api/auth/status with 200 text/html index.html
  if (url.startsWith('/api/auth/status') || url.startsWith('/api/auth/login')) {
    enableStaticFallbackMode();
    return handleLocalApiRequest<T>(url, options);
  }

  return undefined as T;
}
