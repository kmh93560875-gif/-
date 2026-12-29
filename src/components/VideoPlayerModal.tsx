import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Gauge,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { MediaItem, TranscodeStatus } from '../types';
import {
  apiFetch,
  getMediaDownloadUrl,
  getMediaHlsUrl,
  getMediaRawUrl,
  getMediaStreamUrl,
  getMediaTranscodeStreamUrl,
} from '../utils/api';
import { formatBytes, formatDuration } from '../utils/format';

interface VideoPlayerModalProps {
  items: MediaItem[];
  currentIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
}

const SPEED_PRESETS = [0.5, 1, 1.25, 1.5, 2];

interface Point {
  x: number;
  y: number;
}

type PlaybackMode = 'loading' | 'stream' | 'transcode' | 'hls' | 'raw';

// Piecewise mapping for intuitive 1~150 speed scale:
// 1 -> 0.10x (매우 느리게), 100 -> 1.00x (기본속도), 150 -> 3.00x (매우 빠르게)
function speedStepToRate(step: number): number {
  const clamped = Math.min(150, Math.max(1, Math.round(step)));
  if (clamped <= 100) {
    return Number((0.1 + ((clamped - 1) / 99) * 0.9).toFixed(2));
  }
  return Number((1.0 + ((clamped - 100) / 50) * 2.0).toFixed(2));
}

function rateToSpeedStep(rate: number): number {
  if (rate <= 1.0) {
    const raw = 1 + ((Math.max(0.1, rate) - 0.1) / 0.9) * 99;
    return Math.min(100, Math.max(1, Math.round(raw)));
  }
  const raw = 100 + ((Math.min(3.0, rate) - 1.0) / 2.0) * 50;
  return Math.min(150, Math.max(100, Math.round(raw)));
}

function getSpeedFeelLabel(step: number): string {
  if (step <= 25) return '매우 느리게';
  if (step <= 75) return '느리게';
  if (step <= 105) return '기본속도';
  if (step <= 130) return '빠르게';
  return '매우 빠르게';
}

function detectAppleHlsSupport(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) return true;
  const testVideo = document.createElement('video');
  const canHls = testVideo.canPlayType('application/vnd.apple.mpegurl');
  const isSafari = /Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua);
  return isSafari && canHls !== '';
}

function applyVideoPitchPreservation(video: HTMLVideoElement | null): void {
  if (!video) return;
  const v = video as HTMLVideoElement & {
    preservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  if ('preservesPitch' in v) v.preservesPitch = true;
  if ('mozPreservesPitch' in v) v.mozPreservesPitch = true;
  if ('webkitPreservesPitch' in v) v.webkitPreservesPitch = true;
}

export function VideoPlayerModal({
  items,
  currentIndex,
  onChangeIndex,
  onClose,
}: VideoPlayerModalProps) {
  const item = items[currentIndex];
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const isAppleHls = useMemo(() => detectAppleHlsSupport(), []);

  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('loading');
  const [liveSeekOffset, setLiveSeekOffset] = useState(0);
  const [transcodeInfo, setTranscodeInfo] = useState<TranscodeStatus | null>(null);
  const [forceFallbackTried, setForceFallbackTried] = useState(false);

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);

  // Speed presets + 1~150 custom scale
  const [playbackRate, setPlaybackRate] = useState(1);
  const [speedStep, setSpeedStep] = useState(100);
  const [speedStepInput, setSpeedStepInput] = useState('100');
  const [speedPanelOpen, setSpeedPanelOpen] = useState(false);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fatalError, setFatalError] = useState<string | null>(null);

  // Double-tap 10s skip feedback badge
  const [skipFeedback, setSkipFeedback] = useState<{ side: 'left' | 'right'; totalSec: number; key: number } | null>(null);
  const skipAccumRef = useRef<{ side: 'left' | 'right' | null; total: number; timer: number | null }>({
    side: null,
    total: 0,
    timer: null,
  });
  const lastTapRef = useRef<{ time: number; side: 'left' | 'center' | 'right' }>({
    time: 0,
    side: 'center',
  });
  const singleTapTimerRef = useRef<number | null>(null);

  // Crisp high-res Zoom & Pan state
  const [scale, setScale] = useState(1);
  const [translate, setTranslate] = useState<Point>({ x: 0, y: 0 });
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [videoNaturalSize, setVideoNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [dragging, setDragging] = useState(false);

  const pointersRef = useRef<Map<number, Point>>(new Map());
  const dragStartRef = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const pinchStartRef = useRef<{ dist: number; scale: number; midX: number; midY: number; tx: number; ty: number } | null>(null);
  const movedDuringPointerRef = useRef(false);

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

  // Compute exact fitted frame dimensions so zooming renders crisp native video pixels
  const fitSize = useMemo(() => {
    const w = videoNaturalSize.w || transcodeInfo?.width || 0;
    const h = videoNaturalSize.h || transcodeInfo?.height || 0;
    if (!w || !h || !stageSize.w || !stageSize.h) return null;
    const ratio = Math.min(stageSize.w / w, stageSize.h / h);
    return { w: w * ratio, h: h * ratio };
  }, [videoNaturalSize, transcodeInfo?.width, transcodeInfo?.height, stageSize]);

  const resetZoom = useCallback(() => {
    setScale(1);
    setTranslate({ x: 0, y: 0 });
  }, []);

  const applyRate = useCallback((rate: number, syncedStep?: number) => {
    const clamped = Math.min(4, Math.max(0.1, Number(rate.toFixed(2))));
    if (!Number.isFinite(clamped)) return;
    const step = syncedStep ?? rateToSpeedStep(clamped);
    setPlaybackRate(clamped);
    setSpeedStep(step);
    setSpeedStepInput(String(step));
    if (videoRef.current) {
      applyVideoPitchPreservation(videoRef.current);
      videoRef.current.playbackRate = clamped;
    }
  }, []);

  const applySpeedStep = useCallback(
    (stepVal: number) => {
      const clampedStep = Math.min(150, Math.max(1, Math.round(stepVal)));
      const rate = speedStepToRate(clampedStep);
      applyRate(rate, clampedStep);
    },
    [applyRate]
  );

  const handleSpeedStepInputCommit = () => {
    const parsed = parseInt(speedStepInput, 10);
    if (Number.isFinite(parsed)) {
      applySpeedStep(parsed);
    } else {
      setSpeedStepInput(String(speedStep));
    }
  };

  useEffect(() => {
    if (!item) return;
    let cancelled = false;
    let pollTimer: number | null = null;

    resetZoom();
    setPlaying(false);
    setBuffering(true);
    setCurrentTime(0);
    setLiveSeekOffset(0);
    setDuration(item.duration || 0);
    setVideoNaturalSize({ w: item.width || 0, h: item.height || 0 });
    setFatalError(null);
    setForceFallbackTried(false);
    setPlaybackMode('loading');
    setTranscodeInfo(null);

    const fetchStatus = async (kickoff: boolean) => {
      try {
        const res = await apiFetch<TranscodeStatus>(
          `/api/media/${encodeURIComponent(item.id)}/transcode-status${kickoff ? '?start=1' : ''}`
        );
        if (cancelled) return;
        setTranscodeInfo(res);
        if (res.duration && res.duration > 0) setDuration(res.duration);
        if (res.width && res.height) setVideoNaturalSize({ w: res.width, h: res.height });

        if (kickoff) {
          if (res.readyMp4 || res.status === 'native' || res.status === 'ready') {
            setPlaybackMode('stream');
          } else if (isAppleHls) {
            setPlaybackMode('hls');
          } else {
            setPlaybackMode('transcode');
          }
        }

        if (res.status === 'queued' || res.status === 'converting') {
          pollTimer = window.setTimeout(() => {
            void fetchStatus(false);
          }, 2500);
        }
      } catch {
        if (cancelled) return;
        setPlaybackMode(isAppleHls ? 'hls' : 'transcode');
      }
    };

    void fetchStatus(true);

    return () => {
      cancelled = true;
      if (pollTimer !== null) window.clearTimeout(pollTimer);
    };
  }, [item?.id, isAppleHls, resetZoom]);

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
      if (skipAccumRef.current.timer !== null) window.clearTimeout(skipAccumRef.current.timer);
    };
  }, []);

  const videoSrc = useMemo(() => {
    if (!item || playbackMode === 'loading') return undefined;
    if (playbackMode === 'stream') return getMediaStreamUrl(item.id);
    if (playbackMode === 'hls') return getMediaHlsUrl(item.id);
    if (playbackMode === 'transcode') return getMediaTranscodeStreamUrl(item.id, liveSeekOffset);
    return getMediaRawUrl(item.id);
  }, [item, playbackMode, liveSeekOffset]);

  const totalDuration = useMemo(() => {
    if (transcodeInfo?.duration && transcodeInfo.duration > 0) return transcodeInfo.duration;
    return duration || item?.duration || 0;
  }, [transcodeInfo?.duration, duration, item?.duration]);

  const effectiveCurrentTime = playbackMode === 'transcode' ? liveSeekOffset + currentTime : currentTime;

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, []);

  const seekTo = useCallback(
    (targetSec: number) => {
      const clamped = Math.max(0, totalDuration > 0 ? Math.min(totalDuration, targetSec) : targetSec);
      const v = videoRef.current;
      if (!v) return;

      if (playbackMode === 'transcode') {
        if (transcodeInfo?.readyMp4) {
          setPlaybackMode('stream');
          setLiveSeekOffset(0);
          setCurrentTime(clamped);
          window.setTimeout(() => {
            if (videoRef.current) {
              videoRef.current.currentTime = clamped;
              videoRef.current.play().catch(() => {});
            }
          }, 120);
          return;
        }
        setBuffering(true);
        setLiveSeekOffset(clamped);
        setCurrentTime(0);
        return;
      }

      v.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [playbackMode, totalDuration, transcodeInfo?.readyMp4]
  );

  const seekRelative = useCallback(
    (deltaSec: number) => {
      seekTo(effectiveCurrentTime + deltaSec);
    },
    [effectiveCurrentTime, seekTo]
  );

  const triggerSkipWithFeedback = useCallback(
    (side: 'left' | 'right') => {
      const delta = side === 'left' ? -10 : 10;
      seekRelative(delta);

      if (skipAccumRef.current.timer !== null) {
        window.clearTimeout(skipAccumRef.current.timer);
      }
      const nextTotal = skipAccumRef.current.side === side ? skipAccumRef.current.total + 10 : 10;
      skipAccumRef.current.side = side;
      skipAccumRef.current.total = nextTotal;
      setSkipFeedback({ side, totalSec: nextTotal, key: Date.now() });

      skipAccumRef.current.timer = window.setTimeout(() => {
        skipAccumRef.current.side = null;
        skipAccumRef.current.total = 0;
        setSkipFeedback(null);
      }, 650);
    },
    [seekRelative]
  );

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  };

  const handleVolumeChange = (next: number) => {
    const v = videoRef.current;
    setVolume(next);
    if (v) {
      v.volume = next;
      if (next > 0 && v.muted) {
        v.muted = false;
        setMuted(false);
      }
    }
  };

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    try {
      if (!document.fullscreenElement && el?.requestFullscreen) {
        await el.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      } else if (v?.webkitEnterFullscreen) {
        v.webkitEnterFullscreen();
      }
    } catch {
      if (v?.webkitEnterFullscreen) {
        v.webkitEnterFullscreen();
      }
    }
  };

  const zoomBy = useCallback((factor: number) => {
    setScale((prev) => {
      const next = Math.min(5, Math.max(1, prev * factor));
      if (next <= 1.01) setTranslate({ x: 0, y: 0 });
      return next;
    });
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT') return;
      if (e.key === 'Escape') onClose();
      else if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft') triggerSkipWithFeedback('left');
      else if (e.key === 'ArrowRight') triggerSkipWithFeedback('right');
      else if (e.key === '0') resetZoom();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, resetZoom, togglePlay, triggerSkipWithFeedback]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [zoomBy]);

  const handleVideoError = () => {
    if (!forceFallbackTried && (playbackMode === 'stream' || playbackMode === 'raw')) {
      setForceFallbackTried(true);
      setBuffering(true);
      setPlaybackMode(isAppleHls ? 'hls' : 'transcode');
      return;
    }
    setBuffering(false);
    setFatalError('영상을 변환하여 재생하는 중 문제가 발생했습니다. 잠시 후 다시 시도하거나 원본을 다운로드해 주세요.');
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    movedDuringPointerRef.current = false;

    if (pointersRef.current.size === 1 && scale > 1.01) {
      dragStartRef.current = { x: e.clientX, y: e.clientY, tx: translate.x, ty: translate.y };
      setDragging(true);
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
      movedDuringPointerRef.current = true;
      setDragging(true);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    const prev = pointersRef.current.get(e.pointerId);
    if (prev && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) > 8) {
      movedDuringPointerRef.current = true;
    }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const nextScale = Math.min(5, Math.max(1, pinchStartRef.current.scale * (dist / pinchStartRef.current.dist)));
      setScale(nextScale);
      if (nextScale <= 1.01) {
        setTranslate({ x: 0, y: 0 });
      } else {
        setTranslate({
          x: pinchStartRef.current.tx + (midX - pinchStartRef.current.midX),
          y: pinchStartRef.current.ty + (midY - pinchStartRef.current.midY),
        });
      }
    } else if (pointersRef.current.size === 1 && dragStartRef.current && scale > 1.01) {
      setTranslate({
        x: dragStartRef.current.tx + (e.clientX - dragStartRef.current.x),
        y: dragStartRef.current.ty + (e.clientY - dragStartRef.current.y),
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const wasSingleTap =
      pointersRef.current.size === 1 && !movedDuringPointerRef.current && scale <= 1.05;
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchStartRef.current = null;
    if (pointersRef.current.size === 0) {
      dragStartRef.current = null;
      setDragging(false);
    }

    if (!wasSingleTap || !stageRef.current) return;

    const rect = stageRef.current.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const zone: 'left' | 'center' | 'right' =
      relX < 0.36 ? 'left' : relX > 0.64 ? 'right' : 'center';

    const now = Date.now();
    const isDoubleTap =
      now - lastTapRef.current.time < 300 && lastTapRef.current.side === zone && zone !== 'center';

    if (isDoubleTap) {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = { time: 0, side: zone };
      triggerSkipWithFeedback(zone);
      return;
    }

    lastTapRef.current = { time: now, side: zone };
    if (zone === 'center') {
      togglePlay();
    } else {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
      }
      singleTapTimerRef.current = window.setTimeout(() => {
        singleTapTimerRef.current = null;
        // Allow quick consecutive taps to chain cleanly without pausing
        if (Date.now() - lastTapRef.current.time >= 290) {
          togglePlay();
        }
      }, 300);
    }
  };

  if (!item) return null;

  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < items.length - 1;
  const downloadUrl = getMediaDownloadUrl(item.id);

  const modeLabel =
    playbackMode === 'hls'
      ? 'iPhone 60fps 고화질 스트리밍'
      : playbackMode === 'transcode'
      ? transcodeInfo?.status === 'converting'
        ? `60fps 고화질 변환 재생 (${transcodeInfo.progress}%)`
        : '60fps 고화질 자동 변환 재생'
      : playbackMode === 'stream' && transcodeInfo && !transcodeInfo.browserCompatible
      ? '60fps 고화질 MP4 (320k)'
      : '원본 고화질 스트리밍';

  // Crisp explicit dimensions prevent stretched-blur video scaling on zoom
  const videoStyle: React.CSSProperties = fitSize
    ? {
        width: `${fitSize.w * scale}px`,
        height: `${fitSize.h * scale}px`,
        maxWidth: 'none',
        maxHeight: 'none',
        transform: `translate3d(${translate.x}px, ${translate.y}px, 0)`,
        transition: dragging ? 'none' : 'transform 120ms cubic-bezier(0.16, 1, 0.3, 1)',
      }
    : {
        transform: `translate3d(${translate.x}px, ${translate.y}px, 0) scale(${scale})`,
        transition: dragging ? 'none' : 'transform 120ms cubic-bezier(0.16, 1, 0.3, 1)',
      };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={`${item.name} 동영상 재생`}
      className="fixed inset-0 z-50 bg-[#050505] text-white flex flex-col select-none"
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3 px-3 sm:px-5 py-3 pt-safe bg-gradient-to-b from-black/85 to-transparent z-20 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold truncate">{item.name}</div>
          <div className="text-[11px] text-zinc-400 font-mono-tabular flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span>{currentIndex + 1} / {items.length}</span>
            <span aria-hidden="true">·</span>
            <span>{formatBytes(item.size, 1)}</span>
            {transcodeInfo?.width && transcodeInfo?.height && (
              <>
                <span aria-hidden="true">·</span>
                <span>{transcodeInfo.width}×{transcodeInfo.height}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-sans text-zinc-200">{modeLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{playbackRate}x ({speedStep})</span>
            {scale > 1.01 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{Math.round(scale * 100)}%</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {transcodeInfo?.readyMp4 && playbackMode === 'transcode' && (
            <button
              type="button"
              onClick={() => {
                const pos = effectiveCurrentTime;
                setPlaybackMode('stream');
                setLiveSeekOffset(0);
                window.setTimeout(() => {
                  if (videoRef.current) {
                    videoRef.current.currentTime = pos;
                    videoRef.current.play().catch(() => {});
                  }
                }, 150);
              }}
              className="h-9 px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-medium whitespace-nowrap hidden sm:inline-flex items-center"
            >
              고속 탐색 전환
            </button>
          )}
          <a
            href={downloadUrl}
            download={item.name}
            aria-label="원본 다운로드"
            className="h-10 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">원본 저장</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="h-10 w-10 rounded-lg hover:bg-white/15 flex items-center justify-center"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Video Canvas with Crisp Zoom, Pinch/Wheel Pan, and Left/Right Double-Tap 10s Skip */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`relative flex-1 overflow-hidden flex items-center justify-center touch-none ${
          scale > 1.01 ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-pointer'
        }`}
      >
        {fatalError ? (
          <div className="max-w-sm text-center p-6 space-y-3">
            <div className="text-sm font-semibold text-white">{fatalError}</div>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setFatalError(null);
                  setBuffering(true);
                  setPlaybackMode(isAppleHls ? 'hls' : 'transcode');
                }}
                className="h-10 px-4 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold"
              >
                다시 시도
              </button>
              <a
                href={downloadUrl}
                download={item.name}
                className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[#2563EB] text-white text-xs font-semibold"
              >
                <Download className="h-4 w-4" />
                <span>원본 다운로드</span>
              </a>
            </div>
          </div>
        ) : (
          <>
            {videoSrc && (
              <video
                key={`${item.id}:${playbackMode}:${liveSeekOffset}`}
                ref={videoRef}
                src={videoSrc}
                autoPlay
                playsInline
                preload="auto"
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (Number.isFinite(v.duration) && v.duration > 0 && playbackMode !== 'transcode') {
                    setDuration(v.duration);
                  }
                  if (v.videoWidth && v.videoHeight) {
                    setVideoNaturalSize({ w: v.videoWidth, h: v.videoHeight });
                  }
                  applyVideoPitchPreservation(v);
                  v.playbackRate = playbackRate;
                  setBuffering(false);
                }}
                onCanPlay={() => setBuffering(false)}
                onWaiting={() => setBuffering(true)}
                onPlaying={() => {
                  setPlaying(true);
                  setBuffering(false);
                }}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                onError={handleVideoError}
                style={videoStyle}
                className={`shrink-0 object-contain pointer-events-none ${fitSize ? '' : 'max-h-full max-w-full'}`}
              />
            )}

            {(playbackMode === 'loading' || buffering) && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/30">
                <Loader2 className="h-8 w-8 animate-spin text-white/90" />
                <span className="text-xs text-zinc-200">
                  {playbackMode === 'hls'
                    ? 'iPhone 60fps 고화질 스트림을 준비하는 중...'
                    : playbackMode === 'transcode'
                    ? '60fps 고화질 · 320k 고음질 스트림을 변환하는 중...'
                    : '영상을 불러오는 중...'}
                </span>
              </div>
            )}
          </>
        )}

        {/* Double-tap 10s skip overlay feedback */}
        {skipFeedback && (
          <div
            key={skipFeedback.key}
            className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-20 flex flex-col items-center justify-center gap-1 h-24 w-24 rounded-full bg-black/65 backdrop-blur-sm border border-white/20 text-white ${
              skipFeedback.side === 'left' ? 'left-8 sm:left-16' : 'right-8 sm:right-16'
            }`}
          >
            {skipFeedback.side === 'left' ? (
              <RotateCcw className="h-6 w-6" />
            ) : (
              <RotateCw className="h-6 w-6" />
            )}
            <span className="font-mono-tabular text-xs font-semibold">
              {skipFeedback.side === 'left' ? `-${skipFeedback.totalSec}초` : `+${skipFeedback.totalSec}초`}
            </span>
          </div>
        )}

        {hasPrev && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(currentIndex - 1);
            }}
            aria-label="이전 동영상"
            className="absolute left-3 top-1/2 -translate-y-1/2 h-11 w-11 rounded-full bg-black/55 hover:bg-black/80 border border-white/15 flex items-center justify-center z-10"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}
        {hasNext && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(currentIndex + 1);
            }}
            aria-label="다음 동영상"
            className="absolute right-3 top-1/2 -translate-y-1/2 h-11 w-11 rounded-full bg-black/55 hover:bg-black/80 border border-white/15 flex items-center justify-center z-10"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}

        {/* Speed Settings Popover: Presets + 1~150 Fine Scale */}
        {speedPanelOpen && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="absolute bottom-3 right-3 sm:right-5 w-[292px] rounded-2xl bg-[#111318]/95 backdrop-blur-md border border-white/15 p-4 space-y-3.5 shadow-2xl z-30"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">동영상 재생속도</span>
              <span className="font-mono-tabular text-xs text-[#60A5FA]">
                {playbackRate}x · {speedStep} ({getSpeedFeelLabel(speedStep)})
              </span>
            </div>

            <div className="grid grid-cols-5 gap-1">
              {SPEED_PRESETS.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => applyRate(rate)}
                  className={`h-9 rounded-lg text-xs font-mono-tabular font-medium transition-colors ${
                    Math.abs(playbackRate - rate) < 0.02
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-white/10 text-zinc-200 hover:bg-white/20'
                  }`}
                >
                  {rate}x
                </button>
              ))}
            </div>

            <div className="pt-2.5 border-t border-white/10 space-y-2.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>직접 입력 (1 ~ 150)</span>
                <span className="text-zinc-300">100 = 기본속도</span>
              </div>

              <input
                type="range"
                aria-label="재생속도 세부 조절 (1부터 150까지)"
                min={1}
                max={150}
                step={1}
                value={speedStep}
                onChange={(e) => applySpeedStep(Number(e.target.value))}
                className="w-full h-1.5 accent-[#3B82F6] cursor-pointer"
              />

              <div className="flex items-center justify-between text-[10px] text-zinc-500 -mt-1.5">
                <span>1 매우 느리게</span>
                <span>100 기본</span>
                <span>150 매우 빠르게</span>
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                <input
                  id="custom-speed-step"
                  type="number"
                  min={1}
                  max={150}
                  step={1}
                  inputMode="numeric"
                  value={speedStepInput}
                  onChange={(e) => setSpeedStepInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSpeedStepInputCommit();
                  }}
                  placeholder="1~150"
                  className="flex-1 h-9 px-3 rounded-lg bg-white/10 border border-white/15 text-white font-mono-tabular text-xs focus:outline-none focus:border-[#3B82F6]"
                />
                <button
                  type="button"
                  onClick={handleSpeedStepInputCommit}
                  className="h-9 px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold whitespace-nowrap"
                >
                  적용
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      <div className="px-3 sm:px-5 pt-2 pb-3 pb-safe bg-gradient-to-t from-black/95 via-black/80 to-transparent space-y-2.5 z-20 shrink-0">
        {/* Seek Bar */}
        <div className="flex items-center gap-3">
          <span className="font-mono-tabular text-[11px] text-zinc-300 min-w-[42px]">
            {formatDuration(effectiveCurrentTime)}
          </span>
          <input
            type="range"
            aria-label="재생 구간 이동"
            min={0}
            max={totalDuration || 0}
            step={0.5}
            value={Math.min(effectiveCurrentTime, totalDuration || 0)}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (playbackMode === 'transcode') {
                setCurrentTime(Math.max(0, next - liveSeekOffset));
              } else {
                seekTo(next);
              }
            }}
            onMouseUp={(e) => {
              if (playbackMode === 'transcode') {
                seekTo(Number((e.target as HTMLInputElement).value));
              }
            }}
            onTouchEnd={(e) => {
              if (playbackMode === 'transcode') {
                seekTo(Number((e.target as HTMLInputElement).value));
              }
            }}
            className="flex-1 h-1.5 accent-[#3B82F6] cursor-pointer"
          />
          <span className="font-mono-tabular text-[11px] text-zinc-400 min-w-[42px] text-right">
            {formatDuration(totalDuration)}
          </span>
        </div>

        {/* Control Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={playing ? '일시정지' : '재생'}
              className="h-10 w-10 rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center transition-colors"
            >
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={() => triggerSkipWithFeedback('left')}
              className="h-10 px-2.5 rounded-lg hover:bg-white/10 text-[11px] font-mono-tabular text-zinc-300"
            >
              -10s
            </button>
            <button
              type="button"
              onClick={() => triggerSkipWithFeedback('right')}
              className="h-10 px-2.5 rounded-lg hover:bg-white/10 text-[11px] font-mono-tabular text-zinc-300"
            >
              +10s
            </button>
            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? '음소거 해제' : '음소거'}
              className="h-10 w-10 rounded-lg hover:bg-white/10 flex items-center justify-center"
            >
              {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
            <input
              type="range"
              aria-label="음량 조절"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              className="hidden sm:block w-20 h-1 accent-[#3B82F6] cursor-pointer"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <div className="inline-flex items-center rounded-xl bg-white/10 p-0.5">
              <button
                type="button"
                onClick={() => zoomBy(1 / 1.25)}
                aria-label="영상 축소"
                className="h-9 w-9 rounded-lg hover:bg-white/10 flex items-center justify-center"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="font-mono-tabular text-[11px] min-w-[40px] text-center">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() => zoomBy(1.25)}
                aria-label="영상 확대"
                className="h-9 w-9 rounded-lg hover:bg-white/10 flex items-center justify-center"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            {scale > 1.01 && (
              <button
                type="button"
                onClick={resetZoom}
                aria-label="원본 비율 복구"
                className="h-10 px-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs inline-flex items-center gap-1 whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">원본 비율</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSpeedPanelOpen((v) => !v)}
              className={`h-10 px-3 rounded-xl border text-xs font-mono-tabular font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                speedPanelOpen
                  ? 'bg-[#2563EB] border-[#2563EB] text-white'
                  : 'bg-white/10 border-white/15 text-white hover:bg-white/20'
              }`}
            >
              <Gauge className="h-3.5 w-3.5" />
              <span>{playbackRate}x</span>
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? '전체 화면 종료' : '전체 화면'}
              className="h-10 w-10 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center"
            >
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
