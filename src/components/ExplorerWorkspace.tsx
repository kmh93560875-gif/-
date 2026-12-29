import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  ChevronRight,
  Download,
  File as FileIcon,
  Folder,
  FolderInput,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  List,
  LogOut,
  Menu,
  Moon,
  MoreVertical,
  Pencil,
  Play,
  Search,
  Shield,
  Smartphone,
  Square,
  Sun,
  Trash2,
  Upload,
  Video,
  X,
  BookOpen,
} from 'lucide-react';
import type {
  AppSection,
  AuthStatus,
  FolderItem,
  MediaItem,
  PendingServerUpload,
  SortOption,
  StorageSummary,
  UploadTask,
  ViewMode,
} from '../types';
import { apiFetch, getMediaDownloadUrl, getMediaPosterUrl, getMediaRawUrl, triggerMediaDownload } from '../utils/api';
import { formatBytes, formatShortDate, getFileExtension } from '../utils/format';
import { FolderTree } from './FolderTree';
import { UploadQueueDrawer } from './UploadQueueDrawer';
import {
  ConfirmDeleteModal,
  CreateFolderModal,
  FileInfoModal,
  MoveModal,
  RenameModal,
} from './ExplorerModals';
import { PhotoViewer } from './PhotoViewer';
import { VideoPlayerModal } from './VideoPlayerModal';
import { StorageView } from './StorageView';
import { SecuritySettingsView } from './SecuritySettingsView';
import { SelfHostGuideView } from './SelfHostGuideView';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface ExplorerWorkspaceProps {
  auth: AuthStatus;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onAuthUpdated: (patch: Partial<AuthStatus>) => void;
  onLogout: () => Promise<void>;
}

const CHUNK_SIZE = 2 * 1024 * 1024; // 2MB chunks for smooth mobile & VPN resumable uploads

function collectDescendants(rootId: string, folders: FolderItem[]): Set<string> {
  const result = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (f.parentId && result.has(f.parentId) && !result.has(f.id)) {
        result.add(f.id);
        changed = true;
      }
    }
  }
  return result;
}

export function ExplorerWorkspace({
  auth,
  theme,
  onToggleTheme,
  onAuthUpdated,
  onLogout,
}: ExplorerWorkspaceProps) {
  const [section, setSection] = useState<AppSection>('explorer');
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [files, setFiles] = useState<MediaItem[]>([]);
  const [storage, setStorage] = useState<StorageSummary | null>(null);
  const [selectedFolderId, setSelectedFolderId] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'image' | 'video' | 'other'>('all');
  const [sort, setSort] = useState<SortOption>('date_desc');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set());
  const [activeFileMenuId, setActiveFileMenuId] = useState<string | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [isDraggingOverPane, setIsDraggingOverPane] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [showIosGuide, setShowIosGuide] = useState(false);

  // Modals
  const [createFolderParentId, setCreateFolderParentId] = useState<string | null | undefined>(undefined);
  const [renameFolderTarget, setRenameFolderTarget] = useState<FolderItem | null>(null);
  const [moveFolderTarget, setMoveFolderTarget] = useState<FolderItem | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<FolderItem | null>(null);
  const [renameFileTarget, setRenameFileTarget] = useState<MediaItem | null>(null);
  const [moveFilesTarget, setMoveFilesTarget] = useState<MediaItem[] | null>(null);
  const [deleteFilesTarget, setDeleteFilesTarget] = useState<MediaItem[] | null>(null);
  const [infoFileTarget, setInfoFileTarget] = useState<MediaItem | null>(null);

  // Media Viewers
  const [photoViewerIndex, setPhotoViewerIndex] = useState<number | null>(null);
  const [videoViewerIndex, setVideoViewerIndex] = useState<number | null>(null);

  // Resumable Upload Queue
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);
  const [pendingServerUploads, setPendingServerUploads] = useState<PendingServerUpload[]>([]);
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const pausedFlagsRef = useRef<Set<string>>(new Set());
  const cancelledFlagsRef = useRef<Set<string>>(new Set());
  const uploadTasksRef = useRef<UploadTask[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const pwa = usePWAInstall();

  useEffect(() => {
    uploadTasksRef.current = uploadTasks;
  }, [uploadTasks]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  const loadFoldersAndStorage = useCallback(async () => {
    const [folderRes, storageRes, pendingRes] = await Promise.all([
      apiFetch<{ folders: FolderItem[] }>('/api/folders'),
      apiFetch<StorageSummary>('/api/storage'),
      apiFetch<{ uploads: PendingServerUpload[] }>('/api/uploads/pending'),
    ]);
    setFolders(folderRes.folders);
    setStorage(storageRes);
    setPendingServerUploads(pendingRes.uploads);
  }, []);

  const loadFiles = useCallback(async () => {
    const params = new URLSearchParams({
      folderId: selectedFolderId,
      recursive: selectedFolderId === 'all' ? 'true' : 'false',
      sort,
      type: typeFilter,
    });
    if (search.trim()) params.set('search', search.trim());
    const res = await apiFetch<{ files: MediaItem[] }>(`/api/files?${params.toString()}`);
    setFiles(res.files);
  }, [selectedFolderId, sort, typeFilter, search]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadFoldersAndStorage(), loadFiles()]);
  }, [loadFoldersAndStorage, loadFiles]);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      try {
        await refreshAll();
      } catch (err) {
        if ((err as { status?: number }).status === 401) {
          await onLogout();
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshAll, onLogout]);

  useEffect(() => {
    setSelectedFileIds(new Set());
    setActiveFileMenuId(null);
  }, [selectedFolderId]);

  const folderMap = useMemo(() => {
    const m = new Map<string, FolderItem>();
    for (const f of folders) m.set(f.id, f);
    return m;
  }, [folders]);

  const breadcrumbs = useMemo(() => {
    const chain: FolderItem[] = [];
    if (selectedFolderId === 'all') return chain;
    let cur = folderMap.get(selectedFolderId);
    const guard = new Set<string>();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentId ? folderMap.get(cur.parentId) : undefined;
    }
    return chain;
  }, [selectedFolderId, folderMap]);

  const visibleChildFolders = useMemo(() => {
    const parentId = selectedFolderId === 'all' ? null : selectedFolderId;
    return folders
      .filter((f) => f.parentId === parentId)
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }, [folders, selectedFolderId]);

  const imageFiles = useMemo(() => files.filter((f) => f.kind === 'image'), [files]);
  const videoFiles = useMemo(() => files.filter((f) => f.kind === 'video'), [files]);

  const openMediaItem = (item: MediaItem) => {
    if (item.kind === 'image') {
      const idx = imageFiles.findIndex((i) => i.id === item.id);
      if (idx !== -1) setPhotoViewerIndex(idx);
    } else if (item.kind === 'video') {
      const idx = videoFiles.findIndex((v) => v.id === item.id);
      if (idx !== -1) setVideoViewerIndex(idx);
    } else {
      triggerMediaDownload(item.id, item.originalName || item.name);
    }
  };

  // Resumable chunked uploader runner
  const updateTask = useCallback((taskId: string, patch: Partial<UploadTask>) => {
    setUploadTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, ...patch } : t)));
  }, []);

  const runUploadTask = useCallback(
    async (taskId: string, file: File, targetFolderId: string, existingUploadId?: string) => {
      pausedFlagsRef.current.delete(taskId);
      cancelledFlagsRef.current.delete(taskId);

      const controller = new AbortController();
      abortControllersRef.current.set(taskId, controller);

      let uploadId = existingUploadId;
      let chunkSize = CHUNK_SIZE;
      let totalChunks = file.size === 0 ? 1 : Math.ceil(file.size / chunkSize);
      let receivedSet = new Set<number>();
      let uploadedBytes = 0;

      try {
        updateTask(taskId, { status: 'uploading', errorMessage: undefined });

        if (!uploadId) {
          const init = await apiFetch<{
            uploadId: string;
            chunkSize: number;
            totalChunks: number;
            receivedChunks: number[];
            receivedBytes: number;
          }>('/api/uploads/init', {
            method: 'POST',
            body: JSON.stringify({
              fileName: file.name,
              fileSize: file.size,
              mimeType: file.type || 'application/octet-stream',
              folderId: targetFolderId,
              chunkSize: CHUNK_SIZE,
            }),
            signal: controller.signal,
          });
          uploadId = init.uploadId;
          chunkSize = init.chunkSize;
          totalChunks = init.totalChunks;
          updateTask(taskId, { uploadId, chunkSize, totalChunks });
        } else {
          const status = await apiFetch<{
            uploadId: string;
            receivedChunks: number[];
            receivedBytes: number;
            totalChunks: number;
            chunkSize: number;
          }>(`/api/uploads/${encodeURIComponent(uploadId)}/status`, {
            signal: controller.signal,
          });
          chunkSize = status.chunkSize;
          totalChunks = status.totalChunks;
          receivedSet = new Set(status.receivedChunks);
          uploadedBytes = status.receivedBytes;
          updateTask(taskId, {
            uploadId,
            chunkSize,
            totalChunks,
            uploadedChunks: receivedSet.size,
            uploadedBytes,
          });
        }

        const startedAt = Date.now();
        let bytesSinceStart = 0;

        for (let idx = 0; idx < totalChunks; idx += 1) {
          if (pausedFlagsRef.current.has(taskId)) {
            updateTask(taskId, { status: 'paused', speedBps: 0 });
            return;
          }
          if (cancelledFlagsRef.current.has(taskId)) {
            if (uploadId) {
              apiFetch(`/api/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(() => {});
            }
            updateTask(taskId, { status: 'cancelled' });
            return;
          }
          if (receivedSet.has(idx)) continue;

          const start = idx * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const blob = file.slice(start, end);
          const arrayBuf = await blob.arrayBuffer();

          await apiFetch(`/api/uploads/${encodeURIComponent(uploadId)}/chunk?index=${idx}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/octet-stream',
            },
            body: arrayBuf,
            signal: controller.signal,
          });

          receivedSet.add(idx);
          uploadedBytes = Math.min(file.size, uploadedBytes + arrayBuf.byteLength);
          bytesSinceStart += arrayBuf.byteLength;
          const elapsedSec = Math.max(0.25, (Date.now() - startedAt) / 1000);
          updateTask(taskId, {
            uploadedChunks: receivedSet.size,
            uploadedBytes,
            speedBps: bytesSinceStart / elapsedSec,
          });
        }

        await apiFetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
          method: 'POST',
          signal: controller.signal,
        });

        updateTask(taskId, {
          status: 'completed',
          uploadedChunks: totalChunks,
          uploadedBytes: file.size,
          speedBps: 0,
        });

        await refreshAll();
        showToast(`${file.name} 업로드 완료`);
      } catch (err) {
        if (pausedFlagsRef.current.has(taskId)) {
          updateTask(taskId, { status: 'paused', speedBps: 0 });
          return;
        }
        if (cancelledFlagsRef.current.has(taskId)) {
          if (uploadId) {
            apiFetch(`/api/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(() => {});
          }
          updateTask(taskId, { status: 'cancelled' });
          return;
        }
        updateTask(taskId, {
          status: 'error',
          errorMessage: (err as Error).message || '전송 중 오류가 발생했습니다.',
          speedBps: 0,
        });
      } finally {
        abortControllersRef.current.delete(taskId);
      }
    },
    [refreshAll, showToast, updateTask]
  );

  const enqueueFilesForUpload = (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;

    // Pick smart default target folder when user is in "전체 보관함"
    const fallbackPhotoFolder = folders.find((f) => f.id === 'f-photos') || folders[0];
    const fallbackVideoFolder = folders.find((f) => f.id === 'f-videos') || folders[0];
    const fallbackOtherFolder = folders.find((f) => f.id === 'f-private') || folders[0];

    const newTasks: UploadTask[] = arr.map((file) => {
      let targetFolderId = selectedFolderId;
      if (targetFolderId === 'all') {
        if (file.type.startsWith('image/')) targetFolderId = fallbackPhotoFolder?.id || '';
        else if (file.type.startsWith('video/')) targetFolderId = fallbackVideoFolder?.id || '';
        else targetFolderId = fallbackOtherFolder?.id || '';
      }
      return {
        id: `up-${crypto.randomUUID()}`,
        file,
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type || 'application/octet-stream',
        folderId: targetFolderId,
        chunkSize: CHUNK_SIZE,
        totalChunks: file.size === 0 ? 1 : Math.ceil(file.size / CHUNK_SIZE),
        uploadedChunks: 0,
        uploadedBytes: 0,
        status: 'queued',
      };
    });

    const missingTarget = newTasks.some((t) => !t.folderId);
    if (missingTarget) {
      showToast('먼저 업로드할 폴더를 생성해 주세요.');
      return;
    }

    setUploadTasks((prev) => [...newTasks, ...prev]);
    for (const task of newTasks) {
      if (task.file) {
        void runUploadTask(task.id, task.file, task.folderId);
      }
    }
  };

  const handlePauseTask = (taskId: string) => {
    pausedFlagsRef.current.add(taskId);
    abortControllersRef.current.get(taskId)?.abort();
    updateTask(taskId, { status: 'paused', speedBps: 0 });
  };

  const handleResumeTask = (taskId: string) => {
    const task = uploadTasksRef.current.find((t) => t.id === taskId);
    if (!task || !task.file) return;
    void runUploadTask(task.id, task.file, task.folderId, task.uploadId);
  };

  const handleCancelTask = (taskId: string) => {
    const task = uploadTasksRef.current.find((t) => t.id === taskId);
    cancelledFlagsRef.current.add(taskId);
    const activeCtrl = abortControllersRef.current.get(taskId);
    if (activeCtrl) {
      activeCtrl.abort();
    } else if (task?.uploadId) {
      apiFetch(`/api/uploads/${encodeURIComponent(task.uploadId)}`, { method: 'DELETE' }).catch(() => {});
    }
    updateTask(taskId, { status: 'cancelled' });
  };

  const handleDiscardPendingServerUpload = async (uploadId: string) => {
    await apiFetch(`/api/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' });
    setPendingServerUploads((prev) => prev.filter((u) => u.uploadId !== uploadId));
  };

  const handleResumePendingServerUpload = (pending: PendingServerUpload, file: File) => {
    setPendingServerUploads((prev) => prev.filter((u) => u.uploadId !== pending.uploadId));
    const taskId = `up-${crypto.randomUUID()}`;
    const task: UploadTask = {
      id: taskId,
      uploadId: pending.uploadId,
      file,
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || pending.mimeType,
      folderId: pending.folderId,
      chunkSize: pending.chunkSize,
      totalChunks: pending.totalChunks,
      uploadedChunks: pending.receivedChunks.length,
      uploadedBytes: pending.receivedBytes,
      status: 'uploading',
    };
    setUploadTasks((prev) => [task, ...prev]);
    void runUploadTask(taskId, file, pending.folderId, pending.uploadId);
  };

  // CRUD handlers
  const handleCreateFolder = async (name: string, parentId: string | null, description: string) => {
    await apiFetch('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name, parentId, description }),
    });
    await refreshAll();
    showToast(`'${name}' 폴더가 생성되었습니다.`);
  };

  const handleRenameFolder = async (folder: FolderItem, nextName: string) => {
    await apiFetch(`/api/folders/${encodeURIComponent(folder.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: nextName }),
    });
    await refreshAll();
    showToast('폴더 이름을 변경했습니다.');
  };

  const handleMoveFolder = async (folder: FolderItem, targetParentId: string | null) => {
    await apiFetch(`/api/folders/${encodeURIComponent(folder.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ parentId: targetParentId }),
    });
    await refreshAll();
    showToast('폴더를 이동했습니다.');
  };

  const handleDeleteFolder = async (folder: FolderItem) => {
    await apiFetch(`/api/folders/${encodeURIComponent(folder.id)}`, {
      method: 'DELETE',
    });
    if (selectedFolderId === folder.id) {
      setSelectedFolderId(folder.parentId || 'all');
    }
    await refreshAll();
    showToast(`'${folder.name}' 폴더를 삭제했습니다.`);
  };

  const handleRenameFile = async (file: MediaItem, nextName: string) => {
    await apiFetch(`/api/files/${encodeURIComponent(file.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: nextName }),
    });
    await refreshAll();
    showToast('파일 이름을 변경했습니다.');
  };

  const handleMoveFiles = async (targets: MediaItem[], targetFolderId: string) => {
    await apiFetch('/api/files/bulk-move', {
      method: 'POST',
      body: JSON.stringify({ fileIds: targets.map((t) => t.id), targetFolderId }),
    });
    setSelectedFileIds(new Set());
    await refreshAll();
    showToast(`${targets.length}개 파일을 이동했습니다.`);
  };

  const handleDropFilesOnFolder = async (fileIds: string[], targetFolderId: string) => {
    await apiFetch('/api/files/bulk-move', {
      method: 'POST',
      body: JSON.stringify({ fileIds, targetFolderId }),
    });
    setSelectedFileIds(new Set());
    await refreshAll();
    const targetName = folderMap.get(targetFolderId)?.name || '폴더';
    showToast(`${fileIds.length}개 파일을 '${targetName}'(으)로 이동했습니다.`);
  };

  const handleDeleteFiles = async (targets: MediaItem[]) => {
    await apiFetch('/api/files/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ fileIds: targets.map((t) => t.id) }),
    });
    setSelectedFileIds(new Set());
    await refreshAll();
    showToast(`${targets.length}개 파일을 삭제했습니다.`);
  };

  const toggleFileSelection = (id: string) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const usedBytes = storage?.usedBytes ?? 0;

  const navItems: { id: AppSection; label: string; shortLabel: string; icon: React.ReactNode }[] = [
    { id: 'explorer', label: '파일 관리', shortLabel: '보관함', icon: <Folder className="h-[18px] w-[18px]" /> },
    { id: 'storage', label: '저장공간', shortLabel: '저장공간', icon: <HardDrive className="h-[18px] w-[18px]" /> },
    { id: 'security', label: '보안 설정', shortLabel: '보안', icon: <Shield className="h-[18px] w-[18px]" /> },
    { id: 'guide', label: '접속 안내', shortLabel: '안내', icon: <BookOpen className="h-[18px] w-[18px]" /> },
  ];

  const moveFolderDisabledIds = useMemo(() => {
    if (!moveFolderTarget) return new Set<string>();
    return collectDescendants(moveFolderTarget.id, folders);
  }, [moveFolderTarget, folders]);

  return (
    <div className="min-h-dvh flex flex-col bg-[#F8F9FA] dark:bg-[#09090B] text-slate-900 dark:text-zinc-100">
      {/* Hidden multi-file picker (works on PC & iPhone Photos/Files) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            enqueueFilesForUpload(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {/* Top Navigation Bar (Clean 3-Zone Contract) */}
      <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-white/95 dark:bg-[#0D0D10]/95 backdrop-blur-md border-b border-slate-200 dark:border-white/10 flex items-center justify-between gap-4 sm:gap-8">
        {/* Zone 1: Brand Title + mobile menu */}
        <div className="flex items-center gap-2 shrink-0">
          {section === 'explorer' && (
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="폴더 목록 열기"
              className="md:hidden h-10 w-10 -ml-2 flex items-center justify-center rounded-lg text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-white/10"
            >
              <Menu className="h-5 w-5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSection('explorer');
              setSelectedFolderId('all');
            }}
            className="font-display text-sm sm:text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            MY PRIVATE CLOUD
          </button>
        </div>

        {/* Zone 2: Desktop single-line nav links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
          {navItems.map((nav) => {
            const active = section === nav.id;
            return (
              <button
                key={nav.id}
                type="button"
                onClick={() => setSection(nav.id)}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                  active
                    ? 'text-[#2563EB] dark:text-[#60A5FA] border-[#2563EB] dark:border-[#60A5FA]'
                    : 'text-slate-600 dark:text-zinc-400 border-transparent hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {nav.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Primary Upload Action & compact utilities */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="h-9 px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>업로드</span>
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? '다크 모드로 전환' : '라이트 모드로 전환'}
            className="h-9 w-9 flex items-center justify-center rounded-lg text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-white/10"
          >
            {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onLogout}
            aria-label="로그아웃"
            title="로그아웃"
            className="h-9 w-9 flex items-center justify-center rounded-lg text-slate-600 dark:text-zinc-300 hover:text-rose-600 hover:bg-rose-50 dark:hover:text-rose-400 dark:hover:bg-rose-500/10"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      {section === 'explorer' && (
        <div className="flex-1 flex min-h-0">
          {/* Desktop Sidebar Tree */}
          <aside className="hidden md:flex w-[264px] shrink-0 flex-col bg-white dark:bg-[#0D0D10] border-r border-slate-200 dark:border-white/10">
            <div className="flex-1 overflow-y-auto vault-scroll p-3">
              <FolderTree
                folders={folders}
                selectedFolderId={selectedFolderId}
                onSelectFolder={(id) => setSelectedFolderId(id)}
                onCreateSubfolder={(parentId) => setCreateFolderParentId(parentId)}
                onRenameFolder={(f) => setRenameFolderTarget(f)}
                onMoveFolder={(f) => setMoveFolderTarget(f)}
                onDeleteFolder={(f) => setDeleteFolderTarget(f)}
                onDropFilesOnFolder={handleDropFilesOnFolder}
                totalFileCount={storage?.totalFileCount ?? files.length}
              />
            </div>

            {/* Compact Storage Summary + Install button */}
            <div className="p-4 border-t border-slate-200 dark:border-white/10 space-y-3">
              <button
                type="button"
                onClick={() => setSection('storage')}
                className="w-full text-left space-y-1.5 group"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-700 dark:text-zinc-300 group-hover:text-[#2563EB]">
                    개인 저장소 용량
                  </span>
                  <span className="text-[11px] font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                    무제한
                  </span>
                </div>
                <div className="font-mono-tabular text-[11px] text-slate-500 dark:text-zinc-400">
                  {formatBytes(usedBytes, 1)} 사용 중 · 제한 없음
                </div>
              </button>

              {!pwa.isInstalled && (pwa.isInstallable || pwa.isIOS) && (
                <button
                  type="button"
                  onClick={() => (pwa.isInstallable ? void pwa.install() : setShowIosGuide(true))}
                  className="w-full h-9 rounded-lg border border-slate-200 dark:border-white/15 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-white/10 inline-flex items-center justify-center gap-1.5"
                >
                  <Smartphone className="h-3.5 w-3.5" />
                  <span>{pwa.isIOS ? '아이폰 홈 화면 추가' : '앱으로 설치'}</span>
                </button>
              )}

              <div className="text-[11px] text-slate-400 dark:text-zinc-500 truncate">
                관리자: {auth.username}
              </div>
            </div>
          </aside>

          {/* Mobile Sidebar Drawer */}
          {mobileSidebarOpen && (
            <div className="fixed inset-0 z-50 md:hidden flex">
              <div
                className="fixed inset-0 bg-black/50 backdrop-blur-sm"
                onClick={() => setMobileSidebarOpen(false)}
              />
              <div className="relative z-10 w-[290px] max-w-[82vw] bg-white dark:bg-[#0D0D10] h-full flex flex-col pt-safe pb-safe shadow-2xl">
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-white/10">
                  <span className="font-display text-sm font-bold">폴더 탐색기</span>
                  <button
                    type="button"
                    onClick={() => setMobileSidebarOpen(false)}
                    aria-label="닫기"
                    className="h-9 w-9 flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-white/10"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto vault-scroll p-3">
                  <FolderTree
                    folders={folders}
                    selectedFolderId={selectedFolderId}
                    onSelectFolder={(id) => {
                      setSelectedFolderId(id);
                      setMobileSidebarOpen(false);
                    }}
                    onCreateSubfolder={(parentId) => {
                      setMobileSidebarOpen(false);
                      setCreateFolderParentId(parentId);
                    }}
                    onRenameFolder={(f) => {
                      setMobileSidebarOpen(false);
                      setRenameFolderTarget(f);
                    }}
                    onMoveFolder={(f) => {
                      setMobileSidebarOpen(false);
                      setMoveFolderTarget(f);
                    }}
                    onDeleteFolder={(f) => {
                      setMobileSidebarOpen(false);
                      setDeleteFolderTarget(f);
                    }}
                    totalFileCount={storage?.totalFileCount ?? files.length}
                  />
                </div>
                {!pwa.isInstalled && (
                  <div className="p-4 border-t border-slate-200 dark:border-white/10">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileSidebarOpen(false);
                        if (pwa.isInstallable) void pwa.install();
                        else setShowIosGuide(true);
                      }}
                      className="w-full h-10 rounded-xl bg-slate-100 dark:bg-white/10 text-xs font-medium inline-flex items-center justify-center gap-1.5"
                    >
                      <Smartphone className="h-4 w-4" />
                      <span>아이폰 홈 화면에 추가</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Main Explorer Pane with Drag-and-Drop Upload */}
          <main
            className="flex-1 min-w-0 relative px-4 sm:px-6 lg:px-8 py-5 pb-24 md:pb-10 overflow-y-auto vault-scroll"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault();
                setIsDraggingOverPane(true);
              }
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setIsDraggingOverPane(false);
            }}
            onDrop={(e) => {
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                e.preventDefault();
                setIsDraggingOverPane(false);
                enqueueFilesForUpload(e.dataTransfer.files);
              }
            }}
          >
            {isDraggingOverPane && (
              <div className="fixed inset-4 md:left-[280px] z-40 rounded-2xl border-2 border-dashed border-[#2563EB] bg-[#2563EB]/10 backdrop-blur-[2px] flex items-center justify-center pointer-events-none">
                <div className="rounded-xl bg-white dark:bg-[#141417] border border-[#2563EB]/40 px-6 py-4 shadow-xl text-center">
                  <Upload className="h-7 w-7 text-[#2563EB] mx-auto mb-2" />
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                    여기에 놓아 원본 업로드
                  </div>
                  <div className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                    여러 파일 및 대용량 파일 동시 지원
                  </div>
                </div>
              </div>
            )}

            <div className="max-w-7xl mx-auto space-y-5">
              {/* Breadcrumb & Folder Action Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setSelectedFolderId('all')}
                    className={`text-sm sm:text-base font-semibold tracking-tight whitespace-nowrap ${
                      selectedFolderId === 'all'
                        ? 'text-slate-900 dark:text-white'
                        : 'text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white'
                    }`}
                  >
                    내 미디어 보관함
                  </button>
                  {breadcrumbs.map((b, idx) => (
                    <span key={b.id} className="inline-flex items-center gap-1.5 min-w-0">
                      <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                      <button
                        type="button"
                        onClick={() => setSelectedFolderId(b.id)}
                        className={`text-sm sm:text-base tracking-tight truncate max-w-[180px] ${
                          idx === breadcrumbs.length - 1
                            ? 'font-semibold text-slate-900 dark:text-white'
                            : 'text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white'
                        }`}
                      >
                        {b.name}
                      </button>
                    </span>
                  ))}
                  <span className="text-xs text-slate-400 dark:text-zinc-500 font-mono-tabular ml-1">
                    {files.length}개 파일
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setCreateFolderParentId(selectedFolderId === 'all' ? null : selectedFolderId)}
                    className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#141417] hover:bg-slate-50 dark:hover:bg-white/10 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    <span>새 폴더</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#141417] hover:bg-slate-50 dark:hover:bg-white/10 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>파일 추가</span>
                  </button>
                </div>
              </div>

              {/* Search, Filter Tabs, Sort & View Controls */}
              <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                <div className="relative flex-1 max-w-md">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="현재 폴더 내 파일 이름 검색..."
                    className="w-full h-10 pl-9 pr-3 rounded-xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/12 text-sm placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/15"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
                  {/* Type Filter Segmented Control */}
                  <div className="inline-flex items-center p-1 rounded-xl bg-slate-200/70 dark:bg-white/[0.06]">
                    {(
                      [
                        ['all', '전체'],
                        ['image', '사진'],
                        ['video', '동영상'],
                        ['other', '기타'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setTypeFilter(key)}
                        className={`px-3 h-8 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                          typeFilter === key
                            ? 'bg-white dark:bg-[#1F2127] text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {/* Sort */}
                  <select
                    aria-label="정렬 기준"
                    value={sort}
                    onChange={(e) => setSort(e.target.value as SortOption)}
                    className="h-10 px-3 rounded-xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/12 text-xs font-medium focus:outline-none focus:border-[#2563EB]"
                  >
                    <option value="date_desc">최신순</option>
                    <option value="date_asc">오래된순</option>
                    <option value="name_asc">이름순 (가나다)</option>
                    <option value="name_desc">이름 역순</option>
                    <option value="size_desc">용량 큰순</option>
                  </select>

                  {/* View Mode */}
                  <div className="inline-flex items-center p-1 rounded-xl bg-slate-200/70 dark:bg-white/[0.06]">
                    <button
                      type="button"
                      onClick={() => setViewMode('grid')}
                      aria-label="격자 보기"
                      className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors ${
                        viewMode === 'grid'
                          ? 'bg-white dark:bg-[#1F2127] text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-500 dark:text-zinc-400'
                      }`}
                    >
                      <LayoutGrid className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('list')}
                      aria-label="목록 보기"
                      className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors ${
                        viewMode === 'list'
                          ? 'bg-white dark:bg-[#1F2127] text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-500 dark:text-zinc-400'
                      }`}
                    >
                      <List className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Bulk Selection Action Bar */}
              {selectedFileIds.size > 0 && (
                <div className="rounded-xl bg-[#2563EB]/10 dark:bg-[#3B82F6]/15 border border-[#2563EB]/25 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-semibold text-[#1D4ED8] dark:text-[#93C5FD]">
                    {selectedFileIds.size}개 파일 선택됨
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setMoveFilesTarget(files.filter((f) => selectedFileIds.has(f.id)))
                      }
                      className="h-8 px-3 rounded-lg bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/12 font-medium inline-flex items-center gap-1.5 hover:bg-slate-50"
                    >
                      <FolderInput className="h-3.5 w-3.5" />
                      <span>폴더 이동</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDeleteFilesTarget(files.filter((f) => selectedFileIds.has(f.id)))
                      }
                      className="h-8 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-medium inline-flex items-center gap-1.5"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>삭제</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedFileIds(new Set())}
                      className="h-8 px-2.5 text-slate-600 dark:text-zinc-300 hover:underline"
                    >
                      선택 해제
                    </button>
                  </div>
                </div>
              )}

              {/* Child Folder Cards */}
              {visibleChildFolders.length > 0 && !search.trim() && (
                <section className="space-y-2.5">
                  <div className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                    {selectedFolderId === 'all' ? '보관함 폴더' : '하위 폴더'}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
                    {visibleChildFolders.map((folder) => (
                      <div
                        key={folder.id}
                        onClick={() => setSelectedFolderId(folder.id)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const raw = e.dataTransfer.getData('application/x-mpc-files');
                          if (!raw) return;
                          try {
                            const ids = JSON.parse(raw) as string[];
                            if (Array.isArray(ids) && ids.length > 0) {
                              void handleDropFilesOnFolder(ids, folder.id);
                            }
                          } catch {
                            // ignore
                          }
                        }}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedFolderId(folder.id);
                          }
                        }}
                        className="group rounded-xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 hover:border-[#2563EB]/50 dark:hover:border-[#3B82F6]/50 p-3.5 text-left transition-colors cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <Folder className="h-7 w-7 text-[#2563EB]/85 dark:text-[#60A5FA]/85 shrink-0" strokeWidth={1.6} />
                          <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-zinc-500">
                            {folder.itemCount}
                          </span>
                        </div>
                        <div className="mt-2.5 text-[13px] font-semibold text-slate-900 dark:text-white truncate">
                          {folder.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                          {folder.description || formatBytes(folder.totalSize, 1)}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Media Files Section */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                    파일 ({files.length})
                  </span>
                  {selectedFolderId === 'f-videos' && (
                    <span className="text-[11px] text-slate-400 dark:text-zinc-500">
                      MKV·AVI·HEVC·MOV·MP4 등 자동 호환 스트리밍 지원
                    </span>
                  )}
                </div>

                {loading ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {[1, 2, 3, 4].map((n) => (
                      <div
                        key={n}
                        className="rounded-xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 overflow-hidden animate-pulse"
                      >
                        <div className="aspect-[4/3] bg-slate-100 dark:bg-white/[0.06]" />
                        <div className="p-3 space-y-2">
                          <div className="h-3.5 w-2/3 rounded bg-slate-100 dark:bg-white/[0.06]" />
                          <div className="h-3 w-1/3 rounded bg-slate-100 dark:bg-white/[0.06]" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : files.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 dark:border-white/15 bg-white/60 dark:bg-[#141417]/60 px-6 py-14 text-center space-y-3">
                    <div className="mx-auto h-11 w-11 rounded-xl bg-slate-100 dark:bg-white/10 flex items-center justify-center text-slate-400">
                      {typeFilter === 'video' || selectedFolderId === 'f-videos' ? (
                        <Video className="h-5 w-5" />
                      ) : (
                        <ImageIcon className="h-5 w-5" />
                      )}
                    </div>
                    <div className="space-y-1">
                      <div className="text-sm font-semibold text-slate-800 dark:text-zinc-200">
                        {search.trim()
                          ? '검색 결과가 없습니다.'
                          : '이 폴더에는 아직 파일이 없습니다.'}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-zinc-400">
                        파일을 여기로 끌어다 놓거나 업로드 버튼으로 사진·동영상 원본을 추가해 보세요.
                        {selectedFolderId === 'f-videos' && ' (코덱 설치·다운로드 없이 PC·아이폰에서 바로 재생)'}
                      </p>
                    </div>
                    {!search.trim() && (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>파일 업로드</span>
                      </button>
                    )}
                  </div>
                ) : viewMode === 'grid' ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
                    {files.map((item) => {
                      const selected = selectedFileIds.has(item.id);
                      const menuOpen = activeFileMenuId === item.id;
                      const ext = getFileExtension(item.name);

                      return (
                        <div
                          key={item.id}
                          draggable
                          onDragStart={(e) => {
                            const ids = selected ? Array.from(selectedFileIds) : [item.id];
                            e.dataTransfer.setData('application/x-mpc-files', JSON.stringify(ids));
                          }}
                          className={`group relative rounded-xl bg-white dark:bg-[#141417] border overflow-visible transition-colors ${
                            selected
                              ? 'border-[#2563EB] ring-1 ring-[#2563EB]'
                              : 'border-slate-200 dark:border-white/10 hover:border-slate-300 dark:hover:border-white/20'
                          }`}
                        >
                          {/* Preview Thumbnail */}
                          <div
                            onClick={() => openMediaItem(item)}
                            className="relative aspect-[4/3] w-full rounded-t-xl overflow-hidden bg-slate-100 dark:bg-zinc-900 cursor-pointer flex items-center justify-center"
                          >
                            {item.kind === 'image' ? (
                              <img
                                src={getMediaRawUrl(item.id)}
                                alt={item.name}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                              />
                            ) : item.kind === 'video' ? (
                              <div className="relative h-full w-full bg-zinc-950 flex items-center justify-center">
                                {getMediaPosterUrl(item.id) && (
                                  <img
                                    src={getMediaPosterUrl(item.id)}
                                    alt={item.name}
                                    loading="lazy"
                                    referrerPolicy="no-referrer"
                                    onError={(e) => {
                                      e.currentTarget.style.display = 'none';
                                    }}
                                    className="h-full w-full object-cover opacity-85 transition-transform duration-200 group-hover:scale-[1.03]"
                                  />
                                )}
                                <div className="absolute inset-0 bg-black/25 flex items-center justify-center">
                                  <div className="h-11 w-11 rounded-full bg-black/65 border border-white/25 flex items-center justify-center text-white">
                                    <Play className="h-5 w-5 ml-0.5" />
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-col items-center gap-1.5 text-slate-400">
                                <FileIcon className="h-8 w-8" strokeWidth={1.5} />
                                {ext && <span className="font-mono-tabular text-[11px]">{ext}</span>}
                              </div>
                            )}

                            {/* Selection Checkbox */}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleFileSelection(item.id);
                              }}
                              aria-label={`${item.name} 선택`}
                              className={`absolute top-2 left-2 h-8 w-8 rounded-lg flex items-center justify-center transition-opacity ${
                                selected
                                  ? 'bg-[#2563EB] text-white opacity-100'
                                  : 'bg-black/45 text-white opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
                              }`}
                            >
                              {selected ? (
                                <CheckSquare className="h-4 w-4" />
                              ) : (
                                <Square className="h-4 w-4" />
                              )}
                            </button>
                          </div>

                          {/* Clean Unboxed Card Metadata */}
                          <div className="p-3 flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => openMediaItem(item)}
                              className="min-w-0 flex-1 text-left"
                            >
                              <div className="text-[13px] font-medium text-slate-900 dark:text-zinc-100 truncate">
                                {item.name}
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-400 font-mono-tabular flex items-center gap-1.5 truncate">
                                <span>{formatBytes(item.size, 1)}</span>
                                <span aria-hidden="true">·</span>
                                <span>{formatShortDate(item.createdAt)}</span>
                              </div>
                            </button>

                            <div className="relative shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveFileMenuId(menuOpen ? null : item.id);
                                }}
                                aria-label={`${item.name} 작업 메뉴`}
                                className="h-8 w-8 -mr-1 -mt-0.5 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-zinc-500 dark:hover:text-zinc-200 dark:hover:bg-white/10"
                              >
                                <MoreVertical className="h-4 w-4" />
                              </button>
                              {menuOpen && (
                                <FileContextMenu
                                  item={item}
                                  onClose={() => setActiveFileMenuId(null)}
                                  onOpen={() => openMediaItem(item)}
                                  onRename={() => setRenameFileTarget(item)}
                                  onMove={() => setMoveFilesTarget([item])}
                                  onInfo={() => setInfoFileTarget(item)}
                                  onDelete={() => setDeleteFilesTarget([item])}
                                />
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  /* High-Density Windows Explorer List View */
                  <div className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 overflow-visible">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-white/[0.03] border-b border-slate-200 dark:border-white/[0.08] text-slate-500 dark:text-zinc-400">
                          <tr>
                            <th className="w-10 py-2.5 pl-4" />
                            <th className="py-2.5 pr-4 font-medium">파일 이름</th>
                            <th className="hidden sm:table-cell py-2.5 px-4 font-medium whitespace-nowrap">종류</th>
                            <th className="py-2.5 px-4 font-medium whitespace-nowrap text-right">용량</th>
                            <th className="hidden md:table-cell py-2.5 px-4 font-medium whitespace-nowrap">날짜</th>
                            <th className="w-12 py-2.5 pr-3" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                          {files.map((item) => {
                            const selected = selectedFileIds.has(item.id);
                            const menuOpen = activeFileMenuId === item.id;
                            return (
                              <tr
                                key={item.id}
                                className={`hover:bg-slate-50 dark:hover:bg-white/[0.03] ${
                                  selected ? 'bg-[#2563EB]/5 dark:bg-[#3B82F6]/10' : ''
                                }`}
                              >
                                <td className="py-2 pl-4">
                                  <button
                                    type="button"
                                    onClick={() => toggleFileSelection(item.id)}
                                    aria-label={`${item.name} 선택`}
                                    className="text-slate-400 hover:text-[#2563EB]"
                                  >
                                    {selected ? (
                                      <CheckSquare className="h-4 w-4 text-[#2563EB]" />
                                    ) : (
                                      <Square className="h-4 w-4" />
                                    )}
                                  </button>
                                </td>
                                <td className="py-2.5 pr-4">
                                  <button
                                    type="button"
                                    onClick={() => openMediaItem(item)}
                                    className="flex items-center gap-2.5 text-left min-w-0 max-w-[260px] sm:max-w-md"
                                  >
                                    {item.kind === 'image' ? (
                                      <ImageIcon className="h-4 w-4 text-[#2563EB] shrink-0" />
                                    ) : item.kind === 'video' ? (
                                      <Video className="h-4 w-4 text-emerald-500 shrink-0" />
                                    ) : (
                                      <FileIcon className="h-4 w-4 text-slate-400 shrink-0" />
                                    )}
                                    <span className="font-medium text-slate-900 dark:text-zinc-100 truncate">
                                      {item.name}
                                    </span>
                                  </button>
                                </td>
                                <td className="hidden sm:table-cell py-2.5 px-4 text-slate-500 dark:text-zinc-400 whitespace-nowrap">
                                  {item.kind === 'image' ? '사진' : item.kind === 'video' ? '동영상' : '파일'}
                                </td>
                                <td className="py-2.5 px-4 font-mono-tabular text-right text-slate-600 dark:text-zinc-300 whitespace-nowrap">
                                  {formatBytes(item.size, 1)}
                                </td>
                                <td className="hidden md:table-cell py-2.5 px-4 font-mono-tabular text-slate-500 dark:text-zinc-400 whitespace-nowrap">
                                  {formatShortDate(item.createdAt)}
                                </td>
                                <td className="py-2 pr-3 text-right relative">
                                  <button
                                    type="button"
                                    onClick={() => setActiveFileMenuId(menuOpen ? null : item.id)}
                                    aria-label={`${item.name} 메뉴`}
                                    className="h-8 w-8 rounded-lg inline-flex items-center justify-center text-slate-400 hover:bg-slate-200/70 dark:hover:bg-white/10"
                                  >
                                    <MoreVertical className="h-4 w-4" />
                                  </button>
                                  {menuOpen && (
                                    <FileContextMenu
                                      item={item}
                                      onClose={() => setActiveFileMenuId(null)}
                                      onOpen={() => openMediaItem(item)}
                                      onRename={() => setRenameFileTarget(item)}
                                      onMove={() => setMoveFilesTarget([item])}
                                      onInfo={() => setInfoFileTarget(item)}
                                      onDelete={() => setDeleteFilesTarget([item])}
                                    />
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </section>
            </div>
          </main>
        </div>
      )}

      {section === 'storage' && (
        <main className="flex-1 overflow-y-auto vault-scroll pb-24 md:pb-10">
          <StorageView storage={storage} onRefreshStorage={loadFoldersAndStorage} />
        </main>
      )}

      {section === 'security' && (
        <main className="flex-1 overflow-y-auto vault-scroll pb-24 md:pb-10">
          <SecuritySettingsView auth={auth} onAuthUpdated={onAuthUpdated} />
        </main>
      )}

      {section === 'guide' && (
        <main className="flex-1 overflow-y-auto vault-scroll pb-24 md:pb-10">
          <SelfHostGuideView />
        </main>
      )}

      {/* Mobile Fixed Bottom Navigation (Thumb Zone) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 dark:bg-[#0D0D10]/95 backdrop-blur-md border-t border-slate-200 dark:border-white/10 pb-safe">
        <div className="grid grid-cols-4 h-14">
          {navItems.map((nav) => {
            const active = section === nav.id;
            return (
              <button
                key={nav.id}
                type="button"
                onClick={() => setSection(nav.id)}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] transition-colors ${
                  active
                    ? 'text-[#2563EB] dark:text-[#60A5FA]'
                    : 'text-slate-500 dark:text-zinc-400'
                }`}
              >
                {nav.icon}
                <span className="text-[10px] font-medium">{nav.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Upload Queue Floating Drawer */}
      <UploadQueueDrawer
        tasks={uploadTasks}
        pendingServerUploads={pendingServerUploads}
        onPause={handlePauseTask}
        onResume={handleResumeTask}
        onCancel={handleCancelTask}
        onRetry={handleResumeTask}
        onClearCompleted={() =>
          setUploadTasks((prev) => prev.filter((t) => t.status !== 'completed'))
        }
        onDiscardServerUpload={handleDiscardPendingServerUpload}
        onResumeServerUpload={handleResumePendingServerUpload}
      />

      {/* Toast Notification */}
      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-medium shadow-xl whitespace-nowrap">
          {toast}
        </div>
      )}

      {/* Modals */}
      {createFolderParentId !== undefined && (
        <CreateFolderModal
          folders={folders}
          defaultParentId={createFolderParentId}
          onSubmit={handleCreateFolder}
          onClose={() => setCreateFolderParentId(undefined)}
        />
      )}

      {renameFolderTarget && (
        <RenameModal
          title="폴더 이름 변경"
          initialName={renameFolderTarget.name}
          onSubmit={(nextName) => handleRenameFolder(renameFolderTarget, nextName)}
          onClose={() => setRenameFolderTarget(null)}
        />
      )}

      {moveFolderTarget && (
        <MoveModal
          title={`'${moveFolderTarget.name}' 폴더 이동`}
          folders={folders}
          allowRoot
          disabledIds={moveFolderDisabledIds}
          initialTargetId={moveFolderTarget.parentId}
          onSubmit={(targetId) => handleMoveFolder(moveFolderTarget, targetId)}
          onClose={() => setMoveFolderTarget(null)}
        />
      )}

      {deleteFolderTarget && (
        <ConfirmDeleteModal
          title="폴더 삭제"
          description={`'${deleteFolderTarget.name}' 폴더와 내부의 하위 폴더 및 파일 ${deleteFolderTarget.itemCount}개가 모두 영구 삭제됩니다. 계속할까요?`}
          confirmLabel="영구 삭제"
          onConfirm={() => handleDeleteFolder(deleteFolderTarget)}
          onClose={() => setDeleteFolderTarget(null)}
        />
      )}

      {renameFileTarget && (
        <RenameModal
          title="파일 이름 변경"
          initialName={renameFileTarget.name}
          onSubmit={(nextName) => handleRenameFile(renameFileTarget, nextName)}
          onClose={() => setRenameFileTarget(null)}
        />
      )}

      {moveFilesTarget && moveFilesTarget.length > 0 && (
        <MoveModal
          title={
            moveFilesTarget.length === 1
              ? `'${moveFilesTarget[0].name}' 이동`
              : `선택한 ${moveFilesTarget.length}개 파일 이동`
          }
          folders={folders}
          initialTargetId={folders.find((f) => f.id !== moveFilesTarget[0].folderId)?.id || null}
          onSubmit={async (targetId) => {
            if (targetId) await handleMoveFiles(moveFilesTarget, targetId);
          }}
          onClose={() => setMoveFilesTarget(null)}
        />
      )}

      {deleteFilesTarget && deleteFilesTarget.length > 0 && (
        <ConfirmDeleteModal
          title="파일 삭제"
          description={
            deleteFilesTarget.length === 1
              ? `'${deleteFilesTarget[0].name}' 원본 파일을 영구 삭제합니다.`
              : `선택한 ${deleteFilesTarget.length}개의 원본 파일을 영구 삭제합니다.`
          }
          confirmLabel="삭제"
          onConfirm={() => handleDeleteFiles(deleteFilesTarget)}
          onClose={() => setDeleteFilesTarget(null)}
        />
      )}

      {infoFileTarget && (
        <FileInfoModal
          file={infoFileTarget}
          folderName={folderMap.get(infoFileTarget.folderId)?.name || '내 미디어 보관함'}
          onClose={() => setInfoFileTarget(null)}
        />
      )}

      {showIosGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/12 p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold">아이폰 홈 화면에 추가</h3>
            <ol className="space-y-2 text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
              <li>1. Safari 하단의 <strong>공유</strong> 버튼을 누릅니다.</li>
              <li>2. <strong>홈 화면에 추가</strong>를 선택합니다.</li>
              <li>3. 전체 화면 개인 앱 아이콘으로 바로 접속할 수 있습니다.</li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="w-full h-10 rounded-xl bg-slate-100 dark:bg-white/10 text-sm font-medium"
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {/* Fullscreen Photo Viewer */}
      {photoViewerIndex !== null && imageFiles[photoViewerIndex] && (
        <PhotoViewer
          items={imageFiles}
          currentIndex={photoViewerIndex}
          onChangeIndex={(idx) => setPhotoViewerIndex(idx)}
          onClose={() => setPhotoViewerIndex(null)}
        />
      )}

      {/* Dedicated Video Player */}
      {videoViewerIndex !== null && videoFiles[videoViewerIndex] && (
        <VideoPlayerModal
          items={videoFiles}
          currentIndex={videoViewerIndex}
          onChangeIndex={(idx) => setVideoViewerIndex(idx)}
          onClose={() => setVideoViewerIndex(null)}
        />
      )}
    </div>
  );
}

interface FileContextMenuProps {
  item: MediaItem;
  onClose: () => void;
  onOpen: () => void;
  onRename: () => void;
  onMove: () => void;
  onInfo: () => void;
  onDelete: () => void;
}

function FileContextMenu({
  item,
  onClose,
  onOpen,
  onRename,
  onMove,
  onInfo,
  onDelete,
}: FileContextMenuProps) {
  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div
        className="absolute right-0 top-9 z-40 w-40 rounded-xl bg-white dark:bg-[#18181B] border border-slate-200 dark:border-white/12 shadow-xl py-1 text-xs text-left"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpen();
          }}
          className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-white/10"
        >
          {item.kind === 'video' ? <Play className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
          <span>{item.kind === 'video' ? '동영상 재생' : item.kind === 'image' ? '사진 감상' : '파일 열기'}</span>
        </button>
        <a
          href={getMediaDownloadUrl(item.id)}
          download={item.name}
          onClick={onClose}
          className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-white/10"
        >
          <Download className="h-3.5 w-3.5" />
          <span>원본 다운로드</span>
        </a>
        <button
          type="button"
          onClick={() => {
            onClose();
            onRename();
          }}
          className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-white/10"
        >
          <Pencil className="h-3.5 w-3.5" />
          <span>이름 변경</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            onMove();
          }}
          className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-white/10"
        >
          <FolderInput className="h-3.5 w-3.5" />
          <span>폴더 이동</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            onInfo();
          }}
          className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-white/10"
        >
          <Info className="h-3.5 w-3.5" />
          <span>상세 정보</span>
        </button>
        <div className="my-1 border-t border-slate-100 dark:border-white/10" />
        <button
          type="button"
          onClick={() => {
            onClose();
            onDelete();
          }}
          className="w-full px-3 py-2 flex items-center gap-2 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>삭제</span>
        </button>
      </div>
    </>
  );
}
