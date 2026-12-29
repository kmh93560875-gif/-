import type { AuditEntry, FolderItem, MediaItem, StorageSummary, TranscodeStatus } from '../types';

const MODE_KEY = 'mpc_static_mode';
const AUTH_KEY = 'mpc_local_auth_v1';
const DB_META_KEY = 'mpc_local_meta_v1';
const SESSION_KEY = 'mpc_local_session_v1';
const AUDIT_KEY = 'mpc_local_audit_v1';
const LOCK_KEY = 'mpc_local_lock_v1';

const IDB_NAME = 'mpc_local_cloud_v1';
const IDB_VERSION = 2;
const IDB_BLOBS_STORE = 'blobs';
const IDB_META_STORE = 'meta';
const META_DOC_KEY = 'db_meta';

// Default single-admin PBKDF2-SHA256 (100,000 iterations) verifier — no plaintext password in bundle
const DEFAULT_USERNAME = 'gyu357';
const DEFAULT_SALT_HEX = '943fe1cc895744488bf64142c4dcb439';
const DEFAULT_HASH_HEX = '8e656ff1e03ea2e5e5b7ba74318274833badc82d7df752915074da29fa4bf58e';
const PBKDF2_ITERATIONS = 100000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

interface LocalAuthRecord {
  username: string;
  saltHex: string;
  hashHex: string;
  passwordChangedFromDefault: boolean;
  updatedAt: string;
}

interface LocalDbMeta {
  folders: FolderItem[];
  files: Array<MediaItem & { blobKey: string }>;
  storageLabel: string;
}

interface LocalLockState {
  failedAttempts: number;
  lockedUntil: number;
}

interface PendingUpload {
  uploadId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  folderId: string;
  chunkSize: number;
  totalChunks: number;
  chunks: Map<number, ArrayBuffer>;
  receivedBytes: number;
  createdAt: string;
}

const pendingUploads = new Map<string, PendingUpload>();
const objectUrlCache = new Map<string, string>();
const posterUrlCache = new Map<string, string>();
let staticModeActive = false;
let dbPromise: Promise<IDBDatabase> | null = null;

try {
  staticModeActive = typeof window !== 'undefined' && window.sessionStorage.getItem(MODE_KEY) === '1';
} catch {
  staticModeActive = false;
}

export function isStaticFallbackMode(): boolean {
  return staticModeActive;
}

export function enableStaticFallbackMode(): void {
  staticModeActive = true;
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(MODE_KEY, '1');
    }
  } catch {
    // ignore storage restrictions
  }
}

async function requestPersistentStorage(): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      await navigator.storage.persist();
    }
  } catch {
    // non-fatal
  }
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function derivePbkdf2Hex(password: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const saltBytes = hexToBytes(saltHex);
  const saltBuffer = saltBytes.buffer.slice(saltBytes.byteOffset, saltBytes.byteOffset + saltBytes.byteLength) as ArrayBuffer;
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function getLocalAuth(): LocalAuthRecord {
  const stored = readJson<LocalAuthRecord | null>(AUTH_KEY, null);
  if (stored && stored.username && stored.saltHex && stored.hashHex) {
    return stored;
  }
  const initial: LocalAuthRecord = {
    username: DEFAULT_USERNAME,
    saltHex: DEFAULT_SALT_HEX,
    hashHex: DEFAULT_HASH_HEX,
    passwordChangedFromDefault: false,
    updatedAt: new Date().toISOString(),
  };
  writeJson(AUTH_KEY, initial);
  return initial;
}

function getLocalLock(): { locked: boolean; remainingSeconds: number; failedAttempts: number } {
  const state = readJson<LocalLockState>(LOCK_KEY, { failedAttempts: 0, lockedUntil: 0 });
  const now = Date.now();
  if (state.lockedUntil > now) {
    return {
      locked: true,
      remainingSeconds: Math.ceil((state.lockedUntil - now) / 1000),
      failedAttempts: state.failedAttempts,
    };
  }
  if (state.lockedUntil > 0) {
    writeJson(LOCK_KEY, { failedAttempts: 0, lockedUntil: 0 });
    return { locked: false, remainingSeconds: 0, failedAttempts: 0 };
  }
  return { locked: false, remainingSeconds: 0, failedAttempts: state.failedAttempts };
}

function registerLocalFail(): { locked: boolean; remainingSeconds: number; failedAttempts: number } {
  const state = readJson<LocalLockState>(LOCK_KEY, { failedAttempts: 0, lockedUntil: 0 });
  state.failedAttempts += 1;
  if (state.failedAttempts >= MAX_FAILED_ATTEMPTS) {
    state.lockedUntil = Date.now() + LOCKOUT_MS;
  }
  writeJson(LOCK_KEY, state);
  return getLocalLock();
}

function resetLocalLock(): void {
  writeJson(LOCK_KEY, { failedAttempts: 0, lockedUntil: 0 });
}

function getLocalSession(): { token: string; username: string; expiresAt: number } | null {
  const s = readJson<{ token: string; username: string; expiresAt: number } | null>(SESSION_KEY, null);
  if (!s || s.expiresAt <= Date.now()) {
    try {
      window.localStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
    return null;
  }
  return s;
}

function appendLocalAudit(action: AuditEntry['action'], detail: string): void {
  const list = readJson<AuditEntry[]>(AUDIT_KEY, []);
  const entry: AuditEntry = {
    id: makeUuid(),
    timestamp: new Date().toISOString(),
    action,
    ip: 'local-browser',
    userAgent: navigator.userAgent.slice(0, 180),
    detail,
  };
  writeJson(AUDIT_KEY, [entry, ...list].slice(0, 100));
}

function createInitialMeta(): LocalDbMeta {
  const now = new Date().toISOString();
  return {
    folders: [
      { id: 'f-photos', name: '01. 사진', description: '사진 파일', parentId: null, createdAt: now, updatedAt: now, itemCount: 0, subfolderCount: 0, totalSize: 0 },
      { id: 'f-videos', name: '02. 동영상', description: '동영상 파일', parentId: null, createdAt: now, updatedAt: now, itemCount: 0, subfolderCount: 0, totalSize: 0 },
      { id: 'f-daily', name: '03. 일상', description: '일상 기록', parentId: null, createdAt: now, updatedAt: now, itemCount: 0, subfolderCount: 0, totalSize: 0 },
      { id: 'f-travel', name: '04. 여행', description: '여행 사진 및 영상', parentId: null, createdAt: now, updatedAt: now, itemCount: 0, subfolderCount: 0, totalSize: 0 },
      { id: 'f-family', name: '05. 가족', description: '개인 기록', parentId: null, createdAt: now, updatedAt: now, itemCount: 0, subfolderCount: 0, totalSize: 0 },
      { id: 'f-private', name: '06. 개인 보관', description: '기타 파일', parentId: null, createdAt: now, updatedAt: now, itemCount: 0, subfolderCount: 0, totalSize: 0 },
    ],
    files: [],
    storageLabel: '브라우저 로컬 저장소',
  };
}

function openBlobDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    let settled = false;
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_BLOBS_STORE)) {
        db.createObjectStore(IDB_BLOBS_STORE);
      }
      if (!db.objectStoreNames.contains(IDB_META_STORE)) {
        db.createObjectStore(IDB_META_STORE);
      }
    };
    req.onblocked = () => {
      if (!settled) {
        settled = true;
        dbPromise = null;
        reject(new Error('다른 브라우저 탭이 저장소를 사용 중입니다. 기존 탭을 닫고 새로고침해 주세요.'));
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      if (!settled) {
        settled = true;
        resolve(db);
      }
    };
    req.onerror = () => {
      if (!settled) {
        settled = true;
        dbPromise = null;
        reject(req.error || new Error('브라우저 저장소(IndexedDB)를 열 수 없습니다.'));
      }
    };
  });
  return dbPromise;
}

async function getLocalMeta(): Promise<LocalDbMeta> {
  const db = await openBlobDb();
  const idbResult = await new Promise<{ found: boolean; value: LocalDbMeta | null }>((resolve, reject) => {
    const tx = db.transaction(IDB_META_STORE, 'readonly');
    const req = tx.objectStore(IDB_META_STORE).get(META_DOC_KEY);
    req.onsuccess = () => {
      if (req.result && Array.isArray(req.result.folders) && Array.isArray(req.result.files)) {
        resolve({ found: true, value: req.result as LocalDbMeta });
      } else {
        resolve({ found: false, value: null });
      }
    };
    req.onerror = () => reject(req.error || new Error('저장된 목록을 불러오지 못했습니다.'));
  });

  // Never overwrite existing storage on read error; only initialize when genuinely empty
  if (idbResult.found && idbResult.value) {
    return idbResult.value;
  }

  const legacy = readJson<LocalDbMeta | null>(DB_META_KEY, null);
  const meta = legacy && Array.isArray(legacy.folders) && Array.isArray(legacy.files) ? legacy : createInitialMeta();
  await saveLocalMeta(meta);
  return meta;
}

async function saveLocalMeta(meta: LocalDbMeta): Promise<void> {
  const db = await openBlobDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_META_STORE, 'readwrite');
    tx.objectStore(IDB_META_STORE).put(meta, META_DOC_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('폴더·파일 목록 저장에 실패했습니다.'));
  });
  // Keep lightweight backup mirror when possible
  writeJson(DB_META_KEY, meta);
}

async function putBlob(key: string, blob: Blob): Promise<void> {
  const db = await openBlobDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_BLOBS_STORE, 'readwrite');
    tx.objectStore(IDB_BLOBS_STORE).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error('브라우저 저장 공간이 부족하거나 차단되어 파일을 저장하지 못했습니다.'));
    tx.onabort = () => reject(new Error('파일 저장이 중단되었습니다. 저장 공간을 확인해 주세요.'));
  });
}

async function getBlob(key: string): Promise<Blob | null> {
  const db = await openBlobDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_BLOBS_STORE, 'readonly');
    const req = tx.objectStore(IDB_BLOBS_STORE).get(key);
    req.onsuccess = () => resolve((req.result as Blob) || null);
    req.onerror = () => reject(req.error || new Error('파일 불러오기에 실패했습니다.'));
  });
}

async function deleteBlob(key: string): Promise<void> {
  try {
    const db = await openBlobDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_BLOBS_STORE, 'readwrite');
      tx.objectStore(IDB_BLOBS_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore cleanup error
  }
}

function revokeCachedUrls(fileId: string): void {
  const url = objectUrlCache.get(fileId);
  if (url) {
    URL.revokeObjectURL(url);
    objectUrlCache.delete(fileId);
  }
  const poster = posterUrlCache.get(fileId);
  if (poster) {
    URL.revokeObjectURL(poster);
    posterUrlCache.delete(fileId);
  }
}

async function warmAndVerifyFiles(meta: LocalDbMeta): Promise<Array<MediaItem & { blobKey: string }>> {
  // Never delete entries from meta.files during read/warm to prevent accidental data loss on transient errors
  await Promise.all(
    meta.files.map(async (f) => {
      if (objectUrlCache.has(f.id)) return;
      try {
        const blob = await getBlob(f.blobKey);
        if (blob && blob.size > 0) {
          objectUrlCache.set(f.id, URL.createObjectURL(blob));
        }
      } catch {
        // leave metadata intact; user can retry or explicitly delete
      }
    })
  );
  return meta.files;
}

export function getLocalMediaUrl(fileId: string): string {
  return objectUrlCache.get(fileId) || '';
}

export function getLocalPosterUrl(fileId: string): string {
  return posterUrlCache.get(fileId) || '';
}

function inferKind(mime: string, name: string): 'image' | 'video' | 'other' {
  const lower = (mime || '').toLowerCase();
  if (lower.startsWith('image/')) return 'image';
  if (lower.startsWith('video/')) return 'video';
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'bmp', 'avif'].includes(ext)) return 'image';
  if (['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'ogg', '3gp'].includes(ext)) return 'video';
  return 'other';
}

function collectDescendants(folders: FolderItem[], rootId: string): Set<string> {
  const set = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (f.parentId && set.has(f.parentId) && !set.has(f.id)) {
        set.add(f.id);
        changed = true;
      }
    }
  }
  return set;
}

function buildFolderSummaries(meta: LocalDbMeta): FolderItem[] {
  return meta.folders.map((folder) => {
    const desc = collectDescendants(meta.folders, folder.id);
    let itemCount = 0;
    let totalSize = 0;
    const subfolderCount = meta.folders.filter((f) => f.parentId === folder.id).length;
    for (const file of meta.files) {
      if (desc.has(file.folderId)) {
        itemCount += 1;
        totalSize += file.size;
      }
    }
    return { ...folder, itemCount, subfolderCount, totalSize };
  });
}

function makeError(message: string, status: number, data?: Record<string, unknown>): Error {
  const err = new Error(message) as Error & { status?: number; data?: Record<string, unknown> };
  err.status = status;
  err.data = data || { error: message };
  return err;
}

function parseJsonBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (!body || typeof body !== 'string') return {};
  try {
    return JSON.parse(body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function requireLocalSession(): void {
  if (!getLocalSession()) {
    throw makeError('로그인이 필요합니다.', 401);
  }
}

async function generateLocalVideoPoster(fileId: string, blobUrl: string): Promise<void> {
  if (!blobUrl || posterUrlCache.has(fileId)) return;
  try {
    await new Promise<void>((resolve) => {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      const timer = window.setTimeout(() => {
        video.src = '';
        resolve();
      }, 4000);
      video.onloadeddata = () => {
        video.currentTime = Math.min(0.5, (video.duration || 1) * 0.1);
      };
      video.onseeked = () => {
        window.clearTimeout(timer);
        try {
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            const scale = Math.min(1, 640 / video.videoWidth);
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
            canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              canvas.toBlob(
                (posterBlob) => {
                  if (posterBlob) {
                    posterUrlCache.set(fileId, URL.createObjectURL(posterBlob));
                  }
                  video.src = '';
                  resolve();
                },
                'image/jpeg',
                0.85
              );
              return;
            }
          }
        } catch {
          // ignore canvas errors
        }
        video.src = '';
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.src = blobUrl;
    });
  } catch {
    // non-fatal
  }
}

export async function handleLocalApiRequest<T = unknown>(
  urlStr: string,
  options: RequestInit = {}
): Promise<T> {
  const parsedUrl = new URL(urlStr, 'http://local.invalid');
  const pathname = parsedUrl.pathname;
  const method = (options.method || 'GET').toUpperCase();

  // ---- Auth ----
  if (pathname === '/api/auth/status' && method === 'GET') {
    const auth = getLocalAuth();
    const session = getLocalSession();
    const lock = getLocalLock();
    if (!session) {
      return {
        authenticated: false,
        username: null,
        totpEnabled: false,
        passwordChangedFromDefault: true,
        lockoutRemainingSeconds: lock.remainingSeconds,
        failedAttempts: lock.failedAttempts,
      } as T;
    }
    void requestPersistentStorage();
    const meta = await getLocalMeta();
    await warmAndVerifyFiles(meta);
    return {
      authenticated: true,
      username: auth.username,
      totpEnabled: false,
      passwordChangedFromDefault: auth.passwordChangedFromDefault,
      lockoutRemainingSeconds: 0,
      failedAttempts: 0,
      mediaTicket: 'local',
    } as T;
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const lock = getLocalLock();
    if (lock.locked) {
      throw makeError(
        `로그인 실패 횟수 초과로 접근이 일시 차단되었습니다. ${Math.ceil(lock.remainingSeconds / 60)}분 후 다시 시도해 주세요.`,
        429,
        { lockoutRemainingSeconds: lock.remainingSeconds, failedAttempts: lock.failedAttempts }
      );
    }
    const body = parseJsonBody(options.body);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username || !password) {
      throw makeError('아이디와 비밀번호를 모두 입력해 주세요.', 400);
    }

    const auth = getLocalAuth();
    const derived = await derivePbkdf2Hex(password, auth.saltHex);
    const userOk = timingSafeEqualStr(username, auth.username);
    const passOk = timingSafeEqualStr(derived, auth.hashHex);

    if (!userOk || !passOk) {
      const next = registerLocalFail();
      appendLocalAudit('login_failed', `잘못된 계정 정보 (누적 ${next.failedAttempts}/${MAX_FAILED_ATTEMPTS})`);
      if (next.locked) {
        throw makeError(`로그인 ${MAX_FAILED_ATTEMPTS}회 실패로 15분간 접근이 차단됩니다.`, 429, {
          lockoutRemainingSeconds: next.remainingSeconds,
          failedAttempts: next.failedAttempts,
        });
      }
      throw makeError(
        `아이디 또는 비밀번호가 일치하지 않습니다. (남은 시도 ${Math.max(0, MAX_FAILED_ATTEMPTS - next.failedAttempts)}회)`,
        401,
        { failedAttempts: next.failedAttempts, lockoutRemainingSeconds: 0 }
      );
    }

    resetLocalLock();
    const token = `local-${makeUuid()}`;
    writeJson(SESSION_KEY, {
      token,
      username: auth.username,
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
    });
    appendLocalAudit('login_success', '관리자 로그인 성공 (로컬 브라우저 모드)');
    void requestPersistentStorage();
    const meta = await getLocalMeta();
    await warmAndVerifyFiles(meta);
    return {
      authenticated: true,
      token,
      mediaTicket: 'local',
      username: auth.username,
      totpEnabled: false,
      passwordChangedFromDefault: auth.passwordChangedFromDefault,
    } as T;
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    try {
      window.localStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
    appendLocalAudit('logout', '관리자 로그아웃');
    return { ok: true } as T;
  }

  if (pathname === '/api/auth/change-credentials' && method === 'POST') {
    requireLocalSession();
    const body = parseJsonBody(options.body);
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newUsername = typeof body.newUsername === 'string' ? body.newUsername.trim() : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const auth = getLocalAuth();
    const curDerived = await derivePbkdf2Hex(currentPassword, auth.saltHex);
    if (!timingSafeEqualStr(curDerived, auth.hashHex)) {
      throw makeError('현재 비밀번호가 일치하지 않습니다.', 401);
    }
    if (newUsername && (newUsername.length < 3 || newUsername.length > 32 || !/^[a-zA-Z0-9._-]+$/.test(newUsername))) {
      throw makeError('아이디는 영문, 숫자, ._-, 3~32자로 입력해 주세요.', 400);
    }
    if (newPassword && newPassword.length < 6) {
      throw makeError('새 비밀번호는 최소 6자 이상이어야 합니다.', 400);
    }
    if (!newUsername && !newPassword) {
      throw makeError('변경할 아이디 또는 비밀번호를 입력해 주세요.', 400);
    }
    if (newUsername) auth.username = newUsername;
    if (newPassword) {
      const saltBytes = crypto.getRandomValues(new Uint8Array(16));
      auth.saltHex = bytesToHex(saltBytes);
      auth.hashHex = await derivePbkdf2Hex(newPassword, auth.saltHex);
      auth.passwordChangedFromDefault = true;
    }
    auth.updatedAt = new Date().toISOString();
    writeJson(AUTH_KEY, auth);
    const token = `local-${makeUuid()}`;
    writeJson(SESSION_KEY, {
      token,
      username: auth.username,
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
    });
    appendLocalAudit('credentials_changed', '관리자 계정 정보 변경 (로컬 브라우저 모드)');
    return {
      ok: true,
      token,
      mediaTicket: 'local',
      username: auth.username,
      passwordChangedFromDefault: auth.passwordChangedFromDefault,
    } as T;
  }

  if (pathname.startsWith('/api/auth/totp/')) {
    requireLocalSession();
    throw makeError('2단계 인증(OTP)은 Node.js 백엔드 서버가 실행 중인 환경에서 지원됩니다.', 400);
  }

  if (pathname === '/api/auth/audit' && method === 'GET') {
    requireLocalSession();
    return { logs: readJson<AuditEntry[]>(AUDIT_KEY, []) } as T;
  }

  // ---- Folders ----
  if (pathname === '/api/folders' && method === 'GET') {
    requireLocalSession();
    const meta = await getLocalMeta();
    return { folders: buildFolderSummaries(meta) } as T;
  }

  if (pathname === '/api/folders' && method === 'POST') {
    requireLocalSession();
    const body = parseJsonBody(options.body);
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
    if (!name) throw makeError('폴더 이름을 입력해 주세요.', 400);
    const meta = await getLocalMeta();
    const now = new Date().toISOString();
    const parentId = typeof body.parentId === 'string' && body.parentId ? body.parentId : null;
    const folder: FolderItem = {
      id: `f-${makeUuid()}`,
      name,
      description: typeof body.description === 'string' ? body.description.trim().slice(0, 120) : '',
      parentId: parentId && meta.folders.some((f) => f.id === parentId) ? parentId : null,
      createdAt: now,
      updatedAt: now,
      itemCount: 0,
      subfolderCount: 0,
      totalSize: 0,
    };
    meta.folders.push(folder);
    await saveLocalMeta(meta);
    return { folder, folders: buildFolderSummaries(meta) } as T;
  }

  const folderMatch = pathname.match(/^\/api\/folders\/([^/]+)$/);
  if (folderMatch) {
    requireLocalSession();
    const folderId = decodeURIComponent(folderMatch[1]);
    const meta = await getLocalMeta();
    const folder = meta.folders.find((f) => f.id === folderId);
    if (!folder) throw makeError('폴더를 찾을 수 없습니다.', 404);

    if (method === 'PATCH') {
      const body = parseJsonBody(options.body);
      if (typeof body.name === 'string' && body.name.trim()) {
        folder.name = body.name.trim().slice(0, 80);
      }
      if (typeof body.description === 'string') {
        folder.description = body.description.trim().slice(0, 120);
      }
      if (body.parentId !== undefined) {
        const nextParent = typeof body.parentId === 'string' && body.parentId ? body.parentId : null;
        if (nextParent === folder.id) {
          throw makeError('자기 자신의 하위 폴더로 이동할 수 없습니다.', 400);
        }
        const desc = collectDescendants(meta.folders, folder.id);
        if (nextParent && desc.has(nextParent)) {
          throw makeError('자식 폴더 내부로 이동할 수 없습니다.', 400);
        }
        folder.parentId = nextParent;
      }
      folder.updatedAt = new Date().toISOString();
      await saveLocalMeta(meta);
      return { folder, folders: buildFolderSummaries(meta) } as T;
    }

    if (method === 'DELETE') {
      const desc = collectDescendants(meta.folders, folderId);
      const removedFiles = meta.files.filter((f) => desc.has(f.folderId));
      for (const rf of removedFiles) {
        revokeCachedUrls(rf.id);
        void deleteBlob(rf.blobKey);
      }
      meta.files = meta.files.filter((f) => !desc.has(f.folderId));
      meta.folders = meta.folders.filter((f) => !desc.has(f.id));
      await saveLocalMeta(meta);
      return { ok: true, deletedFiles: removedFiles.length, folders: buildFolderSummaries(meta) } as T;
    }
  }

  // ---- Files ----
  if (pathname === '/api/files' && method === 'GET') {
    requireLocalSession();
    const meta = await getLocalMeta();
    const validFiles = await warmAndVerifyFiles(meta);
    const rawFolderId = parsedUrl.searchParams.get('folderId') || '';
    const folderId = rawFolderId && rawFolderId !== 'all' ? rawFolderId : '';
    const recursive = parsedUrl.searchParams.get('recursive') === 'true';
    const typeFilter = parsedUrl.searchParams.get('type') || 'all';
    const search = (parsedUrl.searchParams.get('search') || parsedUrl.searchParams.get('q') || '').trim().toLowerCase();
    const sort = parsedUrl.searchParams.get('sort') || 'date_desc';

    let list = [...validFiles];
    if (folderId) {
      const allowed = recursive ? collectDescendants(meta.folders, folderId) : new Set([folderId]);
      list = list.filter((f) => allowed.has(f.folderId));
    }
    if (typeFilter === 'image' || typeFilter === 'video' || typeFilter === 'other') {
      list = list.filter((f) => f.kind === typeFilter);
    }
    if (search) {
      list = list.filter((f) => f.name.toLowerCase().includes(search) || f.originalName.toLowerCase().includes(search));
    }
    list.sort((a, b) => {
      if (sort === 'date_asc') return a.createdAt.localeCompare(b.createdAt);
      if (sort === 'name_asc') return a.name.localeCompare(b.name, 'ko');
      if (sort === 'name_desc') return b.name.localeCompare(a.name, 'ko');
      if (sort === 'size_desc') return b.size - a.size;
      return b.createdAt.localeCompare(a.createdAt);
    });
    return {
      files: list.map(({ blobKey: _ignored, ...rest }) => rest),
    } as T;
  }

  if (pathname === '/api/files/bulk-move' && method === 'POST') {
    requireLocalSession();
    const body = parseJsonBody(options.body);
    const fileIds = Array.isArray(body.fileIds) ? body.fileIds.map(String) : [];
    const targetFolderId = String(body.targetFolderId || '');
    const meta = await getLocalMeta();
    if (!meta.folders.some((f) => f.id === targetFolderId)) {
      throw makeError('대상 폴더를 찾을 수 없습니다.', 404);
    }
    const idSet = new Set(fileIds);
    const now = new Date().toISOString();
    for (const f of meta.files) {
      if (idSet.has(f.id)) {
        f.folderId = targetFolderId;
        f.updatedAt = now;
      }
    }
    await saveLocalMeta(meta);
    return { ok: true } as T;
  }

  if (pathname === '/api/files/bulk-delete' && method === 'POST') {
    requireLocalSession();
    const body = parseJsonBody(options.body);
    const fileIds = new Set(Array.isArray(body.fileIds) ? body.fileIds.map(String) : []);
    const meta = await getLocalMeta();
    for (const f of meta.files) {
      if (fileIds.has(f.id)) {
        revokeCachedUrls(f.id);
        void deleteBlob(f.blobKey);
      }
    }
    meta.files = meta.files.filter((f) => !fileIds.has(f.id));
    await saveLocalMeta(meta);
    return { ok: true } as T;
  }

  const fileMatch = pathname.match(/^\/api\/files\/([^/]+)$/);
  if (fileMatch) {
    requireLocalSession();
    const fileId = decodeURIComponent(fileMatch[1]);
    const meta = await getLocalMeta();
    const idx = meta.files.findIndex((f) => f.id === fileId);
    if (idx === -1) throw makeError('파일을 찾을 수 없습니다.', 404);
    const file = meta.files[idx];

    if (method === 'PATCH') {
      const body = parseJsonBody(options.body);
      if (typeof body.name === 'string' && body.name.trim()) {
        file.name = body.name.trim().slice(0, 160);
      }
      if (typeof body.folderId === 'string' && meta.folders.some((f) => f.id === body.folderId)) {
        file.folderId = body.folderId;
      }
      file.updatedAt = new Date().toISOString();
      await saveLocalMeta(meta);
      const { blobKey: _ignored, ...rest } = file;
      return { file: rest } as T;
    }

    if (method === 'DELETE') {
      revokeCachedUrls(file.id);
      await deleteBlob(file.blobKey);
      meta.files.splice(idx, 1);
      await saveLocalMeta(meta);
      return { ok: true } as T;
    }
  }

  // ---- Uploads (IndexedDB Blob assembly) ----
  if (pathname === '/api/uploads/pending' && method === 'GET') {
    requireLocalSession();
    return { uploads: [] } as T;
  }

  if (pathname === '/api/uploads/init' && method === 'POST') {
    requireLocalSession();
    const body = parseJsonBody(options.body);
    const fileName = String(body.fileName || 'file').trim().slice(0, 200);
    const fileSize = Number(body.fileSize || 0);
    const mimeType = String(body.mimeType || 'application/octet-stream').slice(0, 120);
    const folderId = String(body.folderId || '');
    const chunkSize = Math.min(Math.max(Number(body.chunkSize || 4 * 1024 * 1024), 256 * 1024), 16 * 1024 * 1024);
    const totalChunks = fileSize === 0 ? 1 : Math.ceil(fileSize / chunkSize);
    const uploadId = makeUuid();
    pendingUploads.set(uploadId, {
      uploadId,
      fileName,
      fileSize,
      mimeType,
      folderId,
      chunkSize,
      totalChunks,
      chunks: new Map(),
      receivedBytes: 0,
      createdAt: new Date().toISOString(),
    });
    return { uploadId, chunkSize, totalChunks, receivedChunks: [], receivedBytes: 0 } as T;
  }

  const uploadStatusMatch = pathname.match(/^\/api\/uploads\/([^/]+)\/status$/);
  if (uploadStatusMatch && method === 'GET') {
    requireLocalSession();
    const rec = pendingUploads.get(decodeURIComponent(uploadStatusMatch[1]));
    if (!rec) throw makeError('업로드 세션을 찾을 수 없습니다.', 404);
    return {
      uploadId: rec.uploadId,
      receivedChunks: Array.from(rec.chunks.keys()).sort((a, b) => a - b),
      receivedBytes: rec.receivedBytes,
      totalChunks: rec.totalChunks,
      chunkSize: rec.chunkSize,
    } as T;
  }

  const uploadChunkMatch = pathname.match(/^\/api\/uploads\/([^/]+)\/chunk$/);
  if (uploadChunkMatch && method === 'PUT') {
    requireLocalSession();
    const rec = pendingUploads.get(decodeURIComponent(uploadChunkMatch[1]));
    if (!rec) throw makeError('업로드 세션을 찾을 수 없습니다.', 404);
    const idx = Number(parsedUrl.searchParams.get('index'));
    let buf: ArrayBuffer;
    if (options.body instanceof ArrayBuffer) {
      buf = options.body;
    } else if (options.body instanceof Blob) {
      buf = await options.body.arrayBuffer();
    } else {
      buf = new ArrayBuffer(0);
    }
    if (!rec.chunks.has(idx)) {
      rec.receivedBytes += buf.byteLength;
    }
    rec.chunks.set(idx, buf);
    return { ok: true } as T;
  }

  const uploadCompleteMatch = pathname.match(/^\/api\/uploads\/([^/]+)\/complete$/);
  if (uploadCompleteMatch && method === 'POST') {
    requireLocalSession();
    const uploadId = decodeURIComponent(uploadCompleteMatch[1]);
    const rec = pendingUploads.get(uploadId);
    if (!rec) throw makeError('업로드 세션을 찾을 수 없습니다.', 404);

    const ordered: ArrayBuffer[] = [];
    for (let i = 0; i < rec.totalChunks; i += 1) {
      const part = rec.chunks.get(i);
      if (part) ordered.push(part);
    }
    pendingUploads.delete(uploadId);
    const blob = new Blob(ordered, { type: rec.mimeType || 'application/octet-stream' });
    const fileId = `m-${makeUuid()}`;
    const blobKey = `blob-${fileId}`;
    await requestPersistentStorage();
    await putBlob(blobKey, blob);

    // Read-back verification so upload is only marked complete after actual persistence
    const savedCheck = await getBlob(blobKey);
    if (!savedCheck || savedCheck.size !== blob.size) {
      throw makeError('파일이 브라우저 저장소에 정상적으로 기록되지 않았습니다. 저장 공간을 확인 후 다시 시도해 주세요.', 507);
    }

    const objUrl = URL.createObjectURL(savedCheck);
    objectUrlCache.set(fileId, objUrl);

    const kind = inferKind(rec.mimeType, rec.fileName);
    const now = new Date().toISOString();
    const meta = await getLocalMeta();
    const fallbackFolderId = kind === 'image' ? 'f-photos' : kind === 'video' ? 'f-videos' : 'f-private';
    const targetFolderId =
      rec.folderId && rec.folderId !== 'all' && meta.folders.some((f) => f.id === rec.folderId)
        ? rec.folderId
        : meta.folders.some((f) => f.id === fallbackFolderId)
          ? fallbackFolderId
          : meta.folders[0]?.id || 'f-private';
    const fileRec: MediaItem & { blobKey: string } = {
      id: fileId,
      folderId: targetFolderId,
      name: rec.fileName,
      originalName: rec.fileName,
      mimeType: rec.mimeType || blob.type || 'application/octet-stream',
      kind,
      size: blob.size,
      createdAt: now,
      updatedAt: now,
      blobKey,
    };
    meta.files.unshift(fileRec);
    await saveLocalMeta(meta);

    if (kind === 'video') {
      void generateLocalVideoPoster(fileId, objUrl);
    }
    const { blobKey: _ignored, ...rest } = fileRec;
    return { file: rest } as T;
  }

  const uploadDeleteMatch = pathname.match(/^\/api\/uploads\/([^/]+)$/);
  if (uploadDeleteMatch && method === 'DELETE') {
    requireLocalSession();
    pendingUploads.delete(decodeURIComponent(uploadDeleteMatch[1]));
    return { ok: true } as T;
  }

  // ---- Media status (native browser playback in static mode) ----
  const transcodeMatch = pathname.match(/^\/api\/media\/([^/]+)\/transcode-status$/);
  if (transcodeMatch && method === 'GET') {
    requireLocalSession();
    const status: TranscodeStatus = {
      status: 'native',
      progress: 100,
      readyMp4: false,
      container: 'browser-local',
      videoCodec: null,
      audioCodec: null,
      pixelFormat: null,
      width: null,
      height: null,
      fps: null,
      duration: null,
      browserCompatible: true,
    };
    return status as T;
  }

  // ---- Storage ----
  if (pathname === '/api/storage' && method === 'GET') {
    requireLocalSession();
    const meta = await getLocalMeta();
    await warmAndVerifyFiles(meta);
    let imageBytes = 0;
    let videoBytes = 0;
    let otherBytes = 0;
    let imageCount = 0;
    let videoCount = 0;
    let otherCount = 0;
    for (const f of meta.files) {
      if (f.kind === 'image') {
        imageBytes += f.size;
        imageCount += 1;
      } else if (f.kind === 'video') {
        videoBytes += f.size;
        videoCount += 1;
      } else {
        otherBytes += f.size;
        otherCount += 1;
      }
    }
    const usedBytes = imageBytes + videoBytes + otherBytes;
    const summary: StorageSummary = {
      usedBytes,
      capacityBytes: null,
      unlimited: true,
      storageLabel: meta.storageLabel || '브라우저 로컬 저장소',
      hostTotalBytes: 0,
      hostFreeBytes: 0,
      imageBytes,
      videoBytes,
      otherBytes,
      imageCount,
      videoCount,
      otherCount,
      folderCount: meta.folders.length,
      totalFileCount: meta.files.length,
    };
    return summary as T;
  }

  if (pathname === '/api/storage/config' && method === 'PATCH') {
    requireLocalSession();
    const body = parseJsonBody(options.body);
    const meta = await getLocalMeta();
    if (typeof body.label === 'string' && body.label.trim()) {
      meta.storageLabel = body.label.trim().slice(0, 60);
      await saveLocalMeta(meta);
    }
    return { ok: true, storageConfig: { label: meta.storageLabel } } as T;
  }

  throw makeError('요청한 기능을 현재 정적 배포 환경에서 사용할 수 없습니다.', 404);
}
