import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  Minimize2,
  RotateCcw,
  Scan,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { MediaItem } from '../types';
import { getMediaDownloadUrl, getMediaRawUrl } from '../utils/api';
import { formatBytes, formatDate } from '../utils/format';

interface PhotoViewerProps {
  items: MediaItem[];
  currentIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
}

interface Point {
  x: number;
  y: number;
}

export function PhotoViewer({
  items,
  currentIndex,
  onChangeIndex,
  onClose,
}: PhotoViewerProps) {
  const item = items[currentIndex];
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const [scale, setScale] = useState(1);
  const [translate, setTranslate] = useState<Point>({ x: 0, y: 0 });
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fitModeLabel, setFitModeLabel] = useState<'화면에 맞춤' | '원본 크기' | '확대/축소'>('화면에 맞춤');
  const [loadError, setLoadError] = useState(false);
  const [dragging, setDragging] = useState(false);

  const pointersRef = useRef<Map<number, Point>>(new Map());
  const dragStartRef = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const pinchStartRef = useRef<{ dist: number; scale: number; midX: number; midY: number; tx: number; ty: number } | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTapRef = useRef<number>(0);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const r = stage.getBoundingClientRect();
      setStageSize({ w: r.width, h: r.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  // Exact fitted dimensions so zooming sizes the actual decoded raster instead of stretching a shrunk GPU texture
  const fitSize = (() => {
    if (!naturalSize.w || !naturalSize.h || !stageSize.w || !stageSize.h) {
      return null;
    }
    const ratio = Math.min(stageSize.w / naturalSize.w, stageSize.h / naturalSize.h, 1);
    return {
      w: naturalSize.w * ratio,
      h: naturalSize.h * ratio,
      fitRatio: ratio,
    };
  })();

  const resetToFit = useCallback(() => {
    setScale(1);
    setTranslate({ x: 0, y: 0 });
    setFitModeLabel('화면에 맞춤');
  }, []);

  const setOriginalPixelSize = useCallback(() => {
    if (!naturalSize.w || !naturalSize.h || !stageSize.w || !stageSize.h) return;
    const ratio = Math.min(stageSize.w / naturalSize.w, stageSize.h / naturalSize.h, 1);
    const targetScale = ratio > 0 ? Math.max(1, 1 / ratio) : 1;
    setScale(Math.min(10, targetScale));
    setTranslate({ x: 0, y: 0 });
    setFitModeLabel('원본 크기');
  }, [naturalSize, stageSize]);

  const zoomBy = useCallback((factor: number, originX?: number, originY?: number) => {
    setScale((prev) => {
      const next = Math.min(10, Math.max(0.5, prev * factor));
      if (next === prev) return prev;
      if (originX !== undefined && originY !== undefined && stageRef.current) {
        const rect = stageRef.current.getBoundingClientRect();
        const cx = originX - (rect.left + rect.width / 2);
        const cy = originY - (rect.top + rect.height / 2);
        const ratio = next / prev;
        setTranslate((t) => ({
          x: cx - (cx - t.x) * ratio,
          y: cy - (cy - t.y) * ratio,
        }));
      } else if (next <= 1) {
        setTranslate({ x: 0, y: 0 });
      }
      setFitModeLabel(Math.abs(next - 1) < 0.02 ? '화면에 맞춤' : '확대/축소');
      return next;
    });
  }, []);

  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < items.length - 1;

  useEffect(() => {
    resetToFit();
    setNaturalSize({ w: 0, h: 0 });
    setLoadError(false);
  }, [item?.id, resetToFit]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && hasPrev) onChangeIndex(currentIndex - 1);
      else if (e.key === 'ArrowRight' && hasNext) onChangeIndex(currentIndex + 1);
      else if (e.key === '+' || e.key === '=') zoomBy(1.25);
      else if (e.key === '-') zoomBy(0.8);
      else if (e.key === '0') resetToFit();
      else if (e.key === '1') setOriginalPixelSize();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentIndex, hasNext, hasPrev, onChangeIndex, onClose, resetToFit, setOriginalPixelSize, zoomBy]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      zoomBy(factor, e.clientX, e.clientY);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [zoomBy]);

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement && el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // iOS Safari fallback
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      const now = Date.now();
      if (e.pointerType === 'touch' && now - lastTapRef.current < 280) {
        if (scale > 1.1) resetToFit();
        else zoomBy(2.4, e.clientX, e.clientY);
        lastTapRef.current = 0;
        return;
      }
      lastTapRef.current = now;

      if (scale > 1.01) {
        dragStartRef.current = { x: e.clientX, y: e.clientY, tx: translate.x, ty: translate.y };
        setDragging(true);
      } else {
        swipeStartRef.current = { x: e.clientX, y: e.clientY };
      }
    } else if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStartRef.current = {
        dist: Math.max(10, dist),
        scale,
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
        tx: translate.x,
        ty: translate.y,
      };
      dragStartRef.current = null;
      swipeStartRef.current = null;
      setDragging(true);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const nextScale = Math.min(10, Math.max(0.5, pinchStartRef.current.scale * (dist / pinchStartRef.current.dist)));
      const dx = midX - pinchStartRef.current.midX;
      const dy = midY - pinchStartRef.current.midY;
      setScale(nextScale);
      setTranslate({
        x: pinchStartRef.current.tx + dx,
        y: pinchStartRef.current.ty + dy,
      });
      setFitModeLabel('확대/축소');
    } else if (pointersRef.current.size === 1 && dragStartRef.current) {
      setTranslate({
        x: dragStartRef.current.tx + (e.clientX - dragStartRef.current.x),
        y: dragStartRef.current.ty + (e.clientY - dragStartRef.current.y),
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchStartRef.current = null;
    if (pointersRef.current.size === 0) {
      if (swipeStartRef.current && scale <= 1.05) {
        const dx = e.clientX - swipeStartRef.current.x;
        const dy = e.clientY - swipeStartRef.current.y;
        if (Math.abs(dx) > 65 && Math.abs(dy) < 55) {
          if (dx < 0 && hasNext) onChangeIndex(currentIndex + 1);
          else if (dx > 0 && hasPrev) onChangeIndex(currentIndex - 1);
        }
      }
      swipeStartRef.current = null;
      dragStartRef.current = null;
      setDragging(false);
    }
  };

  if (!item) return null;

  const rawUrl = getMediaRawUrl(item.id);
  const downloadUrl = getMediaDownloadUrl(item.id);

  // Explicit native-resolution display width/height avoids browser blur from scaling downsampled textures
  const displayStyle: React.CSSProperties = fitSize
    ? {
        width: `${fitSize.w * scale}px`,
        height: `${fitSize.h * scale}px`,
        maxWidth: 'none',
        maxHeight: 'none',
        transform: `translate3d(${translate.x}px, ${translate.y}px, 0)`,
        transition: dragging ? 'none' : 'transform 120ms cubic-bezier(0.16, 1, 0.3, 1)',
        imageRendering: 'high-quality' as React.CSSProperties['imageRendering'],
      }
    : {
        transform: `translate3d(${translate.x}px, ${translate.y}px, 0)`,
      };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={`${item.name} 사진 감상`}
      className="fixed inset-0 z-50 bg-[#050505] text-white flex flex-col select-none"
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3 px-3 sm:px-5 py-3 pt-safe bg-gradient-to-b from-black/80 to-transparent z-20 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold truncate">{item.name}</div>
          <div className="text-[11px] text-zinc-400 font-mono-tabular flex items-center gap-1.5 truncate">
            <span>{currentIndex + 1} / {items.length}</span>
            <span aria-hidden="true">·</span>
            <span>{formatBytes(item.size, 1)}</span>
            {naturalSize.w > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{naturalSize.w}×{naturalSize.h} 원본</span>
              </>
            )}
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <span className="hidden sm:inline">{formatDate(item.createdAt)}</span>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <a
            href={downloadUrl}
            download={item.name}
            aria-label="원본 다운로드"
            className="h-10 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">원본 저장</span>
          </a>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? '전체 화면 종료' : '전체 화면'}
            className="h-10 w-10 rounded-lg hover:bg-white/15 flex items-center justify-center transition-colors"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="h-10 w-10 rounded-lg hover:bg-white/15 flex items-center justify-center transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Main High-Resolution Zoom/Pan Canvas */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={(e) => {
          if (scale > 1.1) resetToFit();
          else zoomBy(2.4, e.clientX, e.clientY);
        }}
        className={`relative flex-1 overflow-hidden flex items-center justify-center touch-none ${
          scale > 1.01 ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'
        }`}
      >
        {loadError ? (
          <div className="text-center space-y-2 p-6">
            <p className="text-sm text-zinc-300">브라우저에서 바로 표시할 수 없는 이미지 형식입니다.</p>
            <a
              href={downloadUrl}
              download={item.name}
              className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[#2563EB] text-white text-xs font-medium"
            >
              <Download className="h-4 w-4" />
              <span>원본 파일 다운로드</span>
            </a>
          </div>
        ) : (
          <img
            src={rawUrl}
            alt={item.name}
            decoding="sync"
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={(e) => {
              const target = e.currentTarget;
              setNaturalSize({ w: target.naturalWidth, h: target.naturalHeight });
            }}
            onError={() => setLoadError(true)}
            style={displayStyle}
            className={`shrink-0 object-contain pointer-events-none ${fitSize ? '' : 'max-h-full max-w-full'}`}
          />
        )}

        {hasPrev && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(currentIndex - 1);
            }}
            aria-label="이전 사진"
            className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 h-11 w-11 rounded-full bg-black/55 hover:bg-black/80 border border-white/15 flex items-center justify-center transition-colors z-10"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}
        {hasNext && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(currentIndex + 1);
            }}
            aria-label="다음 사진"
            className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 h-11 w-11 rounded-full bg-black/55 hover:bg-black/80 border border-white/15 flex items-center justify-center transition-colors z-10"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Bottom Zoom & Fit Controls */}
      <div className="flex flex-wrap items-center justify-center gap-2 px-3 py-3 pb-safe bg-gradient-to-t from-black/85 to-transparent z-20 shrink-0">
        <div className="inline-flex items-center gap-1 rounded-xl bg-zinc-900/90 border border-white/15 p-1">
          <button
            type="button"
            onClick={() => zoomBy(1 / 1.3)}
            aria-label="축소"
            className="h-9 w-9 rounded-lg hover:bg-white/10 flex items-center justify-center"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="font-mono-tabular text-xs min-w-[52px] text-center text-zinc-200">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => zoomBy(1.3)}
            aria-label="확대"
            className="h-9 w-9 rounded-lg hover:bg-white/10 flex items-center justify-center"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={setOriginalPixelSize}
          className={`h-11 px-3.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
            fitModeLabel === '원본 크기'
              ? 'bg-[#2563EB] border-[#2563EB] text-white'
              : 'bg-zinc-900/90 border-white/15 text-zinc-200 hover:bg-white/10'
          }`}
        >
          <Scan className="h-3.5 w-3.5" />
          <span>원본 크기 보기</span>
        </button>

        <button
          type="button"
          onClick={resetToFit}
          className={`h-11 px-3.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
            fitModeLabel === '화면에 맞춤'
              ? 'bg-white/15 border-white/30 text-white'
              : 'bg-zinc-900/90 border-white/15 text-zinc-200 hover:bg-white/10'
          }`}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>화면에 맞추기</span>
        </button>
      </div>
    </div>
  );
}
