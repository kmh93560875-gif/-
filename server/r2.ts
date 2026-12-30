import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  endpoint: string;
}

let cachedClient: S3Client | null = null;
let cachedKey = '';

function sanitizeEnvValue(val: string | undefined): string {
  return (val || '').trim();
}

export function getR2Config(): R2Config | null {
  const accountId = sanitizeEnvValue(process.env.R2_ACCOUNT_ID);
  const accessKeyId = sanitizeEnvValue(process.env.R2_ACCESS_KEY_ID);
  const secretAccessKey = sanitizeEnvValue(process.env.R2_SECRET_ACCESS_KEY);
  const bucketName = sanitizeEnvValue(process.env.R2_BUCKET_NAME);

  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }

  // Restrict accountId to safe hostname characters to avoid endpoint manipulation
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(accountId)) {
    return null;
  }

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucketName,
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  };
}

export function isR2Configured(): boolean {
  return getR2Config() !== null;
}

function getClient(): { client: S3Client; bucket: string } | null {
  const cfg = getR2Config();
  if (!cfg) return null;
  const cacheSignature = `${cfg.endpoint}|${cfg.accessKeyId}|${cfg.bucketName}`;
  if (!cachedClient || cachedKey !== cacheSignature) {
    cachedClient = new S3Client({
      region: 'auto',
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
      // R2 works cleanly with path-style disabled/auto
      forcePathStyle: false,
    });
    cachedKey = cacheSignature;
  }
  return { client: cachedClient, bucket: cfg.bucketName };
}

function assertSafeKey(key: string): string {
  if (!key || key.startsWith('/') || key.includes('..') || key.includes('\\') || key.includes('\0')) {
    throw new Error('유효하지 않은 저장소 객체 키입니다.');
  }
  return key;
}

export function mediaObjectKey(diskName: string): string {
  return assertSafeKey(`media/${path.basename(diskName)}`);
}

export function posterObjectKey(fileId: string): string {
  const clean = fileId.replace(/[^a-zA-Z0-9_-]/g, '');
  return assertSafeKey(`posters/${clean}.jpg`);
}

export function metaObjectKey(name: 'db.json' | 'auth.json' | 'revoked.json' | 'audit.json'): string {
  return assertSafeKey(`_meta/${name}`);
}

export async function r2PutFile(key: string, localPath: string, contentType: string): Promise<void> {
  const ctx = getClient();
  if (!ctx) throw new Error('Cloudflare R2 환경 변수가 설정되지 않았습니다.');
  const safeKey = assertSafeKey(key);
  const stream = fs.createReadStream(localPath);
  const upload = new Upload({
    client: ctx.client,
    params: {
      Bucket: ctx.bucket,
      Key: safeKey,
      Body: stream,
      ContentType: contentType || 'application/octet-stream',
    },
    queueSize: 3,
    partSize: 8 * 1024 * 1024, // 8 MB multipart chunks for large videos
    leavePartsOnError: false,
  });
  await upload.done();
}

export async function r2HeadObject(key: string): Promise<{ exists: boolean; size: number; contentType?: string }> {
  const ctx = getClient();
  if (!ctx) return { exists: false, size: 0 };
  const safeKey = assertSafeKey(key);
  try {
    const res = await ctx.client.send(
      new HeadObjectCommand({
        Bucket: ctx.bucket,
        Key: safeKey,
      })
    );
    return {
      exists: true,
      size: Number(res.ContentLength || 0),
      contentType: res.ContentType,
    };
  } catch (err) {
    const code = (err as { name?: string; $metadata?: { httpStatusCode?: number } })?.name;
    const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    if (code === 'NotFound' || code === 'NoSuchKey' || status === 404) {
      return { exists: false, size: 0 };
    }
    throw err;
  }
}

export async function r2GetObjectStream(
  key: string,
  rangeHeader?: string
): Promise<{
  stream: Readable;
  contentLength?: number;
  contentRange?: string;
  contentType?: string;
  statusCode: number;
} | null> {
  const ctx = getClient();
  if (!ctx) return null;
  const safeKey = assertSafeKey(key);
  try {
    const res = await ctx.client.send(
      new GetObjectCommand({
        Bucket: ctx.bucket,
        Key: safeKey,
        Range: rangeHeader || undefined,
      })
    );
    if (!res.Body) return null;
    return {
      stream: res.Body as Readable,
      contentLength: res.ContentLength !== undefined ? Number(res.ContentLength) : undefined,
      contentRange: res.ContentRange,
      contentType: res.ContentType,
      statusCode: rangeHeader && res.ContentRange ? 206 : 200,
    };
  } catch (err) {
    const code = (err as { name?: string; $metadata?: { httpStatusCode?: number } })?.name;
    const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    if (code === 'NotFound' || code === 'NoSuchKey' || status === 404) {
      return null;
    }
    throw err;
  }
}

export async function r2DeleteObject(key: string): Promise<void> {
  const ctx = getClient();
  if (!ctx) return;
  const safeKey = assertSafeKey(key);
  try {
    await ctx.client.send(
      new DeleteObjectCommand({
        Bucket: ctx.bucket,
        Key: safeKey,
      })
    );
  } catch {
    // non-fatal cleanup error
  }
}

export async function r2GetJson<T>(key: string): Promise<T | null> {
  const ctx = getClient();
  if (!ctx) return null;
  const safeKey = assertSafeKey(key);
  try {
    const res = await ctx.client.send(
      new GetObjectCommand({
        Bucket: ctx.bucket,
        Key: safeKey,
      })
    );
    if (!res.Body) return null;
    const text = await res.Body.transformToString('utf8');
    return JSON.parse(text) as T;
  } catch (err) {
    const code = (err as { name?: string; $metadata?: { httpStatusCode?: number } })?.name;
    const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    if (code === 'NotFound' || code === 'NoSuchKey' || status === 404) {
      return null;
    }
    throw err;
  }
}

export async function r2PutJson(key: string, data: unknown): Promise<void> {
  const ctx = getClient();
  if (!ctx) return;
  const safeKey = assertSafeKey(key);
  const body = JSON.stringify(data, null, 2);
  await ctx.client.send(
    new PutObjectCommand({
      Bucket: ctx.bucket,
      Key: safeKey,
      Body: Buffer.from(body, 'utf8'),
      ContentType: 'application/json; charset=utf-8',
      CacheControl: 'no-store',
    })
  );
}

const activeDownloads = new Map<string, Promise<string | null>>();

export async function r2EnsureLocalFile(key: string, localPath: string): Promise<string | null> {
  if (fs.existsSync(localPath) && fs.statSync(localPath).size > 0) {
    return localPath;
  }
  const existing = activeDownloads.get(localPath);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    const obj = await r2GetObjectStream(key);
    if (!obj) return null;
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    const tmpPath = `${localPath}.${process.pid}.tmp`;
    await new Promise<void>((resolve, reject) => {
      const ws = fs.createWriteStream(tmpPath);
      obj.stream.pipe(ws);
      ws.on('finish', () => resolve());
      ws.on('error', (err) => reject(err));
      obj.stream.on('error', (err) => reject(err));
    });
    fs.renameSync(tmpPath, localPath);
    return localPath;
  })()
    .catch((err) => {
      console.error(`[R2] Failed to download ${key}:`, err);
      try {
        const tmpPath = `${localPath}.${process.pid}.tmp`;
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      return null;
    })
    .finally(() => {
      activeDownloads.delete(localPath);
    });

  activeDownloads.set(localPath, task);
  return task;
}

export async function r2TestConnection(): Promise<boolean> {
  const ctx = getClient();
  if (!ctx) return false;
  try {
    await r2HeadObject('_meta/db.json');
    return true;
  } catch (err) {
    console.error('[R2] Connection check failed:', (err as Error).message);
    return false;
  }
}
