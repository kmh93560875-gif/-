import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Folder, HardDrive, X } from 'lucide-react';
import type { FolderItem, MediaItem } from '../types';
import { formatBytes, formatDate } from '../utils/format';

interface BaseModalProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

function ModalShell({ title, onClose, children }: BaseModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/12 shadow-2xl p-6 pb-safe text-slate-900 dark:text-zinc-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 mb-5">
          <h3 className="text-base font-semibold tracking-tight">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="h-9 w-9 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

interface CreateFolderModalProps {
  folders: FolderItem[];
  defaultParentId: string | null;
  onSubmit: (name: string, parentId: string | null, description: string) => Promise<void>;
  onClose: () => void;
}

export function CreateFolderModal({
  folders,
  defaultParentId,
  onSubmit,
  onClose,
}: CreateFolderModalProps) {
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState<string>(defaultParentId || '');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('폴더 이름을 입력해 주세요.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(name.trim(), parentId || null, description.trim());
      onClose();
    } catch (err) {
      setError((err as Error).message || '폴더 생성에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="새 폴더 만들기" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
            폴더 이름
          </label>
          <input
            autoFocus
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: 2026 제주 여행"
            className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/20"
          />
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
            상위 폴더 위치
          </label>
          <select
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
            className="w-full h-11 px-3 rounded-xl bg-slate-50 dark:bg-[#1c1c21] border border-slate-200 dark:border-white/12 focus:outline-none focus:border-[#2563EB]"
          >
            <option value="">최상위 (내 미디어 보관함)</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
            메모 (선택)
          </label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="예: 여행 사진 및 영상"
            className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 focus:outline-none focus:border-[#2563EB]"
          />
        </div>

        {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-4 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-white/10"
          >
            취소
          </button>
          <button
            type="submit"
            disabled={busy}
            className="h-10 px-5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold disabled:opacity-50"
          >
            {busy ? '생성 중...' : '폴더 생성'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

interface RenameModalProps {
  title: string;
  initialName: string;
  onSubmit: (nextName: string) => Promise<void>;
  onClose: () => void;
}

export function RenameModal({ title, initialName, onSubmit, onClose }: RenameModalProps) {
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('새 이름을 입력해 주세요.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(name.trim());
      onClose();
    } catch (err) {
      setError((err as Error).message || '이름 변경에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title={title} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
            새 이름
          </label>
          <input
            autoFocus
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/20"
          />
        </div>
        {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-4 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-white/10"
          >
            취소
          </button>
          <button
            type="submit"
            disabled={busy}
            className="h-10 px-5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold disabled:opacity-50"
          >
            {busy ? '저장 중...' : '변경 저장'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

interface MoveModalProps {
  title: string;
  folders: FolderItem[];
  allowRoot?: boolean;
  disabledIds?: Set<string>;
  initialTargetId?: string | null;
  onSubmit: (targetFolderId: string | null) => Promise<void>;
  onClose: () => void;
}

export function MoveModal({
  title,
  folders,
  allowRoot = false,
  disabledIds = new Set(),
  initialTargetId = null,
  onSubmit,
  onClose,
}: MoveModalProps) {
  const [selectedId, setSelectedId] = useState<string | null>(initialTargetId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleMove = async () => {
    if (!allowRoot && !selectedId) {
      setError('이동할 대상 폴더를 선택해 주세요.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(selectedId);
      onClose();
    } catch (err) {
      setError((err as Error).message || '이동에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title={title} onClose={onClose}>
      <div className="space-y-4">
        <div className="max-h-64 overflow-y-auto vault-scroll rounded-xl border border-slate-200 dark:border-white/12 divide-y divide-slate-100 dark:divide-white/[0.06]">
          {allowRoot && (
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className={`w-full px-3.5 py-2.5 flex items-center gap-2.5 text-left text-sm transition-colors ${
                selectedId === null
                  ? 'bg-[#2563EB]/10 text-[#1D4ED8] dark:bg-[#3B82F6]/15 dark:text-[#93C5FD] font-semibold'
                  : 'hover:bg-slate-50 dark:hover:bg-white/[0.05]'
              }`}
            >
              <HardDrive className="h-4 w-4 shrink-0" />
              <span>최상위 (내 미디어 보관함)</span>
            </button>
          )}
          {folders.map((folder) => {
            const disabled = disabledIds.has(folder.id);
            const active = selectedId === folder.id;
            return (
              <button
                key={folder.id}
                type="button"
                disabled={disabled}
                onClick={() => setSelectedId(folder.id)}
                className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                  active
                    ? 'bg-[#2563EB]/10 text-[#1D4ED8] dark:bg-[#3B82F6]/15 dark:text-[#93C5FD] font-semibold'
                    : 'hover:bg-slate-50 dark:hover:bg-white/[0.05]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Folder className="h-4 w-4 shrink-0" />
                  <span className="truncate">{folder.name}</span>
                </span>
                <span className="font-mono-tabular text-[11px] text-slate-400">
                  {folder.itemCount}
                </span>
              </button>
            );
          })}
        </div>

        {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-4 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-white/10"
          >
            취소
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleMove}
            className="h-10 px-5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold disabled:opacity-50"
          >
            {busy ? '이동 중...' : '여기로 이동'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

interface ConfirmDeleteModalProps {
  title: string;
  description: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmDeleteModal({
  title,
  description,
  confirmLabel = '삭제',
  onConfirm,
  onClose,
}: ConfirmDeleteModalProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError((err as Error).message || '삭제에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title={title} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-zinc-300 leading-relaxed">{description}</p>
        {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-4 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-white/10"
          >
            취소
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleConfirm}
            className="h-10 px-5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold disabled:opacity-50"
          >
            {busy ? '삭제 중...' : confirmLabel}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

interface FileInfoModalProps {
  file: MediaItem;
  folderName: string;
  onClose: () => void;
}

export function FileInfoModal({ file, folderName, onClose }: FileInfoModalProps) {
  const rows = [
    { label: '파일 이름', value: file.name },
    { label: '원본 파일명', value: file.originalName },
    { label: '보관 폴더', value: folderName },
    { label: '파일 종류', value: file.kind === 'image' ? '사진 (원본)' : file.kind === 'video' ? '동영상 (원본)' : '일반 파일' },
    { label: 'MIME 형식', value: file.mimeType },
    { label: '파일 용량', value: formatBytes(file.size, 2), mono: true },
    { label: '업로드 일시', value: formatDate(file.createdAt), mono: true },
    { label: '최근 수정', value: formatDate(file.updatedAt), mono: true },
  ];

  return (
    <ModalShell title="파일 상세 정보" onClose={onClose}>
      <div className="divide-y divide-slate-100 dark:divide-white/[0.08] text-sm">
        {rows.map((row) => (
          <div key={row.label} className="py-2.5 flex items-start justify-between gap-4">
            <span className="text-xs text-slate-500 dark:text-zinc-400 shrink-0">{row.label}</span>
            <span
              className={`text-xs text-right break-all text-slate-900 dark:text-zinc-100 ${
                row.mono ? 'font-mono-tabular' : ''
              }`}
            >
              {row.value}
            </span>
          </div>
        ))}
      </div>
      <div className="pt-5">
        <button
          type="button"
          onClick={onClose}
          className="w-full h-10 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/10 dark:hover:bg-white/15 text-sm font-medium"
        >
          닫기
        </button>
      </div>
    </ModalShell>
  );
}
