import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  MoreHorizontal,
  Pencil,
  Trash2,
  FolderInput,
} from 'lucide-react';
import type { FolderItem } from '../types';

interface FolderTreeProps {
  folders: FolderItem[];
  selectedFolderId: string;
  onSelectFolder: (folderId: string) => void;
  onCreateSubfolder: (parentId: string | null) => void;
  onRenameFolder: (folder: FolderItem) => void;
  onMoveFolder: (folder: FolderItem) => void;
  onDeleteFolder: (folder: FolderItem) => void;
  onDropFilesOnFolder?: (fileIds: string[], targetFolderId: string) => void;
  totalFileCount: number;
}

export function FolderTree({
  folders,
  selectedFolderId,
  onSelectFolder,
  onCreateSubfolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onDropFilesOnFolder,
  totalFileCount,
}: FolderTreeProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [menuFolderId, setMenuFolderId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderNode = (folder: FolderItem, depth: number) => {
    const children = folders
      .filter((f) => f.parentId === folder.id)
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const hasChildren = children.length > 0;
    const isExpanded = expandedIds.has(folder.id);
    const isActive = selectedFolderId === folder.id;
    const isDragOver = dragOverId === folder.id;
    const menuOpen = menuFolderId === folder.id;

    return (
      <div key={folder.id}>
        <div
          className={`group relative flex items-center gap-1 rounded-lg pr-1 min-h-[38px] transition-colors ${
            isDragOver
              ? 'bg-[#2563EB]/15 ring-1 ring-[#2563EB]'
              : isActive
              ? 'bg-[#2563EB]/10 text-[#1D4ED8] dark:bg-[#3B82F6]/15 dark:text-[#93C5FD]'
              : 'text-slate-700 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-white/[0.06]'
          }`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          onDragOver={(e) => {
            if (!onDropFilesOnFolder) return;
            e.preventDefault();
            setDragOverId(folder.id);
          }}
          onDragLeave={() => {
            if (dragOverId === folder.id) setDragOverId(null);
          }}
          onDrop={(e) => {
            if (!onDropFilesOnFolder) return;
            e.preventDefault();
            setDragOverId(null);
            const raw = e.dataTransfer.getData('application/x-mpc-files');
            if (!raw) return;
            try {
              const ids = JSON.parse(raw) as string[];
              if (Array.isArray(ids) && ids.length > 0) {
                onDropFilesOnFolder(ids, folder.id);
              }
            } catch {
              // ignore invalid payload
            }
          }}
        >
          <button
            type="button"
            onClick={() => (hasChildren ? toggleExpand(folder.id) : onSelectFolder(folder.id))}
            aria-label={hasChildren ? (isExpanded ? '하위 폴더 접기' : '하위 폴더 펼치기') : folder.name}
            className={`h-6 w-5 flex items-center justify-center shrink-0 rounded text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-200 ${
              hasChildren ? '' : 'opacity-0 pointer-events-none'
            }`}
          >
            {isExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectFolder(folder.id)}
            className="flex-1 min-w-0 flex items-center gap-2 py-1.5 text-left"
          >
            {isActive ? (
              <FolderOpen className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
            ) : (
              <Folder className="h-4 w-4 text-slate-400 dark:text-zinc-500 shrink-0" />
            )}
            <span className={`text-[13px] truncate ${isActive ? 'font-semibold' : 'font-medium'}`}>
              {folder.name}
            </span>
          </button>

          <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-zinc-500 px-1 shrink-0 group-hover:hidden">
            {folder.itemCount}
          </span>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setMenuFolderId(menuOpen ? null : folder.id);
            }}
            aria-label={`${folder.name} 폴더 메뉴`}
            className={`h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 dark:text-zinc-400 dark:hover:bg-white/10 shrink-0 ${
              menuOpen ? 'flex' : 'hidden group-hover:flex'
            }`}
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>

          {menuOpen && (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => setMenuFolderId(null)}
              />
              <div className="absolute right-1 top-9 z-40 w-40 rounded-xl bg-white dark:bg-[#18181B] border border-slate-200 dark:border-white/12 shadow-lg py-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setMenuFolderId(null);
                    setExpandedIds((prev) => new Set(prev).add(folder.id));
                    onCreateSubfolder(folder.id);
                  }}
                  className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-white/10 text-left"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  <span>하위 폴더 생성</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuFolderId(null);
                    onRenameFolder(folder);
                  }}
                  className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-white/10 text-left"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>이름 변경</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuFolderId(null);
                    onMoveFolder(folder);
                  }}
                  className="w-full px-3 py-2 flex items-center gap-2 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-white/10 text-left"
                >
                  <FolderInput className="h-3.5 w-3.5" />
                  <span>폴더 이동</span>
                </button>
                <div className="my-1 border-t border-slate-100 dark:border-white/10" />
                <button
                  type="button"
                  onClick={() => {
                    setMenuFolderId(null);
                    onDeleteFolder(folder);
                  }}
                  className="w-full px-3 py-2 flex items-center gap-2 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 text-left"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>폴더 삭제</span>
                </button>
              </div>
            </>
          )}
        </div>

        {hasChildren && isExpanded && (
          <div className="mt-0.5 space-y-0.5">
            {children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const rootFolders = folders
    .filter((f) => f.parentId === null)
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));

  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => onSelectFolder('all')}
        className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 min-h-[40px] text-left transition-colors ${
          selectedFolderId === 'all'
            ? 'bg-[#2563EB]/10 text-[#1D4ED8] dark:bg-[#3B82F6]/15 dark:text-[#93C5FD]'
            : 'text-slate-700 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-white/[0.06]'
        }`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <HardDrive
            className={`h-4 w-4 shrink-0 ${
              selectedFolderId === 'all' ? 'text-[#2563EB] dark:text-[#60A5FA]' : 'text-slate-400 dark:text-zinc-500'
            }`}
          />
          <span className={`text-[13px] truncate ${selectedFolderId === 'all' ? 'font-semibold' : 'font-medium'}`}>
            내 미디어 보관함
          </span>
        </span>
        <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-zinc-500">
          {totalFileCount}
        </span>
      </button>

      <div className="pt-2 pb-1 px-3 flex items-center justify-between">
        <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
          폴더 목록
        </span>
        <button
          type="button"
          onClick={() => onCreateSubfolder(null)}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline whitespace-nowrap shrink-0"
        >
          <FolderPlus className="h-3.5 w-3.5" />
          <span>새 폴더</span>
        </button>
      </div>

      <div className="space-y-0.5">
        {rootFolders.map((folder) => renderNode(folder, 0))}
      </div>
    </div>
  );
}
