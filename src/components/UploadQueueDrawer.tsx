import { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  RotateCcw,
  Upload,
  X,
  AlertCircle,
} from 'lucide-react';
import type { PendingServerUpload, UploadTask } from '../types';
import { formatBytes } from '../utils/format';

interface UploadQueueDrawerProps {
  tasks: UploadTask[];
  pendingServerUploads: PendingServerUpload[];
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onClearCompleted: () => void;
  onDiscardServerUpload: (uploadId: string) => void;
  onResumeServerUpload: (pending: PendingServerUpload, file: File) => void;
}

export function UploadQueueDrawer({
  tasks,
  pendingServerUploads,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onClearCompleted,
  onDiscardServerUpload,
  onResumeServerUpload,
}: UploadQueueDrawerProps) {
  const [minimized, setMinimized] = useState(false);

  const visibleTasks = tasks.filter((t) => t.status !== 'cancelled');
  const totalCount = visibleTasks.length + pendingServerUploads.length;
  if (totalCount === 0) return null;

  const activeCount = visibleTasks.filter((t) => t.status === 'uploading' || t.status === 'queued').length;
  const completedCount = visibleTasks.filter((t) => t.status === 'completed').length;

  return (
    <div className="fixed bottom-16 md:bottom-4 right-3 left-3 md:left-auto md:w-[360px] z-40 rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/12 shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-4 py-3 bg-slate-50 dark:bg-white/[0.03] border-b border-slate-200 dark:border-white/10">
        <div className="flex items-center gap-2 min-w-0">
          <Upload className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
          <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
            {activeCount > 0
              ? `업로드 진행 중 (${activeCount}건)`
              : pendingServerUploads.length > 0
              ? `이어 올리기 대기 (${pendingServerUploads.length}건)`
              : `업로드 완료 (${completedCount}/${visibleTasks.length})`}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {completedCount > 0 && activeCount === 0 && (
            <button
              type="button"
              onClick={onClearCompleted}
              className="px-2 py-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-white rounded"
            >
              지우기
            </button>
          )}
          <button
            type="button"
            onClick={() => setMinimized((v) => !v)}
            aria-label={minimized ? '업로드 목록 펼치기' : '업로드 목록 접기'}
            className="h-7 w-7 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 dark:text-zinc-400 dark:hover:bg-white/10"
          >
            {minimized ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {!minimized && (
        <div className="max-h-72 overflow-y-auto vault-scroll divide-y divide-slate-100 dark:divide-white/[0.06]">
          {visibleTasks.map((task) => {
            const pct =
              task.fileSize === 0
                ? task.status === 'completed'
                  ? 100
                  : 0
                : Math.min(100, Math.round((task.uploadedBytes / task.fileSize) * 100));

            return (
              <div key={task.id} className="px-4 py-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-slate-900 dark:text-zinc-100 truncate">
                      {task.fileName}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 dark:text-zinc-400 font-mono-tabular">
                      <span>
                        {formatBytes(task.uploadedBytes)} / {formatBytes(task.fileSize)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{pct}%</span>
                      {task.status === 'uploading' && task.speedBps && task.speedBps > 0 ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatBytes(task.speedBps)}/s</span>
                        </>
                      ) : null}
                      {task.status === 'paused' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-600 dark:text-amber-400 font-sans">일시정지됨</span>
                        </>
                      )}
                      {task.status === 'completed' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-600 dark:text-emerald-400 font-sans">완료</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {task.status === 'uploading' && (
                      <button
                        type="button"
                        onClick={() => onPause(task.id)}
                        aria-label="업로드 일시정지"
                        className="h-8 w-8 flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-white/10"
                      >
                        <Pause className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {task.status === 'paused' && (
                      <button
                        type="button"
                        onClick={() => onResume(task.id)}
                        aria-label="업로드 이어 올리기"
                        className="h-8 w-8 flex items-center justify-center rounded-lg text-[#2563EB] hover:bg-blue-50 dark:text-[#60A5FA] dark:hover:bg-blue-500/10"
                      >
                        <Play className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {task.status === 'error' && (
                      <button
                        type="button"
                        onClick={() => onRetry(task.id)}
                        aria-label="업로드 재시도"
                        className="h-8 w-8 flex items-center justify-center rounded-lg text-[#2563EB] hover:bg-blue-50 dark:text-[#60A5FA] dark:hover:bg-blue-500/10"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {task.status === 'completed' ? (
                      <span className="h-8 w-8 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-4 w-4" />
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onCancel(task.id)}
                        aria-label="업로드 취소"
                        className="h-8 w-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:text-zinc-500 dark:hover:text-rose-400 dark:hover:bg-rose-500/10"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {task.status === 'error' && task.errorMessage && (
                  <div className="flex items-center gap-1.5 text-[11px] text-rose-600 dark:text-rose-400">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{task.errorMessage}</span>
                  </div>
                )}

                <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-white/10 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      task.status === 'completed'
                        ? 'bg-emerald-500'
                        : task.status === 'error'
                        ? 'bg-rose-500'
                        : task.status === 'paused'
                        ? 'bg-amber-500'
                        : 'bg-[#2563EB]'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}

          {pendingServerUploads.map((pending) => {
            const pct = pending.fileSize
              ? Math.round((pending.receivedBytes / pending.fileSize) * 100)
              : 0;
            return (
              <div key={pending.uploadId} className="px-4 py-3 space-y-2 bg-amber-50/40 dark:bg-amber-500/5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-zinc-100 truncate">
                      {pending.fileName}
                    </div>
                    <div className="text-[11px] text-amber-700 dark:text-amber-300 font-mono-tabular">
                      중단됨 · {formatBytes(pending.receivedBytes)} / {formatBytes(pending.fileSize)} ({pct}%)
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDiscardServerUpload(pending.uploadId)}
                    aria-label="중단된 업로드 삭제"
                    className="h-7 w-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2563EB] text-white text-[11px] font-medium cursor-pointer hover:bg-[#1D4ED8] transition-colors">
                  <Play className="h-3 w-3" />
                  <span>파일 선택해 이어 올리기</span>
                  <input
                    type="file"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) onResumeServerUpload(pending, file);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
