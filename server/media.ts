import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface MediaProbeInfo {
  container: string;
  videoCodec: string | null;
  audioCodec: string | null;
  pixelFormat: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  audioBitrate: number | null;
  duration: number | null;
  browserCompatible: boolean;
  needsVideoTranscode: boolean;
  needsAudioTranscode: boolean;
}

export interface TranscodeJobState {
  status: 'idle' | 'queued' | 'converting' | 'ready' | 'error';
  progress: number;
  error?: string;
}

const UNIVERSAL_AUDIO_CODECS = new Set(['aac']);
const UNIVERSAL_CONTAINERS = ['mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2'];

function parseFractionFps(raw: string | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null;
  if (raw.includes('/')) {
    const [numStr, denStr] = raw.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      return Number((num / den).toFixed(2));
    }
    return null;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : null;
}

export function isUniversalContainer(formatName: string, ext: string): boolean {
  const lowerExt = ext.toLowerCase();
  if (!['.mp4', '.m4v', '.mov'].includes(lowerExt)) return false;
  const parts = formatName.toLowerCase().split(',');
  return parts.some((p) => UNIVERSAL_CONTAINERS.includes(p.trim())) || ['.mp4', '.m4v', '.mov'].includes(lowerExt);
}

export function probeVideoFile(filePath: string): Promise<MediaProbeInfo> {
  return new Promise((resolve) => {
    const args = [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      filePath,
    ];
    execFile('ffprobe', args, { timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) {
        resolve({
          container: path.extname(filePath).toLowerCase().replace('.', '') || 'unknown',
          videoCodec: null,
          audioCodec: null,
          pixelFormat: null,
          width: null,
          height: null,
          fps: null,
          audioBitrate: null,
          duration: null,
          browserCompatible: false,
          needsVideoTranscode: true,
          needsAudioTranscode: true,
        });
        return;
      }

      try {
        const parsed = JSON.parse(stdout) as {
          format?: { format_name?: string; duration?: string };
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            pix_fmt?: string;
            width?: number;
            height?: number;
            r_frame_rate?: string;
            avg_frame_rate?: string;
            bit_rate?: string;
            duration?: string;
          }>;
        };

        const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
        const vStream = streams.find((s) => s.codec_type === 'video');
        const aStream = streams.find((s) => s.codec_type === 'audio');

        const formatName = parsed.format?.format_name || '';
        const ext = path.extname(filePath).toLowerCase();
        const videoCodec = vStream?.codec_name?.toLowerCase() || null;
        const audioCodec = aStream?.codec_name?.toLowerCase() || null;
        const pixelFormat = vStream?.pix_fmt?.toLowerCase() || null;
        const width = typeof vStream?.width === 'number' ? vStream.width : null;
        const height = typeof vStream?.height === 'number' ? vStream.height : null;
        const fps = parseFractionFps(vStream?.avg_frame_rate) || parseFractionFps(vStream?.r_frame_rate);
        const audioBitrate = aStream?.bit_rate ? Number(aStream.bit_rate) : null;

        const rawDuration = Number(parsed.format?.duration ?? vStream?.duration ?? 0);
        const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null;

        const videoOk =
          videoCodec === 'h264' &&
          (!pixelFormat || pixelFormat === 'yuv420p' || pixelFormat === 'yuvj420p') &&
          (fps === null || fps >= 58);
        const audioOk =
          !audioCodec ||
          (UNIVERSAL_AUDIO_CODECS.has(audioCodec) && (!audioBitrate || audioBitrate >= 192000));
        const containerOk = isUniversalContainer(formatName, ext);

        resolve({
          container: formatName || ext.replace('.', ''),
          videoCodec,
          audioCodec,
          pixelFormat,
          width,
          height,
          fps,
          audioBitrate,
          duration,
          browserCompatible: Boolean(videoOk && audioOk && containerOk),
          needsVideoTranscode: !videoOk,
          needsAudioTranscode: Boolean(audioCodec && !audioOk),
        });
      } catch {
        resolve({
          container: path.extname(filePath).toLowerCase().replace('.', '') || 'unknown',
          videoCodec: null,
          audioCodec: null,
          pixelFormat: null,
          width: null,
          height: null,
          fps: null,
          audioBitrate: null,
          duration: null,
          browserCompatible: false,
          needsVideoTranscode: true,
          needsAudioTranscode: true,
        });
      }
    });
  });
}

export function generatePosterImage(inputPath: string, outputPath: string, durationSec: number | null): Promise<boolean> {
  return new Promise((resolve) => {
    const seekSec = durationSec && durationSec > 2 ? Math.min(3, durationSec * 0.15) : 0.2;
    const args = [
      '-y',
      '-ss', seekSec.toFixed(2),
      '-i', inputPath,
      '-frames:v', '1',
      '-vf', 'scale=1280:-2:force_original_aspect_ratio=decrease',
      '-q:v', '2',
      outputPath,
    ];
    execFile('ffmpeg', args, { timeout: 20000 }, (err) => {
      if (err || !fs.existsSync(outputPath)) {
        const fallbackArgs = [
          '-y',
          '-i', inputPath,
          '-frames:v', '1',
          '-vf', 'scale=1280:-2:force_original_aspect_ratio=decrease',
          '-q:v', '2',
          outputPath,
        ];
        execFile('ffmpeg', fallbackArgs, { timeout: 20000 }, (err2) => {
          resolve(!err2 && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0);
        });
        return;
      }
      resolve(fs.statSync(outputPath).size > 0);
    });
  });
}

// High-quality 60fps live fragmented MP4 stream for PC browsers (zero codec required)
export function spawnLiveFragmentedMp4(
  inputPath: string,
  probe: MediaProbeInfo,
  startSeconds: number
): ChildProcess {
  const safeStart = Number.isFinite(startSeconds) && startSeconds > 0 ? startSeconds : 0;
  const args: string[] = ['-hide_banner', '-loglevel', 'error'];

  if (safeStart > 0) {
    args.push('-ss', safeStart.toFixed(2));
  }
  args.push('-i', inputPath);

  if (probe.needsVideoTranscode || safeStart > 0) {
    args.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '18',
      '-pix_fmt', 'yuv420p',
      '-profile:v', 'high',
      '-level', '4.2',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,fps=60',
      '-vsync', 'cfr',
      '-g', '60',
      '-keyint_min', '30',
      '-sc_threshold', '0'
    );
  } else {
    args.push('-c:v', 'copy');
  }

  if (probe.audioCodec) {
    if (probe.needsAudioTranscode) {
      args.push(
        '-c:a', 'aac',
        '-aac_coder', 'twoloop',
        '-b:a', '320k',
        '-ac', '2',
        '-ar', '48000'
      );
    } else {
      args.push('-c:a', 'copy');
    }
  } else {
    args.push('-an');
  }

  args.push(
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4',
    'pipe:1'
  );

  return spawn('ffmpeg', args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
}

// High-quality 60fps + 320k AAC 48kHz faststart MP4 cache (instant Range seek on PC & iPhone)
export function transcodeToFaststartMp4(
  inputPath: string,
  outputPath: string,
  probe: MediaProbeInfo,
  onProgress: (pct: number) => void
): { process: ChildProcess; done: Promise<boolean> } {
  const tempPath = `${outputPath}.tmp.mp4`;
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-i', inputPath];

  if (probe.needsVideoTranscode) {
    args.push(
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '17',
      '-pix_fmt', 'yuv420p',
      '-profile:v', 'high',
      '-level', '4.2',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,fps=60',
      '-vsync', 'cfr',
      '-g', '120'
    );
  } else {
    args.push('-c:v', 'copy');
  }

  if (probe.audioCodec) {
    if (probe.needsAudioTranscode) {
      args.push(
        '-c:a', 'aac',
        '-aac_coder', 'twoloop',
        '-b:a', '320k',
        '-ac', '2',
        '-ar', '48000'
      );
    } else {
      args.push('-c:a', 'copy');
    }
  } else {
    args.push('-an');
  }

  args.push(
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-movflags', '+faststart',
    '-progress', 'pipe:1',
    '-nostats',
    tempPath
  );

  const proc = spawn('ffmpeg', args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  const totalUs = probe.duration ? probe.duration * 1_000_000 : 0;

  let stdoutBuf = '';
  proc.stdout?.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() || '';
    for (const line of lines) {
      const m = /^out_time_us=(\d+)/.exec(line.trim());
      if (m && totalUs > 0) {
        const pct = Math.min(99, Math.max(1, Math.round((Number(m[1]) / totalUs) * 100)));
        onProgress(pct);
      }
    }
  });

  const done = new Promise<boolean>((resolve) => {
    proc.on('error', () => {
      try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch {}
      resolve(false);
    });
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(tempPath) && fs.statSync(tempPath).size > 0) {
        fs.renameSync(tempPath, outputPath);
        onProgress(100);
        resolve(true);
      } else {
        try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch {}
        resolve(false);
      }
    });
  });

  return { process: proc, done };
}

// High-quality 60fps + 320k AAC 48kHz HLS stream for iPhone Safari (zero save required)
export function spawnHlsTranscoder(
  inputPath: string,
  hlsDir: string,
  probe: MediaProbeInfo
): ChildProcess {
  fs.mkdirSync(hlsDir, { recursive: true });
  const playlistPath = path.join(hlsDir, 'index.m3u8');
  const segmentPattern = path.join(hlsDir, 'seg_%05d.ts');

  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-i', inputPath];

  if (probe.needsVideoTranscode) {
    args.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '18',
      '-pix_fmt', 'yuv420p',
      '-profile:v', 'high',
      '-level', '4.2',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,fps=60',
      '-vsync', 'cfr',
      '-g', '60',
      '-keyint_min', '60',
      '-sc_threshold', '0'
    );
  } else {
    args.push('-c:v', 'copy');
  }

  if (probe.audioCodec) {
    if (probe.needsAudioTranscode) {
      args.push(
        '-c:a', 'aac',
        '-aac_coder', 'twoloop',
        '-b:a', '320k',
        '-ac', '2',
        '-ar', '48000'
      );
    } else {
      args.push('-c:a', 'copy');
    }
  } else {
    args.push('-an');
  }

  args.push(
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-f', 'hls',
    '-hls_time', '2',
    '-hls_list_size', '0',
    '-hls_playlist_type', 'event',
    '-hls_segment_filename', segmentPattern,
    playlistPath
  );

  return spawn('ffmpeg', args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
}

export function waitForFile(filePath: string, timeoutMs = 15000): Promise<boolean> {
  const start = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
        resolve(true);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(check, 250);
    };
    check();
  });
}
