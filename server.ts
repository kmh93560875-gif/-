import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from './server/totp.ts';
import {
  generatePosterImage,
  probeVideoFile,
  spawnHlsTranscoder,
  spawnLiveFragmentedMp4,
  transcodeToFaststartMp4,
  waitForFile,
} from './server/media.ts';
import type { MediaProbeInfo, TranscodeJobState } from './server/media.ts';
import {
  isR2Configured,
  mediaObjectKey,
  metaObjectKey,
  posterObjectKey,
  r2DeleteObject,
  r2EnsureLocalFile,
  r2GetJson,
  r2GetObjectStream,
  r2HeadObject,
  r2PutFile,
  r2PutJson,
} from './server/r2.ts';

dotenv.config();

const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

function resolveWritableDataDir(preferredDir: string): string {
  try {
    fs.mkdirSync(preferredDir, { recursive: true });
    const probe = path.join(preferredDir, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return preferredDir;
  } catch {
    const fallback = path.join(os.tmpdir(), 'my-private-cloud-data');
    fs.mkdirSync(fallback, { recursive: true });
    console.warn(`[MY PRIVATE CLOUD] ${preferredDir} is not writable; using fallback ${fallback}`);
    return fallback;
  }
}

const DATA_DIR = resolveWritableDataDir(path.resolve(process.env.DATA_ROOT || path.join(APP_ROOT, 'data')));
const STORAGE_ROOT = path.resolve(process.env.STORAGE_ROOT || path.join(DATA_DIR, 'storage'));
const UPLOADS_ROOT = path.resolve(path.join(DATA_DIR, 'uploads'));
const CACHE_ROOT = path.resolve(path.join(DATA_DIR, 'transcode-cache'));
const SEED_ROOT = path.resolve(path.join(APP_ROOT, 'data', 'seed'));
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const REVOKED_FILE = path.join(DATA_DIR, 'revoked.json');
const AUDIT_FILE = path.join(DATA_DIR, 'audit.json');
const UPLOADS_META_FILE = path.join(DATA_DIR, 'uploads.json');

const SESSION_COOKIE_NAME = 'mpc_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 1000 * 60 * 15; // 15 minutes
const DEFAULT_CAPACITY_BYTES = Number(process.env.STORAGE_CAPACITY_BYTES || 8 * 1024 * 1024 * 1024 * 1024); // 8 TB example

const DEFAULT_USERNAME = process.env.ADMIN_USERNAME || 'gyu357';
const DEFAULT_PASSWORD = process.env.ADMIN_PASSWORD || 'gyu357';

interface AuthRecord {
  username: string;
  passwordHash: string;
  salt: string;
  sessionSecret?: string;
  totpEnabled: boolean;
  totpSecret: string | null;
  totpPendingSecret: string | null;
  passwordChangedFromDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

interface FolderRecord {
  id: string;
  name: string;
  description: string;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface FileRecord {
  id: string;
  folderId: string;
  name: string;
  originalName: string;
  diskName: string;
  mimeType: string;
  kind: 'image' | 'video' | 'other';
  size: number;
  width?: number;
  height?: number;
  fps?: number | null;
  audioBitrate?: number | null;
  duration?: number;
  videoCodec?: string | null;
  audioCodec?: string | null;
  pixelFormat?: string | null;
  container?: string;
  browserCompatible?: boolean;
  createdAt: string;
  updatedAt: string;
  isSample?: boolean;
}

interface DatabaseRecord {
  folders: FolderRecord[];
  files: FileRecord[];
  storageConfig: {
    label: string;
    capacityBytes: number;
  };
}

interface SessionRecord {
  tokenHash: string;
  username: string;
  createdAt: number;
  expiresAt: number;
  ip: string;
  userAgent: string;
}

interface AuditRecord {
  id: string;
  timestamp: string;
  action:
    | 'login_success'
    | 'login_failed'
    | 'login_locked'
    | 'logout'
    | 'credentials_changed'
    | 'totp_enabled'
    | 'totp_disabled';
  ip: string;
  userAgent: string;
  detail: string;
}

interface UploadSessionRecord {
  uploadId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  folderId: string;
  chunkSize: number;
  totalChunks: number;
  receivedChunks: number[];
  receivedBytes: number;
  tempFileName: string;
  createdAt: string;
}

interface LockoutState {
  failedCount: number;
  lockedUntil: number;
}

interface AuthedRequest extends Request {
  session?: SessionRecord;
  sessionToken?: string;
}

// Ensure required directories exist
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(STORAGE_ROOT, { recursive: true });
fs.mkdirSync(UPLOADS_ROOT, { recursive: true });

function writeJsonAtomic(filePath: string, data: unknown): boolean {
  try {
    const tempPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tempPath, filePath);
    return true;
  } catch (err) {
    console.error(`[MY PRIVATE CLOUD] Failed to write ${filePath}:`, err);
    return false;
  }
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function hashPassword(password: string, saltHex: string): string {
  return crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64).toString('hex');
}

function verifyPassword(password: string, saltHex: string, storedHashHex: string): boolean {
  const derived = Buffer.from(hashPassword(password, saltHex), 'hex');
  const stored = Buffer.from(storedHashHex, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getPasswordVersion(): string {
  return crypto.createHash('sha256').update(`${authRecord.username}:${authRecord.passwordHash}`).digest('hex').slice(0, 16);
}

function getSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  if (authRecord.sessionSecret && authRecord.sessionSecret.length >= 32) {
    return authRecord.sessionSecret;
  }
  // Persist a strong random secret in auth.json so restarts & instances share verification
  const generated = crypto.randomBytes(32).toString('hex');
  authRecord.sessionSecret = generated;
  saveAuth();
  return generated;
}

interface SignedSessionPayload {
  sid: string;
  u: string;
  p: string;
  iat: number;
  exp: number;
}

function createSignedSessionToken(username: string, expiresAt: number): { token: string; tokenHash: string; sid: string } {
  const sid = crypto.randomBytes(16).toString('hex');
  const payload: SignedSessionPayload = {
    sid,
    u: username,
    p: getPasswordVersion(),
    iat: Date.now(),
    exp: expiresAt,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(`sess:${encoded}`).digest('base64url');
  const token = `v1.${encoded}.${sig}`;
  return { token, tokenHash: hashSessionToken(token), sid };
}

function verifySignedSessionToken(token: string): { payload: SignedSessionPayload; tokenHash: string } | null {
  if (!token.startsWith('v1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(`sess:${encoded}`).digest('base64url');
  if (!safeStringEqual(providedSig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedSessionPayload;
    if (!payload || typeof payload.exp !== 'number' || payload.exp <= Date.now()) return null;
    if (typeof payload.u !== 'string' || !safeStringEqual(payload.u, authRecord.username)) return null;
    if (typeof payload.p !== 'string' || !safeStringEqual(payload.p, getPasswordVersion())) return null;
    const tokenHash = hashSessionToken(token);
    if (isSessionRevoked(tokenHash)) return null;
    return { payload, tokenHash };
  } catch {
    return null;
  }
}

function createMediaTicket(sessionTokenHash: string): string {
  const exp = Date.now() + SESSION_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({ h: sessionTokenHash.slice(0, 24), p: getPasswordVersion(), exp }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`media:${payload}`)
    .digest('base64url');
  return `m1.${payload}.${sig}`;
}

function verifyMediaTicket(ticket: string, activeSessions: SessionRecord[]): SessionRecord | null {
  if (ticket.startsWith('m1.')) {
    const parts = ticket.split('.');
    if (parts.length !== 3) return null;
    const [, payloadB64, providedSig] = parts;
    if (!payloadB64 || !providedSig) return null;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(`media:${payloadB64}`)
      .digest('base64url');
    if (!safeStringEqual(providedSig, expectedSig)) return null;
    try {
      const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        h: string;
        p: string;
        exp: number;
      };
      if (!data || typeof data.exp !== 'number' || data.exp <= Date.now()) return null;
      if (typeof data.p !== 'string' || !safeStringEqual(data.p, getPasswordVersion())) return null;
      if (revokedSessions.some((r) => r.tokenHash.startsWith(data.h))) return null;
      return {
        tokenHash: data.h,
        username: authRecord.username,
        createdAt: Date.now(),
        expiresAt: data.exp,
        ip: 'ticket',
        userAgent: 'media',
      };
    } catch {
      return null;
    }
  }

  // Legacy ticket format fallback
  const parts = ticket.split('.');
  if (parts.length !== 2) return null;
  const [prefix, providedSig] = parts;
  if (!prefix || !providedSig) return null;
  const now = Date.now();
  for (const s of activeSessions) {
    if (s.expiresAt <= now) continue;
    if (!s.tokenHash.startsWith(prefix)) continue;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(`media:${s.tokenHash}`)
      .digest('hex');
    if (safeStringEqual(providedSig, expectedSig)) {
      return s;
    }
  }
  return null;
}

function resolveInside(baseDir: string, targetName: string): string | null {
  const resolved = path.resolve(baseDir, targetName);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function isHttpsRequest(req: Request): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return req.secure;
}

function isCrossSiteRequest(req: Request): boolean {
  const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  return dest === 'iframe' || site === 'cross-site';
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const secure = isHttpsRequest(req);
  const crossSite = isCrossSiteRequest(req);
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAge}`,
  ];
  if (secure && crossSite) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else if (secure) {
    parts.push('Secure', 'SameSite=Lax');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const crossSite = isCrossSiteRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (secure && crossSite) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else if (secure) {
    parts.push('Secure', 'SameSite=Lax');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      map[key] = decodeURIComponent(val);
    } catch {
      map[key] = val;
    }
  }
  return map;
}

function sanitizeFileName(name: string): string {
  const base = path.basename(name).replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_').trim();
  return base.slice(0, 180) || 'untitled';
}

function inferKind(mimeType: string, fileName: string): 'image' | 'video' | 'other' {
  const lowerMime = mimeType.toLowerCase();
  const ext = path.extname(fileName).toLowerCase();
  if (
    lowerMime.startsWith('image/') &&
    !lowerMime.includes('svg')
  ) {
    return 'image';
  }
  if (['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.heic', '.heif', '.bmp'].includes(ext)) {
    return 'image';
  }
  if (lowerMime.startsWith('video/')) {
    return 'video';
  }
  if (
    [
      '.mp4', '.webm', '.mov', '.m4v', '.ogg', '.ogv', '.mkv', '.avi',
      '.wmv', '.flv', '.ts', '.mts', '.m2ts', '.mpg', '.mpeg', '.3gp',
      '.asf', '.vob', '.rmvb', '.divx',
    ].includes(ext)
  ) {
    return 'video';
  }
  return 'other';
}

function getSafeServeMime(record: FileRecord): { mime: string; forceDownload: boolean } {
  const ext = path.extname(record.originalName).toLowerCase();
  const lower = record.mimeType.toLowerCase();

  // Strictly block inline SVG/HTML/XML execution
  if (
    lower.includes('svg') ||
    lower.includes('html') ||
    lower.includes('xml') ||
    lower.includes('javascript') ||
    ['.svg', '.html', '.htm', '.xhtml', '.xml', '.js', '.mjs'].includes(ext)
  ) {
    return { mime: 'application/octet-stream', forceDownload: true };
  }

  const imageMap: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.bmp': 'image/bmp',
    '.heic': 'image/heic',
    '.heif': 'image/heif',
  };
  if (imageMap[ext]) return { mime: imageMap[ext], forceDownload: false };
  if (lower.startsWith('image/')) return { mime: lower, forceDownload: false };

  const videoMap: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.ogg': 'video/ogg',
    '.mkv': 'video/x-matroska',
  };
  if (videoMap[ext]) return { mime: videoMap[ext], forceDownload: false };
  if (lower.startsWith('video/')) return { mime: lower, forceDownload: false };

  return { mime: 'application/octet-stream', forceDownload: true };
}

// Initialize Auth Record (single admin account, password always hashed with scrypt + random salt)
function loadOrInitAuth(): AuthRecord {
  const existing = readJsonSafe<AuthRecord | null>(AUTH_FILE, null);
  if (existing && existing.username && existing.passwordHash && existing.salt) {
    if (!existing.sessionSecret || existing.sessionSecret.length < 32) {
      existing.sessionSecret = crypto.randomBytes(32).toString('hex');
      writeJsonAtomic(AUTH_FILE, existing);
    }
    return existing;
  }
  const now = new Date().toISOString();
  const salt = crypto.randomBytes(16).toString('hex');
  const record: AuthRecord = {
    username: DEFAULT_USERNAME,
    passwordHash: hashPassword(DEFAULT_PASSWORD, salt),
    salt,
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    totpEnabled: false,
    totpSecret: null,
    totpPendingSecret: null,
    passwordChangedFromDefault: Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD !== 'gyu357'),
    createdAt: now,
    updatedAt: now,
  };
  writeJsonAtomic(AUTH_FILE, record);
  return record;
}

// Initialize Folders & Sample Real Media copied into protected STORAGE_ROOT
function loadOrInitDb(): DatabaseRecord {
  const existing = readJsonSafe<DatabaseRecord | null>(DB_FILE, null);
  if (existing && Array.isArray(existing.folders) && Array.isArray(existing.files)) {
    return existing;
  }
  const now = new Date().toISOString();
  const folders: FolderRecord[] = [
    { id: 'f-photos', name: '01. 사진', description: '사진 파일', parentId: null, createdAt: now, updatedAt: now },
    { id: 'f-videos', name: '02. 동영상', description: '동영상 파일', parentId: null, createdAt: now, updatedAt: now },
    { id: 'f-daily', name: '03. 일상', description: '일상 기록', parentId: null, createdAt: now, updatedAt: now },
    { id: 'f-travel', name: '04. 여행', description: '여행 사진 및 영상', parentId: null, createdAt: now, updatedAt: now },
    { id: 'f-family', name: '05. 가족', description: '개인 기록', parentId: null, createdAt: now, updatedAt: now },
    { id: 'f-private', name: '06. 개인 보관', description: '기타 파일', parentId: null, createdAt: now, updatedAt: now },
  ];

  const seedDefs = [
    {
      seedFile: 'nightstreet.jpg',
      folderId: 'f-photos',
      name: '비 오는 저녁 골목.jpg',
      originalName: 'rainy_evening_alley.jpg',
      offsetHours: 2,
    },
    {
      seedFile: 'cafe.jpg',
      folderId: 'f-daily',
      name: '창가 모닝 커피.jpg',
      originalName: 'morning_coffee_window.jpg',
      offsetHours: 26,
    },
    {
      seedFile: 'coastal.jpg',
      folderId: 'f-travel',
      name: '해안 절벽 노을.jpg',
      originalName: 'busan_coastal_sunset.jpg',
      offsetHours: 72,
    },
    {
      seedFile: 'mountain.jpg',
      folderId: 'f-travel',
      name: '새벽 산능선 안개.jpg',
      originalName: 'misty_mountain_dawn.jpg',
      offsetHours: 96,
    },
  ];

  const files: FileRecord[] = [];
  for (const seed of seedDefs) {
    const srcPath = resolveInside(SEED_ROOT, seed.seedFile);
    if (!srcPath || !fs.existsSync(srcPath)) continue;
    const diskName = `${crypto.randomUUID()}.jpg`;
    const dstPath = resolveInside(STORAGE_ROOT, diskName);
    if (!dstPath) continue;
    fs.copyFileSync(srcPath, dstPath);
    const stat = fs.statSync(dstPath);
    const createdAt = new Date(Date.now() - seed.offsetHours * 3600 * 1000).toISOString();
    files.push({
      id: `m-${crypto.randomUUID()}`,
      folderId: seed.folderId,
      name: seed.name,
      originalName: seed.originalName,
      diskName,
      mimeType: 'image/jpeg',
      kind: 'image',
      size: stat.size,
      createdAt,
      updatedAt: createdAt,
      isSample: true,
    });
  }

  const db: DatabaseRecord = {
    folders,
    files,
    storageConfig: {
      label: '개인 저장소 HDD (확장형)',
      capacityBytes: DEFAULT_CAPACITY_BYTES,
    },
  };
  writeJsonAtomic(DB_FILE, db);
  return db;
}

let authRecord = loadOrInitAuth();
let db = loadOrInitDb();
let sessions: SessionRecord[] = readJsonSafe<SessionRecord[]>(SESSIONS_FILE, []).filter(
  (s) => s.expiresAt > Date.now()
);
let revokedSessions: Array<{ tokenHash: string; expiresAt: number }> = readJsonSafe<
  Array<{ tokenHash: string; expiresAt: number }>
>(REVOKED_FILE, []).filter((r) => r.expiresAt > Date.now());
let auditLog: AuditRecord[] = readJsonSafe<AuditRecord[]>(AUDIT_FILE, []);
let uploadSessions: UploadSessionRecord[] = readJsonSafe<UploadSessionRecord[]>(UPLOADS_META_FILE, []);

const lockoutsByIp = new Map<string, LockoutState>();
let globalLockout: LockoutState = { failedCount: 0, lockedUntil: 0 };

const r2MetaChains = new Map<string, Promise<void>>();
let lastR2SyncAt = 0;

function pushMetaToR2(name: 'db.json' | 'auth.json' | 'revoked.json' | 'audit.json', data: unknown): void {
  if (!isR2Configured()) return;
  const snapshot = JSON.parse(JSON.stringify(data));
  const prev = r2MetaChains.get(name) || Promise.resolve();
  const next = prev
    .then(() => r2PutJson(metaObjectKey(name), snapshot))
    .catch((err) => {
      console.error(`[R2] Failed to sync _meta/${name}:`, (err as Error).message);
    });
  r2MetaChains.set(name, next);
}

async function initR2State(): Promise<void> {
  if (!isR2Configured()) return;
  try {
    const remoteAuth = await r2GetJson<AuthRecord>(metaObjectKey('auth.json'));
    if (remoteAuth && remoteAuth.username && remoteAuth.passwordHash && remoteAuth.salt) {
      authRecord = remoteAuth;
      writeJsonAtomic(AUTH_FILE, authRecord);
    } else {
      await r2PutJson(metaObjectKey('auth.json'), authRecord);
    }

    const remoteDb = await r2GetJson<DatabaseRecord>(metaObjectKey('db.json'));
    if (remoteDb && Array.isArray(remoteDb.folders) && Array.isArray(remoteDb.files)) {
      db = remoteDb;
      writeJsonAtomic(DB_FILE, db);
    } else {
      // Seed clean initial folders into new R2 bucket (no broken local-only sample pointers)
      const now = new Date().toISOString();
      db = {
        folders: [
          { id: 'f-photos', name: '01. 사진', description: '사진 파일', parentId: null, createdAt: now, updatedAt: now },
          { id: 'f-videos', name: '02. 동영상', description: '동영상 파일', parentId: null, createdAt: now, updatedAt: now },
          { id: 'f-daily', name: '03. 일상', description: '일상 기록', parentId: null, createdAt: now, updatedAt: now },
          { id: 'f-travel', name: '04. 여행', description: '여행 사진 및 영상', parentId: null, createdAt: now, updatedAt: now },
          { id: 'f-family', name: '05. 가족', description: '개인 기록', parentId: null, createdAt: now, updatedAt: now },
          { id: 'f-private', name: '06. 개인 보관', description: '기타 파일', parentId: null, createdAt: now, updatedAt: now },
        ],
        files: [],
        storageConfig: {
          label: 'Cloudflare R2 영구 저장소',
          capacityBytes: DEFAULT_CAPACITY_BYTES,
        },
      };
      writeJsonAtomic(DB_FILE, db);
      await r2PutJson(metaObjectKey('db.json'), db);
    }

    const remoteRevoked = await r2GetJson<Array<{ tokenHash: string; expiresAt: number }>>(metaObjectKey('revoked.json'));
    if (Array.isArray(remoteRevoked)) {
      revokedSessions = remoteRevoked.filter((r) => r.expiresAt > Date.now());
      writeJsonAtomic(REVOKED_FILE, revokedSessions);
    }

    const remoteAudit = await r2GetJson<AuditRecord[]>(metaObjectKey('audit.json'));
    if (Array.isArray(remoteAudit)) {
      auditLog = remoteAudit.slice(0, 120);
      writeJsonAtomic(AUDIT_FILE, auditLog);
    }
    lastR2SyncAt = Date.now();
    console.log('[R2] Cloudflare R2 영구 저장소 연결 및 메타데이터 동기화 완료');
  } catch (err) {
    console.error('[R2] Initial sync failed:', (err as Error).message);
  }
}

async function syncFromR2IfNeeded(force = false): Promise<void> {
  if (!isR2Configured()) return;
  if (!force && Date.now() - lastR2SyncAt < 3000) return;
  lastR2SyncAt = Date.now();
  try {
    const remoteDb = await r2GetJson<DatabaseRecord>(metaObjectKey('db.json'));
    if (remoteDb && Array.isArray(remoteDb.folders) && Array.isArray(remoteDb.files)) {
      db = remoteDb;
      writeJsonAtomic(DB_FILE, db);
    }
  } catch {
    // keep current in-memory db on transient error
  }
}

function getR2SourceCachePath(diskName: string): string | null {
  return resolveInside(CACHE_ROOT, `r2-src-${path.basename(diskName)}`);
}

async function ensureMediaSourceLocal(item: FileRecord): Promise<string | null> {
  const localPath = resolveInside(STORAGE_ROOT, item.diskName);
  if (localPath && fs.existsSync(localPath) && fs.statSync(localPath).size > 0) {
    return localPath;
  }
  if (!isR2Configured()) return null;
  const cachePath = getR2SourceCachePath(item.diskName);
  if (!cachePath) return null;
  return r2EnsureLocalFile(mediaObjectKey(item.diskName), cachePath);
}

function saveDb(): void {
  writeJsonAtomic(DB_FILE, db);
  pushMetaToR2('db.json', db);
}

function saveAuth(): void {
  writeJsonAtomic(AUTH_FILE, authRecord);
  pushMetaToR2('auth.json', authRecord);
}

function saveSessions(): void {
  sessions = sessions.filter((s) => s.expiresAt > Date.now());
  writeJsonAtomic(SESSIONS_FILE, sessions);
}

function saveRevokedSessions(): void {
  revokedSessions = revokedSessions.filter((r) => r.expiresAt > Date.now()).slice(-200);
  writeJsonAtomic(REVOKED_FILE, revokedSessions);
  pushMetaToR2('revoked.json', revokedSessions);
}

function isSessionRevoked(tokenHash: string): boolean {
  const now = Date.now();
  return revokedSessions.some((r) => r.expiresAt > now && safeStringEqual(r.tokenHash, tokenHash));
}

function revokeSessionHash(tokenHash: string): void {
  if (!isSessionRevoked(tokenHash)) {
    revokedSessions.push({ tokenHash, expiresAt: Date.now() + SESSION_TTL_MS });
    saveRevokedSessions();
  }
}

function saveUploadsMeta(): void {
  writeJsonAtomic(UPLOADS_META_FILE, uploadSessions);
}

function appendAudit(action: AuditRecord['action'], req: Request, detail: string): void {
  const entry: AuditRecord = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    action,
    ip: getClientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
    detail,
  };
  auditLog = [entry, ...auditLog].slice(0, 120);
  writeJsonAtomic(AUDIT_FILE, auditLog);
  pushMetaToR2('audit.json', auditLog);
}

function getLockoutState(ip: string): { locked: boolean; remainingSeconds: number; failedAttempts: number } {
  const now = Date.now();
  const ipState = lockoutsByIp.get(ip) || { failedCount: 0, lockedUntil: 0 };
  const activeUntil = Math.max(ipState.lockedUntil, globalLockout.lockedUntil);
  if (activeUntil > now) {
    return {
      locked: true,
      remainingSeconds: Math.ceil((activeUntil - now) / 1000),
      failedAttempts: Math.max(ipState.failedCount, globalLockout.failedCount),
    };
  }
  if (ipState.lockedUntil > 0 && ipState.lockedUntil <= now) {
    ipState.failedCount = 0;
    ipState.lockedUntil = 0;
    lockoutsByIp.set(ip, ipState);
  }
  if (globalLockout.lockedUntil > 0 && globalLockout.lockedUntil <= now) {
    globalLockout = { failedCount: 0, lockedUntil: 0 };
  }
  return {
    locked: false,
    remainingSeconds: 0,
    failedAttempts: ipState.failedCount,
  };
}

function registerFailedAttempt(ip: string): { locked: boolean; remainingSeconds: number; failedAttempts: number } {
  const now = Date.now();
  const ipState = lockoutsByIp.get(ip) || { failedCount: 0, lockedUntil: 0 };
  ipState.failedCount += 1;
  globalLockout.failedCount += 1;
  if (ipState.failedCount >= MAX_FAILED_ATTEMPTS) {
    ipState.lockedUntil = now + LOCKOUT_MS;
  }
  if (globalLockout.failedCount >= MAX_FAILED_ATTEMPTS * 3) {
    globalLockout.lockedUntil = now + LOCKOUT_MS;
  }
  lockoutsByIp.set(ip, ipState);
  return getLockoutState(ip);
}

function resetFailedAttempts(ip: string): void {
  lockoutsByIp.delete(ip);
  globalLockout = { failedCount: 0, lockedUntil: 0 };
}

function extractAuthToken(req: Request): { token: string | null; viaCookie: boolean } {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, viaCookie: false };
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], viaCookie: true };
  }
  return { token: null, viaCookie: false };
}

function validateCsrfIfCookie(req: Request): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return true;
  if (req.headers['x-requested-with'] === 'my-private-cloud') return true;
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '') as string;
  if (!origin || !host) return false;
  try {
    const originHost = new URL(origin).host;
    return originHost === host.split(',')[0].trim();
  } catch {
    return false;
  }
}

function findActiveSession(token: string): SessionRecord | null {
  const signed = verifySignedSessionToken(token);
  if (signed) {
    return {
      tokenHash: signed.tokenHash,
      username: signed.payload.u,
      createdAt: signed.payload.iat,
      expiresAt: signed.payload.exp,
      ip: 'signed',
      userAgent: 'session',
    };
  }
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const match = sessions.find((s) => safeStringEqual(s.tokenHash, tokenHash) && s.expiresAt > now);
  return match || null;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const { token, viaCookie } = extractAuthToken(req);
  if (!token) {
    res.status(401).json({ error: '로그인이 필요합니다.' });
    return;
  }
  const session = findActiveSession(token);
  if (!session) {
    res.status(401).json({ error: '세션이 만료되었습니다. 다시 로그인해 주세요.' });
    return;
  }
  if (viaCookie && !validateCsrfIfCookie(req)) {
    res.status(403).json({ error: '허용되지 않은 요청 출처입니다.' });
    return;
  }
  req.session = session;
  req.sessionToken = token;
  next();
}

function requireMediaAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const { token } = extractAuthToken(req);
  if (token) {
    const session = findActiveSession(token);
    if (session) {
      req.session = session;
      req.sessionToken = token;
      next();
      return;
    }
  }
  const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
  if (ticket) {
    const session = verifyMediaTicket(ticket, sessions);
    if (session) {
      req.session = session;
      next();
      return;
    }
  }
  res.status(401).json({ error: '외부인의 파일 열람이 차단되었습니다.' });
}

function collectDescendantFolderIds(rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of db.folders) {
      if (folder.parentId && result.has(folder.parentId) && !result.has(folder.id)) {
        result.add(folder.id);
        changed = true;
      }
    }
  }
  return result;
}

function buildFolderSummaries() {
  return db.folders.map((folder) => {
    const descendants = collectDescendantFolderIds(folder.id);
    let itemCount = 0;
    let totalSize = 0;
    for (const file of db.files) {
      if (descendants.has(file.folderId)) {
        itemCount += 1;
        totalSize += file.size;
      }
    }
    const subfolderCount = db.folders.filter((f) => f.parentId === folder.id).length;
    return {
      ...folder,
      itemCount,
      subfolderCount,
      totalSize,
    };
  });
}

function unlinkSafe(fileName: string, baseDir: string): void {
  const target = resolveInside(baseDir, fileName);
  if (target && fs.existsSync(target)) {
    try {
      fs.unlinkSync(target);
    } catch {
      // ignore cleanup error
    }
  }
}

// Media transcode cache & worker queues
fs.mkdirSync(CACHE_ROOT, { recursive: true });
const transcodeJobs = new Map<string, TranscodeJobState>();
const transcodeQueue: string[] = [];
let transcodeWorkerBusy = false;
const hlsActiveJobs = new Map<string, { proc: ReturnType<typeof spawnHlsTranscoder>; finished: boolean; lastAccess: number }>();

function getCompatMp4Name(fileId: string): string {
  return `compat-v2-${fileId}.mp4`;
}
function getPosterName(fileId: string): string {
  return `poster-${fileId}.jpg`;
}
function getHlsDirName(fileId: string): string {
  return `hls-v2-${fileId}`;
}

function cleanupMediaCache(fileId: string): void {
  unlinkSafe(getCompatMp4Name(fileId), CACHE_ROOT);
  unlinkSafe(`compat-${fileId}.mp4`, CACHE_ROOT);
  unlinkSafe(getPosterName(fileId), CACHE_ROOT);
  const active = hlsActiveJobs.get(fileId);
  if (active) {
    try { active.proc.kill('SIGKILL'); } catch {}
    hlsActiveJobs.delete(fileId);
  }
  for (const name of [getHlsDirName(fileId), `hls-${fileId}`]) {
    const hlsDir = resolveInside(CACHE_ROOT, name);
    if (hlsDir && fs.existsSync(hlsDir)) {
      try { fs.rmSync(hlsDir, { recursive: true, force: true }); } catch {}
    }
  }
  transcodeJobs.delete(fileId);
}

async function ensureVideoProbed(item: FileRecord): Promise<MediaProbeInfo> {
  const filePath = await ensureMediaSourceLocal(item);
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      container: 'unknown',
      videoCodec: item.videoCodec ?? null,
      audioCodec: item.audioCodec ?? null,
      pixelFormat: item.pixelFormat ?? null,
      width: item.width ?? null,
      height: item.height ?? null,
      fps: item.fps ?? null,
      audioBitrate: item.audioBitrate ?? null,
      duration: item.duration ?? null,
      browserCompatible: Boolean(item.browserCompatible),
      needsVideoTranscode: true,
      needsAudioTranscode: true,
    };
  }
  const probe = await probeVideoFile(filePath);
  item.videoCodec = probe.videoCodec;
  item.audioCodec = probe.audioCodec;
  item.pixelFormat = probe.pixelFormat;
  item.container = probe.container;
  item.width = probe.width ?? item.width;
  item.height = probe.height ?? item.height;
  item.fps = probe.fps ?? item.fps;
  item.audioBitrate = probe.audioBitrate ?? item.audioBitrate;
  item.duration = probe.duration ?? item.duration;
  item.browserCompatible = probe.browserCompatible;
  saveDb();
  return probe;
}

function enqueueBackgroundTranscode(fileId: string): void {
  const compatPath = resolveInside(CACHE_ROOT, getCompatMp4Name(fileId));
  if (compatPath && fs.existsSync(compatPath) && fs.statSync(compatPath).size > 0) {
    transcodeJobs.set(fileId, { status: 'ready', progress: 100 });
    return;
  }
  const cur = transcodeJobs.get(fileId);
  if (cur && (cur.status === 'queued' || cur.status === 'converting' || cur.status === 'ready')) {
    return;
  }
  transcodeJobs.set(fileId, { status: 'queued', progress: 0 });
  if (!transcodeQueue.includes(fileId)) {
    transcodeQueue.push(fileId);
  }
  void processTranscodeQueue();
}

async function processTranscodeQueue(): Promise<void> {
  if (transcodeWorkerBusy) return;
  const nextId = transcodeQueue.shift();
  if (!nextId) return;
  const item = db.files.find((f) => f.id === nextId);
  if (!item || item.kind !== 'video') {
    transcodeJobs.delete(nextId);
    void processTranscodeQueue();
    return;
  }
  const inputPath = await ensureMediaSourceLocal(item);
  const outputPath = resolveInside(CACHE_ROOT, getCompatMp4Name(nextId));
  if (!inputPath || !outputPath || !fs.existsSync(inputPath)) {
    transcodeJobs.set(nextId, { status: 'error', progress: 0, error: '원본 파일을 찾을 수 없습니다.' });
    void processTranscodeQueue();
    return;
  }
  transcodeWorkerBusy = true;
  transcodeJobs.set(nextId, { status: 'converting', progress: 1 });
  try {
    const probe = await ensureVideoProbed(item);
    if (probe.browserCompatible) {
      transcodeJobs.set(nextId, { status: 'ready', progress: 100 });
    } else {
      const { done } = transcodeToFaststartMp4(inputPath, outputPath, probe, (pct) => {
        transcodeJobs.set(nextId, { status: 'converting', progress: pct });
      });
      const ok = await done;
      if (ok) {
        transcodeJobs.set(nextId, { status: 'ready', progress: 100 });
      } else {
        transcodeJobs.set(nextId, { status: 'error', progress: 0, error: '호환 MP4 변환에 실패했습니다.' });
      }
    }
  } catch {
    transcodeJobs.set(nextId, { status: 'error', progress: 0, error: '변환 처리 중 오류가 발생했습니다.' });
  } finally {
    transcodeWorkerBusy = false;
    void processTranscodeQueue();
  }
}

function streamFileWithRange(req: Request, res: Response, filePath: string, mime: string, encodedName: string, forceDownload = false): void {
  const stat = fs.statSync(filePath);
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader(
    'Content-Disposition',
    forceDownload
      ? `attachment; filename*=UTF-8''${encodedName}`
      : `inline; filename*=UTF-8''${encodedName}`
  );

  const range = req.headers.range;
  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range);
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
      res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
      return;
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', String(end - start + 1));
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.setHeader('Content-Length', String(stat.size));
  fs.createReadStream(filePath).pipe(res);
}

async function streamR2ObjectWithRange(
  req: Request,
  res: Response,
  item: FileRecord,
  mime: string,
  encodedName: string,
  forceDownload = false
): Promise<boolean> {
  const obj = await r2GetObjectStream(mediaObjectKey(item.diskName), req.headers.range);
  if (!obj) return false;
  res.status(obj.statusCode);
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader(
    'Content-Disposition',
    forceDownload
      ? `attachment; filename*=UTF-8''${encodedName}`
      : `inline; filename*=UTF-8''${encodedName}`
  );
  if (obj.contentRange) res.setHeader('Content-Range', obj.contentRange);
  if (obj.contentLength !== undefined) res.setHeader('Content-Length', String(obj.contentLength));
  obj.stream.pipe(res);
  req.on('close', () => {
    try { obj.stream.destroy(); } catch {}
  });
  return true;
}

async function startServer() {
  await initR2State();
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  // Strict privacy & security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Raw binary parser strictly for chunked uploads
  app.put(
    '/api/uploads/:uploadId/chunk',
    express.raw({ type: 'application/octet-stream', limit: '25mb' })
  );

  // JSON parser for regular API routes
  app.use(express.json({ limit: '2mb' }));

  // Explicitly block any signup/registration endpoints
  app.all(['/api/register', '/api/signup', '/api/auth/register', '/api/auth/signup'], (_req, res) => {
    res.status(403).json({ error: '회원가입 기능은 완전히 비활성화되어 있습니다. 관리자 1명만 접속할 수 있습니다.' });
  });

  // Auth status (safe public endpoint)
  app.get('/api/auth/status', (req, res) => {
    const ip = getClientIp(req);
    const lock = getLockoutState(ip);
    const { token } = extractAuthToken(req);
    const session = token ? findActiveSession(token) : null;

    if (!session) {
      res.json({
        authenticated: false,
        username: null,
        totpEnabled: false,
        passwordChangedFromDefault: true,
        lockoutRemainingSeconds: lock.remainingSeconds,
        failedAttempts: lock.failedAttempts,
      });
      return;
    }

    res.json({
      authenticated: true,
      username: authRecord.username,
      totpEnabled: authRecord.totpEnabled,
      passwordChangedFromDefault: authRecord.passwordChangedFromDefault,
      lockoutRemainingSeconds: 0,
      failedAttempts: 0,
      mediaTicket: createMediaTicket(session.tokenHash),
    });
  });

  // Single-admin login with scrypt verification, optional TOTP 2FA, and brute-force lockout
  app.post('/api/auth/login', (req, res) => {
    const ip = getClientIp(req);
    const lock = getLockoutState(ip);
    if (lock.locked) {
      appendAudit('login_locked', req, `잠금 상태에서 로그인 시도 (${lock.remainingSeconds}초 남음)`);
      res.status(429).json({
        error: `로그인 실패 횟수 초과로 접근이 일시 차단되었습니다. ${Math.ceil(lock.remainingSeconds / 60)}분 후 다시 시도해 주세요.`,
        lockoutRemainingSeconds: lock.remainingSeconds,
        failedAttempts: lock.failedAttempts,
      });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const totpCode = typeof req.body?.totpCode === 'string' ? req.body.totpCode.trim() : '';

    if (!username || !password) {
      res.status(400).json({ error: '아이디와 비밀번호를 모두 입력해 주세요.' });
      return;
    }

    const usernameOk = safeStringEqual(username, authRecord.username);
    const passwordOk = verifyPassword(password, authRecord.salt, authRecord.passwordHash);

    if (!usernameOk || !passwordOk) {
      const nextLock = registerFailedAttempt(ip);
      appendAudit('login_failed', req, `잘못된 계정 정보 (누적 ${nextLock.failedAttempts}/${MAX_FAILED_ATTEMPTS})`);
      if (nextLock.locked) {
        res.status(429).json({
          error: `로그인 ${MAX_FAILED_ATTEMPTS}회 실패로 15분간 접근이 차단됩니다.`,
          lockoutRemainingSeconds: nextLock.remainingSeconds,
          failedAttempts: nextLock.failedAttempts,
        });
        return;
      }
      const left = Math.max(0, MAX_FAILED_ATTEMPTS - nextLock.failedAttempts);
      res.status(401).json({
        error: `아이디 또는 비밀번호가 일치하지 않습니다. (남은 시도 ${left}회)`,
        failedAttempts: nextLock.failedAttempts,
        lockoutRemainingSeconds: 0,
      });
      return;
    }

    if (authRecord.totpEnabled && authRecord.totpSecret) {
      if (!totpCode) {
        res.status(401).json({
          requiresTotp: true,
          error: '2단계 인증 코드(6자리)를 입력해 주세요.',
        });
        return;
      }
      if (!verifyTotpCode(authRecord.totpSecret, totpCode)) {
        const nextLock = registerFailedAttempt(ip);
        appendAudit('login_failed', req, `2단계 인증 코드 불일치 (누적 ${nextLock.failedAttempts}/${MAX_FAILED_ATTEMPTS})`);
        res.status(401).json({
          requiresTotp: true,
          error: '2단계 인증 코드가 올바르지 않습니다.',
          failedAttempts: nextLock.failedAttempts,
          lockoutRemainingSeconds: nextLock.remainingSeconds,
        });
        return;
      }
    }

    resetFailedAttempts(ip);
    const now = Date.now();
    const expiresAt = now + SESSION_TTL_MS;
    const { token, tokenHash } = createSignedSessionToken(authRecord.username, expiresAt);
    const session: SessionRecord = {
      tokenHash,
      username: authRecord.username,
      createdAt: now,
      expiresAt,
      ip,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
    };
    sessions.push(session);
    saveSessions();
    setSessionCookie(req, res, token);
    appendAudit('login_success', req, '관리자 로그인 성공');

    res.json({
      authenticated: true,
      token,
      mediaTicket: createMediaTicket(tokenHash),
      username: authRecord.username,
      totpEnabled: authRecord.totpEnabled,
      passwordChangedFromDefault: authRecord.passwordChangedFromDefault,
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const { token } = extractAuthToken(req);
    if (token) {
      const tokenHash = hashSessionToken(token);
      revokeSessionHash(tokenHash);
      sessions = sessions.filter((s) => !safeStringEqual(s.tokenHash, tokenHash));
      saveSessions();
    }
    clearSessionCookie(req, res);
    appendAudit('logout', req, '관리자 로그아웃');
    res.json({ ok: true });
  });

  app.post('/api/auth/change-credentials', requireAuth, (req: AuthedRequest, res) => {
    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newUsername = typeof req.body?.newUsername === 'string' ? req.body.newUsername.trim() : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

    if (!verifyPassword(currentPassword, authRecord.salt, authRecord.passwordHash)) {
      res.status(401).json({ error: '현재 비밀번호가 일치하지 않습니다.' });
      return;
    }

    if (newUsername && (newUsername.length < 3 || newUsername.length > 32 || !/^[a-zA-Z0-9._-]+$/.test(newUsername))) {
      res.status(400).json({ error: '아이디는 영문, 숫자, ._-, 3~32자로 입력해 주세요.' });
      return;
    }

    if (newPassword && newPassword.length < 6) {
      res.status(400).json({ error: '새 비밀번호는 최소 6자 이상이어야 합니다.' });
      return;
    }

    if (!newUsername && !newPassword) {
      res.status(400).json({ error: '변경할 아이디 또는 비밀번호를 입력해 주세요.' });
      return;
    }

    if (newUsername) authRecord.username = newUsername;
    if (newPassword) {
      const salt = crypto.randomBytes(16).toString('hex');
      authRecord.salt = salt;
      authRecord.passwordHash = hashPassword(newPassword, salt);
      authRecord.passwordChangedFromDefault = true;
    }
    authRecord.updatedAt = new Date().toISOString();
    saveAuth();

    // Rotate out other active sessions and issue fresh signed token for current admin
    const now = Date.now();
    const expiresAt = now + SESSION_TTL_MS;
    const { token: freshToken, tokenHash: freshHash } = createSignedSessionToken(authRecord.username, expiresAt);
    sessions = [
      {
        tokenHash: freshHash,
        username: authRecord.username,
        createdAt: now,
        expiresAt,
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
      },
    ];
    saveSessions();
    setSessionCookie(req, res, freshToken);

    appendAudit('credentials_changed', req, '관리자 계정 정보 변경');
    res.json({
      ok: true,
      token: freshToken,
      mediaTicket: createMediaTicket(freshHash),
      username: authRecord.username,
      passwordChangedFromDefault: authRecord.passwordChangedFromDefault,
    });
  });

  app.post('/api/auth/totp/setup', requireAuth, (_req, res) => {
    const secret = generateTotpSecret(20);
    authRecord.totpPendingSecret = secret;
    saveAuth();
    res.json({
      secret,
      otpauthUri: buildOtpAuthUri(authRecord.username, secret),
    });
  });

  app.post('/api/auth/totp/enable', requireAuth, (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!authRecord.totpPendingSecret) {
      res.status(400).json({ error: '먼저 2단계 인증 키를 생성해 주세요.' });
      return;
    }
    if (!verifyTotpCode(authRecord.totpPendingSecret, code)) {
      res.status(400).json({ error: '인증 코드 6자리가 일치하지 않습니다.' });
      return;
    }
    authRecord.totpSecret = authRecord.totpPendingSecret;
    authRecord.totpPendingSecret = null;
    authRecord.totpEnabled = true;
    authRecord.updatedAt = new Date().toISOString();
    saveAuth();
    appendAudit('totp_enabled', req, '2단계 인증(TOTP) 활성화');
    res.json({ ok: true, totpEnabled: true });
  });

  app.post('/api/auth/totp/disable', requireAuth, (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!verifyPassword(password, authRecord.salt, authRecord.passwordHash)) {
      res.status(401).json({ error: '현재 비밀번호가 일치하지 않습니다.' });
      return;
    }
    if (authRecord.totpSecret && !verifyTotpCode(authRecord.totpSecret, code)) {
      res.status(400).json({ error: '현재 2단계 인증 코드가 일치하지 않습니다.' });
      return;
    }
    authRecord.totpEnabled = false;
    authRecord.totpSecret = null;
    authRecord.totpPendingSecret = null;
    authRecord.updatedAt = new Date().toISOString();
    saveAuth();
    appendAudit('totp_disabled', req, '2단계 인증(TOTP) 비활성화');
    res.json({ ok: true, totpEnabled: false });
  });

  app.get('/api/auth/audit', requireAuth, (_req, res) => {
    res.json({ logs: auditLog });
  });

  // Protected media streaming with HTTP 206 Range support (local disk or Cloudflare R2)
  app.get('/api/media/:id/raw', requireMediaAuth, async (req, res) => {
    await syncFromR2IfNeeded();
    const item = db.files.find((f) => f.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
      return;
    }
    const { mime, forceDownload } = getSafeServeMime(item);
    const encodedName = encodeURIComponent(sanitizeFileName(item.name));
    const filePath = resolveInside(STORAGE_ROOT, item.diskName);
    if (filePath && fs.existsSync(filePath)) {
      streamFileWithRange(req, res, filePath, mime, encodedName, forceDownload);
      return;
    }
    if (isR2Configured()) {
      const ok = await streamR2ObjectWithRange(req, res, item, mime, encodedName, forceDownload);
      if (ok) return;
    }
    res.status(404).json({ error: '저장소에서 파일을 찾을 수 없습니다.' });
  });

  // Poster thumbnail for video items (generated & cached via FFmpeg + R2)
  app.get('/api/media/:id/poster', requireMediaAuth, async (req, res) => {
    await syncFromR2IfNeeded();
    const item = db.files.find((f) => f.id === req.params.id && f.kind === 'video');
    if (!item) {
      res.status(404).json({ error: '동영상을 찾을 수 없습니다.' });
      return;
    }
    const posterPath = resolveInside(CACHE_ROOT, getPosterName(item.id));
    if (!posterPath) {
      res.status(404).end();
      return;
    }
    if (!fs.existsSync(posterPath) || fs.statSync(posterPath).size === 0) {
      if (isR2Configured()) {
        const fetched = await r2EnsureLocalFile(posterObjectKey(item.id), posterPath);
        if (fetched) {
          res.setHeader('Content-Type', 'image/jpeg');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Cache-Control', 'private, max-age=3600');
          fs.createReadStream(fetched).pipe(res);
          return;
        }
      }
      const inputPath = await ensureMediaSourceLocal(item);
      if (!inputPath || !fs.existsSync(inputPath)) {
        res.status(404).end();
        return;
      }
      const ok = await generatePosterImage(inputPath, posterPath, item.duration ?? null);
      if (!ok) {
        res.status(404).end();
        return;
      }
      if (isR2Configured()) {
        void r2PutFile(posterObjectKey(item.id), posterPath, 'image/jpeg').catch(() => {});
      }
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    fs.createReadStream(posterPath).pipe(res);
  });

  // Probe codec info & background MP4 compatibility conversion status
  app.get('/api/media/:id/transcode-status', requireMediaAuth, async (req, res) => {
    await syncFromR2IfNeeded();
    const item = db.files.find((f) => f.id === req.params.id && f.kind === 'video');
    if (!item) {
      res.status(404).json({ error: '동영상을 찾을 수 없습니다.' });
      return;
    }
    const probe = item.fps !== undefined ? {
      container: item.container || '',
      videoCodec: item.videoCodec ?? null,
      audioCodec: item.audioCodec ?? null,
      pixelFormat: item.pixelFormat ?? null,
      width: item.width ?? null,
      height: item.height ?? null,
      fps: item.fps ?? null,
      audioBitrate: item.audioBitrate ?? null,
      duration: item.duration ?? null,
      browserCompatible: Boolean(item.browserCompatible),
      needsVideoTranscode: item.videoCodec !== 'h264' || (item.fps !== null && item.fps < 58),
      needsAudioTranscode: Boolean(item.audioCodec && item.audioCodec !== 'aac'),
    } : await ensureVideoProbed(item);

    const compatPath = resolveInside(CACHE_ROOT, getCompatMp4Name(item.id));
    const hasCompatFile = Boolean(compatPath && fs.existsSync(compatPath) && fs.statSync(compatPath).size > 0);

    if (probe.browserCompatible) {
      res.json({
        status: 'native',
        progress: 100,
        readyMp4: true,
        ...probe,
      });
      return;
    }

    if (hasCompatFile) {
      res.json({
        status: 'ready',
        progress: 100,
        readyMp4: true,
        ...probe,
      });
      return;
    }

    if (req.query.start === '1') {
      enqueueBackgroundTranscode(item.id);
    }
    const job = transcodeJobs.get(item.id) || { status: 'idle', progress: 0 };
    res.json({
      status: job.status,
      progress: job.progress,
      error: job.error,
      readyMp4: false,
      ...probe,
    });
  });

  // Universal Range-capable MP4 streaming (serves compatible original or cached H.264/AAC MP4)
  app.get('/api/media/:id/stream', requireMediaAuth, async (req, res) => {
    await syncFromR2IfNeeded();
    const item = db.files.find((f) => f.id === req.params.id && f.kind === 'video');
    if (!item) {
      res.status(404).json({ error: '동영상을 찾을 수 없습니다.' });
      return;
    }

    const compatPath = resolveInside(CACHE_ROOT, getCompatMp4Name(item.id));
    const encodedName = encodeURIComponent(sanitizeFileName(item.name));

    if (compatPath && fs.existsSync(compatPath) && fs.statSync(compatPath).size > 0) {
      streamFileWithRange(req, res, compatPath, 'video/mp4', encodedName, false);
      return;
    }

    const localInput = resolveInside(STORAGE_ROOT, item.diskName);
    const hasLocal = Boolean(localInput && fs.existsSync(localInput));

    if (!hasLocal && isR2Configured() && item.browserCompatible) {
      const { mime } = getSafeServeMime(item);
      const ok = await streamR2ObjectWithRange(req, res, item, mime, encodedName, false);
      if (ok) return;
    }

    const inputPath = await ensureMediaSourceLocal(item);
    if (!inputPath || !fs.existsSync(inputPath)) {
      res.status(404).json({ error: '저장소에서 파일을 찾을 수 없습니다.' });
      return;
    }

    const probe = item.fps !== undefined
      ? {
          container: item.container || '',
          videoCodec: item.videoCodec ?? null,
          audioCodec: item.audioCodec ?? null,
          pixelFormat: item.pixelFormat ?? null,
          width: item.width ?? null,
          height: item.height ?? null,
          fps: item.fps ?? null,
          audioBitrate: item.audioBitrate ?? null,
          duration: item.duration ?? null,
          browserCompatible: Boolean(item.browserCompatible),
          needsVideoTranscode: item.videoCodec !== 'h264' || (item.fps !== null && item.fps < 58),
          needsAudioTranscode: Boolean(item.audioCodec && item.audioCodec !== 'aac'),
        }
      : await ensureVideoProbed(item);

    if (probe.browserCompatible) {
      const { mime } = getSafeServeMime(item);
      streamFileWithRange(req, res, inputPath, mime, encodedName, false);
      return;
    }

    // Not yet cached: start background faststart MP4 build and live-stream fragmented MP4 immediately
    enqueueBackgroundTranscode(item.id);
    const startSec = Number(req.query.start || 0);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodedName}`);

    const proc = spawnLiveFragmentedMp4(inputPath, probe, Number.isFinite(startSec) ? startSec : 0);
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      try { proc.kill('SIGKILL'); } catch {}
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    proc.stdout?.pipe(res);
    proc.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      cleanup();
    });
  });

  // Live fragmented MP4 transcode stream for PC browsers (instant seek via ?start=sec)
  app.get('/api/media/:id/transcode-stream', requireMediaAuth, async (req, res) => {
    await syncFromR2IfNeeded();
    const item = db.files.find((f) => f.id === req.params.id && f.kind === 'video');
    if (!item) {
      res.status(404).json({ error: '동영상을 찾을 수 없습니다.' });
      return;
    }
    const inputPath = await ensureMediaSourceLocal(item);
    if (!inputPath || !fs.existsSync(inputPath)) {
      res.status(404).json({ error: '저장소에서 파일을 찾을 수 없습니다.' });
      return;
    }
    const probe = await ensureVideoProbed(item);
    enqueueBackgroundTranscode(item.id);

    const startSec = Number(req.query.start || 0);
    const encodedName = encodeURIComponent(sanitizeFileName(item.name));
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodedName}`);

    const proc = spawnLiveFragmentedMp4(inputPath, probe, Number.isFinite(startSec) ? startSec : 0);
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      try { proc.kill('SIGKILL'); } catch {}
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    proc.stdout?.pipe(res);
    proc.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      cleanup();
    });
  });

  // Native HLS streaming for iPhone Safari (plays MKV/AVI/HEVC/AC3 inline without downloading!)
  app.get('/api/media/:id/hls/index.m3u8', requireMediaAuth, async (req, res) => {
    await syncFromR2IfNeeded();
    const item = db.files.find((f) => f.id === req.params.id && f.kind === 'video');
    if (!item) {
      res.status(404).json({ error: '동영상을 찾을 수 없습니다.' });
      return;
    }
    const inputPath = await ensureMediaSourceLocal(item);
    const hlsDir = resolveInside(CACHE_ROOT, getHlsDirName(item.id));
    if (!inputPath || !hlsDir || !fs.existsSync(inputPath)) {
      res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
      return;
    }

    const playlistPath = path.join(hlsDir, 'index.m3u8');
    const existing = hlsActiveJobs.get(item.id);
    if (existing) {
      existing.lastAccess = Date.now();
    } else if (!fs.existsSync(playlistPath)) {
      const probe = await ensureVideoProbed(item);
      const proc = spawnHlsTranscoder(inputPath, hlsDir, probe);
      const state = { proc, finished: false, lastAccess: Date.now() };
      hlsActiveJobs.set(item.id, state);
      proc.on('close', () => {
        state.finished = true;
      });
      proc.on('error', () => {
        state.finished = true;
      });
    }

    const ready = await waitForFile(playlistPath, 20000);
    if (!ready) {
      res.status(503).json({ error: 'iPhone 호환 스트림을 준비하는 중입니다. 잠시 후 다시 시도해 주세요.' });
      return;
    }

    let content = fs.readFileSync(playlistPath, 'utf8');
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const suffix = ticket ? `?ticket=${encodeURIComponent(ticket)}` : '';
    // Rewrite segment filenames to authenticated URLs for iOS Safari native HLS player
    content = content
      .split('\n')
      .map((line) => {
        const trimmed = line.trim();
        if (/^seg_\d{5}\.ts$/.test(trimmed)) {
          return `/api/media/${encodeURIComponent(item.id)}/hls/${trimmed}${suffix}`;
        }
        return line;
      })
      .join('\n');

    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(content);
  });

  app.get('/api/media/:id/hls/:segment', requireMediaAuth, (req, res) => {
    const segName = String(req.params.segment || '');
    if (!/^seg_\d{5}\.ts$/.test(segName)) {
      res.status(400).json({ error: '유효하지 않은 스트림 세그먼트입니다.' });
      return;
    }
    const item = db.files.find((f) => f.id === req.params.id && f.kind === 'video');
    if (!item) {
      res.status(404).end();
      return;
    }
    const hlsDir = resolveInside(CACHE_ROOT, getHlsDirName(item.id));
    if (!hlsDir) {
      res.status(400).end();
      return;
    }
    const segPath = resolveInside(hlsDir, segName);
    if (!segPath || !fs.existsSync(segPath)) {
      res.status(404).end();
      return;
    }
    const active = hlsActiveJobs.get(item.id);
    if (active) active.lastAccess = Date.now();
    res.setHeader('Content-Type', 'video/mp2t');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(segPath).pipe(res);
  });

  app.get('/api/media/:id/download', requireMediaAuth, async (req, res) => {
    await syncFromR2IfNeeded();
    const item = db.files.find((f) => f.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
      return;
    }
    const encodedName = encodeURIComponent(sanitizeFileName(item.name));
    const filePath = resolveInside(STORAGE_ROOT, item.diskName);
    if (filePath && fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodedName}`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      fs.createReadStream(filePath).pipe(res);
      return;
    }
    if (isR2Configured()) {
      const ok = await streamR2ObjectWithRange(req, res, item, 'application/octet-stream', encodedName, true);
      if (ok) return;
    }
    res.status(404).json({ error: '저장소에서 파일을 찾을 수 없습니다.' });
  });

  // Folder APIs
  app.get('/api/folders', requireAuth, async (_req, res) => {
    await syncFromR2IfNeeded();
    res.json({ folders: buildFolderSummaries() });
  });

  app.post('/api/folders', requireAuth, (req, res) => {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 120) : '';
    const parentId = typeof req.body?.parentId === 'string' && req.body.parentId.length > 0 ? req.body.parentId : null;

    if (!rawName || rawName.length > 80) {
      res.status(400).json({ error: '폴더 이름은 1~80자로 입력해 주세요.' });
      return;
    }
    if (parentId && !db.folders.some((f) => f.id === parentId)) {
      res.status(400).json({ error: '상위 폴더를 찾을 수 없습니다.' });
      return;
    }
    const now = new Date().toISOString();
    const folder: FolderRecord = {
      id: `f-${crypto.randomUUID()}`,
      name: rawName.replace(/[<>:"/\\|?*]/g, '_'),
      description,
      parentId,
      createdAt: now,
      updatedAt: now,
    };
    db.folders.push(folder);
    saveDb();
    res.status(201).json({ folder, folders: buildFolderSummaries() });
  });

  app.patch('/api/folders/:id', requireAuth, (req, res) => {
    const folder = db.folders.find((f) => f.id === req.params.id);
    if (!folder) {
      res.status(404).json({ error: '폴더를 찾을 수 없습니다.' });
      return;
    }
    if (typeof req.body?.name === 'string') {
      const cleaned = req.body.name.trim().replace(/[<>:"/\\|?*]/g, '_');
      if (!cleaned || cleaned.length > 80) {
        res.status(400).json({ error: '폴더 이름은 1~80자로 입력해 주세요.' });
        return;
      }
      folder.name = cleaned;
    }
    if (typeof req.body?.description === 'string') {
      folder.description = req.body.description.trim().slice(0, 120);
    }
    if (req.body?.parentId !== undefined) {
      const targetParent = req.body.parentId ? String(req.body.parentId) : null;
      if (targetParent) {
        const descendants = collectDescendantFolderIds(folder.id);
        if (descendants.has(targetParent)) {
          res.status(400).json({ error: '자기 자신 또는 하위 폴더로 이동할 수 없습니다.' });
          return;
        }
        if (!db.folders.some((f) => f.id === targetParent)) {
          res.status(400).json({ error: '이동할 대상 폴더를 찾을 수 없습니다.' });
          return;
        }
      }
      folder.parentId = targetParent;
    }
    folder.updatedAt = new Date().toISOString();
    saveDb();
    res.json({ folder, folders: buildFolderSummaries() });
  });

  app.delete('/api/folders/:id', requireAuth, (req, res) => {
    const folder = db.folders.find((f) => f.id === req.params.id);
    if (!folder) {
      res.status(404).json({ error: '폴더를 찾을 수 없습니다.' });
      return;
    }
    const idsToDelete = collectDescendantFolderIds(folder.id);
    const filesToDelete = db.files.filter((f) => idsToDelete.has(f.folderId));
    for (const file of filesToDelete) {
      unlinkSafe(file.diskName, STORAGE_ROOT);
      cleanupMediaCache(file.id);
      if (isR2Configured()) {
        const srcCache = getR2SourceCachePath(file.diskName);
        if (srcCache && fs.existsSync(srcCache)) {
          try { fs.unlinkSync(srcCache); } catch {}
        }
        void r2DeleteObject(mediaObjectKey(file.diskName));
        void r2DeleteObject(posterObjectKey(file.id));
      }
    }
    db.files = db.files.filter((f) => !idsToDelete.has(f.folderId));
    db.folders = db.folders.filter((f) => !idsToDelete.has(f.id));
    saveDb();
    res.json({ ok: true, deletedFiles: filesToDelete.length, folders: buildFolderSummaries() });
  });

  // Files listing & search
  app.get('/api/files', requireAuth, async (req, res) => {
    await syncFromR2IfNeeded();
    const folderId = typeof req.query.folderId === 'string' && req.query.folderId !== 'all' ? req.query.folderId : null;
    const recursive = req.query.recursive === 'true';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const typeFilter = typeof req.query.type === 'string' ? req.query.type : 'all';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'date_desc';

    let items = isR2Configured()
      ? [...db.files]
      : db.files.filter((f) => {
          const fp = resolveInside(STORAGE_ROOT, f.diskName);
          return Boolean(fp && fs.existsSync(fp));
        });
    if (folderId) {
      if (recursive) {
        const ids = collectDescendantFolderIds(folderId);
        items = items.filter((f) => ids.has(f.folderId));
      } else {
        items = items.filter((f) => f.folderId === folderId);
      }
    }
    if (typeFilter === 'image' || typeFilter === 'video' || typeFilter === 'other') {
      items = items.filter((f) => f.kind === typeFilter);
    }
    if (search) {
      items = items.filter(
        (f) => f.name.toLowerCase().includes(search) || f.originalName.toLowerCase().includes(search)
      );
    }

    items.sort((a, b) => {
      switch (sort) {
        case 'date_asc':
          return a.createdAt.localeCompare(b.createdAt);
        case 'name_asc':
          return a.name.localeCompare(b.name, 'ko');
        case 'name_desc':
          return b.name.localeCompare(a.name, 'ko');
        case 'size_desc':
          return b.size - a.size;
        case 'date_desc':
        default:
          return b.createdAt.localeCompare(a.createdAt);
      }
    });

    res.json({
      files: items.map((f) => ({
        id: f.id,
        folderId: f.folderId,
        name: f.name,
        originalName: f.originalName,
        mimeType: f.mimeType,
        kind: f.kind,
        size: f.size,
        width: f.width,
        height: f.height,
        duration: f.duration,
        videoCodec: f.videoCodec,
        audioCodec: f.audioCodec,
        container: f.container,
        browserCompatible: f.browserCompatible,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
        isSample: f.isSample,
      })),
    });
  });

  app.patch('/api/files/:id', requireAuth, (req, res) => {
    const file = db.files.find((f) => f.id === req.params.id);
    if (!file) {
      res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
      return;
    }
    if (typeof req.body?.name === 'string') {
      const cleaned = sanitizeFileName(req.body.name);
      if (!cleaned) {
        res.status(400).json({ error: '올바른 파일 이름을 입력해 주세요.' });
        return;
      }
      file.name = cleaned;
    }
    if (typeof req.body?.folderId === 'string') {
      if (!db.folders.some((f) => f.id === req.body.folderId)) {
        res.status(400).json({ error: '이동할 폴더를 찾을 수 없습니다.' });
        return;
      }
      file.folderId = req.body.folderId;
    }
    file.updatedAt = new Date().toISOString();
    saveDb();
    res.json({ file });
  });

  app.post('/api/files/bulk-move', requireAuth, (req, res) => {
    const fileIds: string[] = Array.isArray(req.body?.fileIds) ? req.body.fileIds : [];
    const targetFolderId = typeof req.body?.targetFolderId === 'string' ? req.body.targetFolderId : '';
    if (!db.folders.some((f) => f.id === targetFolderId)) {
      res.status(400).json({ error: '이동할 대상 폴더를 찾을 수 없습니다.' });
      return;
    }
    const idSet = new Set(fileIds);
    const now = new Date().toISOString();
    let moved = 0;
    for (const file of db.files) {
      if (idSet.has(file.id)) {
        file.folderId = targetFolderId;
        file.updatedAt = now;
        moved += 1;
      }
    }
    saveDb();
    res.json({ ok: true, moved });
  });

  app.post('/api/files/bulk-delete', requireAuth, (req, res) => {
    const fileIds: string[] = Array.isArray(req.body?.fileIds) ? req.body.fileIds : [];
    const idSet = new Set(fileIds);
    const toRemove = db.files.filter((f) => idSet.has(f.id));
    for (const file of toRemove) {
      unlinkSafe(file.diskName, STORAGE_ROOT);
      cleanupMediaCache(file.id);
      if (isR2Configured()) {
        const srcCache = getR2SourceCachePath(file.diskName);
        if (srcCache && fs.existsSync(srcCache)) {
          try { fs.unlinkSync(srcCache); } catch {}
        }
        void r2DeleteObject(mediaObjectKey(file.diskName));
        void r2DeleteObject(posterObjectKey(file.id));
      }
    }
    db.files = db.files.filter((f) => !idSet.has(f.id));
    saveDb();
    res.json({ ok: true, deleted: toRemove.length });
  });

  app.delete('/api/files/:id', requireAuth, (req, res) => {
    const file = db.files.find((f) => f.id === req.params.id);
    if (!file) {
      res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
      return;
    }
    unlinkSafe(file.diskName, STORAGE_ROOT);
    cleanupMediaCache(file.id);
    if (isR2Configured()) {
      const srcCache = getR2SourceCachePath(file.diskName);
      if (srcCache && fs.existsSync(srcCache)) {
        try { fs.unlinkSync(srcCache); } catch {}
      }
      void r2DeleteObject(mediaObjectKey(file.diskName));
      void r2DeleteObject(posterObjectKey(file.id));
    }
    db.files = db.files.filter((f) => f.id !== req.params.id);
    saveDb();
    res.json({ ok: true });
  });

  // Chunked resumable uploads
  app.get('/api/uploads/pending', requireAuth, (_req, res) => {
    res.json({
      uploads: uploadSessions.map((u) => ({
        uploadId: u.uploadId,
        fileName: u.fileName,
        fileSize: u.fileSize,
        mimeType: u.mimeType,
        folderId: u.folderId,
        chunkSize: u.chunkSize,
        totalChunks: u.totalChunks,
        receivedChunks: u.receivedChunks,
        receivedBytes: u.receivedBytes,
        createdAt: u.createdAt,
      })),
    });
  });

  app.post('/api/uploads/init', requireAuth, (req, res) => {
    const fileName = sanitizeFileName(String(req.body?.fileName || ''));
    const fileSize = Number(req.body?.fileSize || 0);
    const mimeType = String(req.body?.mimeType || 'application/octet-stream').slice(0, 120);
    const folderId = String(req.body?.folderId || '');
    const chunkSize = Math.min(Math.max(Number(req.body?.chunkSize || 4 * 1024 * 1024), 256 * 1024), 16 * 1024 * 1024);

    if (!fileName || fileSize < 0 || !Number.isFinite(fileSize)) {
      res.status(400).json({ error: '유효하지 않은 파일 정보입니다.' });
      return;
    }
    if (!db.folders.some((f) => f.id === folderId)) {
      res.status(400).json({ error: '업로드할 폴더를 찾을 수 없습니다.' });
      return;
    }

    const totalChunks = fileSize === 0 ? 1 : Math.ceil(fileSize / chunkSize);
    const uploadId = crypto.randomUUID();
    const tempFileName = `${uploadId}.part`;
    const tempPath = resolveInside(UPLOADS_ROOT, tempFileName);
    if (!tempPath) {
      res.status(400).json({ error: '잘못된 업로드 경로입니다.' });
      return;
    }
    fs.writeFileSync(tempPath, Buffer.alloc(0));

    const record: UploadSessionRecord = {
      uploadId,
      fileName,
      fileSize,
      mimeType,
      folderId,
      chunkSize,
      totalChunks,
      receivedChunks: [],
      receivedBytes: 0,
      tempFileName,
      createdAt: new Date().toISOString(),
    };
    uploadSessions.push(record);
    saveUploadsMeta();
    res.status(201).json({ uploadId, chunkSize, totalChunks, receivedChunks: [], receivedBytes: 0 });
  });

  app.get('/api/uploads/:uploadId/status', requireAuth, (req, res) => {
    const rec = uploadSessions.find((u) => u.uploadId === req.params.uploadId);
    if (!rec) {
      res.status(404).json({ error: '업로드 세션을 찾을 수 없습니다.' });
      return;
    }
    res.json({
      uploadId: rec.uploadId,
      receivedChunks: rec.receivedChunks,
      receivedBytes: rec.receivedBytes,
      totalChunks: rec.totalChunks,
      chunkSize: rec.chunkSize,
    });
  });

  app.put('/api/uploads/:uploadId/chunk', requireAuth, (req, res) => {
    const rec = uploadSessions.find((u) => u.uploadId === req.params.uploadId);
    if (!rec) {
      res.status(404).json({ error: '업로드 세션을 찾을 수 없습니다.' });
      return;
    }
    const chunkIndex = Number(req.query.index);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= rec.totalChunks) {
      res.status(400).json({ error: '유효하지 않은 청크 인덱스입니다.' });
      return;
    }
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const tempPath = resolveInside(UPLOADS_ROOT, rec.tempFileName);
    if (!tempPath) {
      res.status(400).json({ error: '유효하지 않은 파일 경로입니다.' });
      return;
    }
    const offset = chunkIndex * rec.chunkSize;
    const fd = fs.openSync(tempPath, fs.existsSync(tempPath) ? 'r+' : 'w+');
    try {
      if (body.length > 0) {
        fs.writeSync(fd, body, 0, body.length, offset);
      }
    } finally {
      fs.closeSync(fd);
    }

    if (!rec.receivedChunks.includes(chunkIndex)) {
      rec.receivedChunks.push(chunkIndex);
      rec.receivedChunks.sort((a, b) => a - b);
      rec.receivedBytes = Math.min(rec.fileSize, rec.receivedBytes + body.length);
      saveUploadsMeta();
    }

    res.json({
      ok: true,
      chunkIndex,
      receivedChunks: rec.receivedChunks.length,
      totalChunks: rec.totalChunks,
      receivedBytes: rec.receivedBytes,
    });
  });

  app.post('/api/uploads/:uploadId/complete', requireAuth, async (req, res) => {
    const rec = uploadSessions.find((u) => u.uploadId === req.params.uploadId);
    if (!rec) {
      res.status(404).json({ error: '업로드 세션을 찾을 수 없습니다.' });
      return;
    }
    if (rec.receivedChunks.length < rec.totalChunks) {
      res.status(400).json({ error: '아직 전송되지 않은 파일 구간이 남아 있습니다.' });
      return;
    }
    const tempPath = resolveInside(UPLOADS_ROOT, rec.tempFileName);
    if (!tempPath || !fs.existsSync(tempPath)) {
      res.status(404).json({ error: '임시 업로드 파일을 찾을 수 없습니다.' });
      return;
    }
    const rawExt = path.extname(rec.fileName).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 10);
    const diskName = `${crypto.randomUUID()}${rawExt}`;
    const stat = fs.statSync(tempPath);
    const kind = inferKind(rec.mimeType, rec.fileName);

    let localAnalysisPath: string | null = null;
    if (isR2Configured()) {
      try {
        await r2PutFile(mediaObjectKey(diskName), tempPath, rec.mimeType || 'application/octet-stream');
        const verified = await r2HeadObject(mediaObjectKey(diskName));
        if (!verified.exists || verified.size !== stat.size) {
          res.status(502).json({ error: 'Cloudflare R2 업로드 검증에 실패했습니다. 잠시 후 다시 시도해 주세요.' });
          return;
        }
        if (kind === 'video') {
          const cachePath = getR2SourceCachePath(diskName);
          if (cachePath) {
            fs.mkdirSync(path.dirname(cachePath), { recursive: true });
            fs.renameSync(tempPath, cachePath);
            localAnalysisPath = cachePath;
          } else {
            fs.unlinkSync(tempPath);
          }
        } else {
          fs.unlinkSync(tempPath);
        }
      } catch (err) {
        console.error('[R2] Upload failed:', (err as Error).message);
        res.status(502).json({ error: 'Cloudflare R2 저장에 실패했습니다. 환경 변수 설정과 버킷 권한을 확인해 주세요.' });
        return;
      }
    } else {
      const dstPath = resolveInside(STORAGE_ROOT, diskName);
      if (!dstPath) {
        res.status(400).json({ error: '저장 경로 검증에 실패했습니다.' });
        return;
      }
      fs.renameSync(tempPath, dstPath);
      localAnalysisPath = dstPath;
    }

    const now = new Date().toISOString();
    const fileRecord: FileRecord = {
      id: `m-${crypto.randomUUID()}`,
      folderId: rec.folderId,
      name: rec.fileName,
      originalName: rec.fileName,
      diskName,
      mimeType: rec.mimeType,
      kind,
      size: stat.size,
      createdAt: now,
      updatedAt: now,
    };
    db.files.unshift(fileRecord);
    writeJsonAtomic(DB_FILE, db);
    if (isR2Configured()) {
      try {
        await r2PutJson(metaObjectKey('db.json'), db);
        lastR2SyncAt = Date.now();
      } catch (err) {
        console.error('[R2] Failed to persist db.json after upload:', (err as Error).message);
        res.status(502).json({ error: '파일은 업로드됐지만 목록 동기화에 실패했습니다.' });
        return;
      }
    }

    uploadSessions = uploadSessions.filter((u) => u.uploadId !== rec.uploadId);
    saveUploadsMeta();

    // Auto-probe videos, generate poster thumbnail, and queue universal MP4 cache if needed
    if (fileRecord.kind === 'video' && localAnalysisPath) {
      void (async () => {
        try {
          const probe = await ensureVideoProbed(fileRecord);
          const posterPath = resolveInside(CACHE_ROOT, getPosterName(fileRecord.id));
          if (posterPath) {
            const ok = await generatePosterImage(localAnalysisPath!, posterPath, probe.duration);
            if (ok && isR2Configured()) {
              await r2PutFile(posterObjectKey(fileRecord.id), posterPath, 'image/jpeg').catch(() => {});
            }
          }
          if (!probe.browserCompatible) {
            enqueueBackgroundTranscode(fileRecord.id);
          }
        } catch {
          // non-fatal background probe
        }
      })();
    }

    res.status(201).json({
      file: {
        id: fileRecord.id,
        folderId: fileRecord.folderId,
        name: fileRecord.name,
        originalName: fileRecord.originalName,
        mimeType: fileRecord.mimeType,
        kind: fileRecord.kind,
        size: fileRecord.size,
        createdAt: fileRecord.createdAt,
        updatedAt: fileRecord.updatedAt,
      },
    });
  });

  app.delete('/api/uploads/:uploadId', requireAuth, (req, res) => {
    const rec = uploadSessions.find((u) => u.uploadId === req.params.uploadId);
    if (rec) {
      unlinkSafe(rec.tempFileName, UPLOADS_ROOT);
      uploadSessions = uploadSessions.filter((u) => u.uploadId !== rec.uploadId);
      saveUploadsMeta();
    }
    res.json({ ok: true });
  });

  // Storage summary & config
  app.get('/api/storage', requireAuth, async (_req, res) => {
    await syncFromR2IfNeeded();
    let imageBytes = 0;
    let videoBytes = 0;
    let otherBytes = 0;
    let imageCount = 0;
    let videoCount = 0;
    let otherCount = 0;

    for (const f of db.files) {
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

    let hostTotalBytes: number | null = null;
    let hostFreeBytes: number | null = null;
    try {
      const stats = fs.statfsSync(STORAGE_ROOT);
      hostTotalBytes = stats.bsize * stats.blocks;
      hostFreeBytes = stats.bsize * stats.bavail;
    } catch {
      hostTotalBytes = null;
      hostFreeBytes = null;
    }

    res.json({
      usedBytes: imageBytes + videoBytes + otherBytes,
      capacityBytes: null,
      unlimited: true,
      storageBackend: isR2Configured() ? 'r2' : 'local',
      storageLabel: db.storageConfig.label,
      hostTotalBytes,
      hostFreeBytes,
      imageBytes,
      videoBytes,
      otherBytes,
      imageCount,
      videoCount,
      otherCount,
      folderCount: db.folders.length,
      totalFileCount: db.files.length,
    });
  });

  app.patch('/api/storage/config', requireAuth, (req, res) => {
    if (typeof req.body?.label === 'string') {
      const label = req.body.label.trim().slice(0, 60);
      if (label) db.storageConfig.label = label;
    }
    if (req.body?.capacityTb !== undefined) {
      const tb = Number(req.body.capacityTb);
      if (Number.isFinite(tb) && tb >= 0.1 && tb <= 500) {
        db.storageConfig.capacityBytes = Math.round(tb * 1024 * 1024 * 1024 * 1024);
      }
    }
    saveDb();
    res.json({ ok: true, storageConfig: db.storageConfig });
  });

  // Return 404 for unknown API paths
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: '요청한 API 경로를 찾을 수 없습니다.' });
  });

  // JSON error handler for API routes so malformed JSON / unexpected errors never return HTML 500
  app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/')) {
      console.error(`[API Error] ${req.method} ${req.path}:`, err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: '서버 요청 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' });
      }
      return;
    }
    next(err);
  });

  // Frontend serving (Vite dev middleware in dev, dist static in prod)
  const distDir = path.resolve(APP_ROOT, 'dist');
  const isProd = process.env.NODE_ENV === 'production' || (process.env.DISABLE_HMR === undefined && fs.existsSync(path.join(distDir, 'index.html')) && process.env.NODE_ENV !== 'development');
  if (isProd && fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MY PRIVATE CLOUD server listening on http://localhost:${PORT} (mode=${isProd ? 'production' : 'development'}, data=${DATA_DIR})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
