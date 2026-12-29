let memoryToken: string | null = null;
let memoryMediaTicket: string | null = null;

export function setAuthMemory(token: string | null, mediaTicket: string | null): void {
  memoryToken = token;
  memoryMediaTicket = mediaTicket;
}

export function clearAuthMemory(): void {
  memoryToken = null;
  memoryMediaTicket = null;
}

export function getMediaRawUrl(fileId: string): string {
  const base = `/api/media/${encodeURIComponent(fileId)}/raw`;
  return memoryMediaTicket ? `${base}?ticket=${encodeURIComponent(memoryMediaTicket)}` : base;
}

export function getMediaDownloadUrl(fileId: string): string {
  const base = `/api/media/${encodeURIComponent(fileId)}/download`;
  return memoryMediaTicket ? `${base}?ticket=${encodeURIComponent(memoryMediaTicket)}` : base;
}

export function getMediaStreamUrl(fileId: string, startSec?: number): string {
  const base = `/api/media/${encodeURIComponent(fileId)}/stream`;
  const params = new URLSearchParams();
  if (memoryMediaTicket) params.set('ticket', memoryMediaTicket);
  if (startSec && startSec > 0) params.set('start', String(startSec.toFixed(2)));
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function getMediaTranscodeStreamUrl(fileId: string, startSec?: number): string {
  const base = `/api/media/${encodeURIComponent(fileId)}/transcode-stream`;
  const params = new URLSearchParams();
  if (memoryMediaTicket) params.set('ticket', memoryMediaTicket);
  if (startSec && startSec > 0) params.set('start', String(startSec.toFixed(2)));
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function getMediaHlsUrl(fileId: string): string {
  const base = `/api/media/${encodeURIComponent(fileId)}/hls/index.m3u8`;
  return memoryMediaTicket ? `${base}?ticket=${encodeURIComponent(memoryMediaTicket)}` : base;
}

export function getMediaPosterUrl(fileId: string): string {
  const base = `/api/media/${encodeURIComponent(fileId)}/poster`;
  return memoryMediaTicket ? `${base}?ticket=${encodeURIComponent(memoryMediaTicket)}` : base;
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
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

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let payload: { error?: string; [key: string]: unknown } = {};
    try {
      payload = await res.json();
    } catch {
      payload = { error: `요청 처리에 실패했습니다. (${res.status})` };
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
  return undefined as T;
}
