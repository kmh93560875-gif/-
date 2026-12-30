export type MediaKind = 'image' | 'video' | 'other';

export type SortOption =
  | 'date_desc'
  | 'date_asc'
  | 'name_asc'
  | 'name_desc'
  | 'size_desc';

export type ViewMode = 'grid' | 'list';

export interface FolderItem {
  id: string;
  name: string;
  description: string;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  itemCount: number;
  subfolderCount: number;
  totalSize: number;
}

export interface MediaItem {
  id: string;
  folderId: string;
  name: string;
  originalName: string;
  mimeType: string;
  kind: MediaKind;
  size: number;
  width?: number;
  height?: number;
  duration?: number;
  videoCodec?: string | null;
  audioCodec?: string | null;
  container?: string;
  browserCompatible?: boolean;
  createdAt: string;
  updatedAt: string;
  isSample?: boolean;
}

export interface TranscodeStatus {
  status: 'native' | 'idle' | 'queued' | 'converting' | 'ready' | 'error';
  progress: number;
  readyMp4: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  pixelFormat: string | null;
  container: string;
  width: number | null;
  height: number | null;
  fps?: number | null;
  duration: number | null;
  browserCompatible: boolean;
  error?: string;
}

export interface AuthStatus {
  authenticated: boolean;
  username: string | null;
  totpEnabled: boolean;
  passwordChangedFromDefault: boolean;
  lockoutRemainingSeconds: number;
  failedAttempts: number;
  mediaTicket?: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  action: 'login_success' | 'login_failed' | 'login_locked' | 'logout' | 'credentials_changed' | 'totp_enabled' | 'totp_disabled';
  ip: string;
  userAgent: string;
  detail: string;
}

export interface StorageSummary {
  usedBytes: number;
  capacityBytes: number | null;
  unlimited: boolean;
  storageLabel: string;
  hostTotalBytes: number | null;
  hostFreeBytes: number | null;
  imageBytes: number;
  videoBytes: number;
  otherBytes: number;
  imageCount: number;
  videoCount: number;
  otherCount: number;
  folderCount: number;
  totalFileCount: number;
  storageBackend?: 'r2' | 'local';
}

export interface UploadTask {
  id: string;
  uploadId?: string;
  file?: File;
  fileName: string;
  fileSize: number;
  mimeType: string;
  folderId: string;
  chunkSize: number;
  totalChunks: number;
  uploadedChunks: number;
  uploadedBytes: number;
  status: 'queued' | 'uploading' | 'paused' | 'completed' | 'error' | 'cancelled';
  errorMessage?: string;
  speedBps?: number;
}

export interface PendingServerUpload {
  uploadId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  folderId: string;
  chunkSize: number;
  totalChunks: number;
  receivedChunks: number[];
  receivedBytes: number;
  createdAt: string;
}

export type AppSection = 'explorer' | 'storage' | 'security' | 'guide';
