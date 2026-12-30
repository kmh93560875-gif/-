import { useState } from 'react';
import type { FormEvent } from 'react';
import { Check, HardDrive, Infinity as InfinityIcon } from 'lucide-react';
import type { StorageSummary } from '../types';
import { apiFetch } from '../utils/api';
import { isStaticFallbackMode } from '../utils/localFallback';
import { formatBytes } from '../utils/format';

interface StorageViewProps {
  storage: StorageSummary | null;
  onRefreshStorage: () => Promise<void>;
}

const FREE_PRINCIPLES = [
  { num: '01', title: '저장 용량 제한 없음', desc: '100GB·1TB·8TB 같은 인위적 용량 제한 없이 자유롭게 저장 및 확장' },
  { num: '02', title: '무료 오픈소스 프로그램 사용', desc: 'Ubuntu Server, Nextcloud, PostgreSQL, Node.js, React 기반 구성' },
  { num: '03', title: '개인 소유 컴퓨터를 서버로 사용', desc: '외부 호스팅 대신 기존 데스크톱 또는 미니 PC 활용' },
  { num: '04', title: '원본 화질 그대로 보관', desc: '사진과 동영상 원본을 손실 없이 그대로 저장하고 필요 시 HDD 추가' },
  { num: '05', title: '무료 원격 접속 기술 사용', desc: 'Tailscale 개인용 무료 플랜으로 승인된 기기만 연결' },
  { num: '06', title: '별도 백업 디스크 보관', desc: '중요 원본 사진과 동영상은 별도 HDD에 주기적 복사' },
];

export function StorageView({ storage, onRefreshStorage }: StorageViewProps) {
  const [label, setLabel] = useState(storage?.storageLabel || '개인 저장소 (용량 무제한)');
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const usedBytes = storage?.usedBytes ?? 0;
  const imagePct = usedBytes > 0 ? ((storage?.imageBytes ?? 0) / usedBytes) * 100 : 0;
  const videoPct = usedBytes > 0 ? ((storage?.videoBytes ?? 0) / usedBytes) * 100 : 0;
  const otherPct = usedBytes > 0 ? ((storage?.otherBytes ?? 0) / usedBytes) * 100 : 0;

  const handleSaveConfig = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedMsg(null);
    try {
      await apiFetch('/api/storage/config', {
        method: 'PATCH',
        body: JSON.stringify({ label: label.trim() }),
      });
      await onRefreshStorage();
      setSavedMsg('저장소 이름을 변경했습니다.');
    } catch (err) {
      setError((err as Error).message || '설정을 저장하지 못했습니다.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-8">
      <div className="space-y-1">
        <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
          저장공간 관리
        </h2>
        <p className="text-sm text-slate-500 dark:text-zinc-400">
          용량 상한 없이 무제한으로 사진·동영상 원본을 보관합니다. (실제 물리 디스크 확장에 따라 자유롭게 증가)
        </p>
      </div>

      {isStaticFallbackMode() ? (
        <div className="rounded-xl border border-amber-300/60 dark:border-amber-500/30 bg-amber-50/80 dark:bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
          현재 배포 링크는 서버 없이 실행되는 <strong>이 기기 브라우저 전용 저장(IndexedDB)</strong> 상태입니다. 같은 브라우저에서 새로고침·재로그인해도 유지되지만, PC에서 올린 파일은 휴대폰에 자동 공유되지 않습니다. PC↔휴대폰 영구 동기화를 위해서는 Node.js 서버(<code className="font-mono">server.ts</code>)와 Cloudflare R2 환경변수 연결이 필요합니다.
        </div>
      ) : storage?.storageBackend === 'r2' ? (
        <div className="rounded-xl border border-emerald-300/60 dark:border-emerald-500/30 bg-emerald-50/80 dark:bg-emerald-500/10 px-4 py-3 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2 leading-relaxed">
          <Check className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span>
            <strong>Cloudflare R2 영구 저장소 연결됨</strong> — 업로드한 사진·동영상·폴더·계정 정보가 영구 보관되며, 서버 재시작이나 재배포 후에도 PC와 휴대폰에서 동일하게 유지됩니다.
          </span>
        </div>
      ) : (
        <div className="rounded-xl border border-blue-200 dark:border-blue-500/30 bg-blue-50/80 dark:bg-blue-500/10 px-4 py-3.5 text-xs text-blue-950 dark:text-blue-200 space-y-1.5 leading-relaxed">
          <div className="font-semibold">
            Cloudflare R2 영구 저장소 연결 대기 중 (현재 임시 서버 디스크 사용)
          </div>
          <p>
            호스팅 환경변수(Secrets)에 아래 4개 값을 등록하고 서버를 재시작하면 즉시 영구 저장·PC↔휴대폰 동기화가 활성화됩니다.
          </p>
          <div className="font-mono text-[11px] flex flex-wrap gap-x-3 gap-y-1 pt-0.5 text-blue-900 dark:text-blue-100">
            <span>R2_ACCOUNT_ID</span>
            <span>R2_ACCESS_KEY_ID</span>
            <span>R2_SECRET_ACCESS_KEY</span>
            <span>R2_BUCKET_NAME</span>
          </div>
        </div>
      )}

      {/* Unlimited Storage Overview */}
      <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
              <HardDrive className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
              <span>{storage?.storageLabel || '나만의 개인 미디어 저장소'}</span>
            </div>
            <div className="flex flex-wrap items-baseline gap-3">
              <span className="font-mono-tabular text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white">
                {formatBytes(usedBytes, 2)}
              </span>
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                <span className="text-slate-400 font-normal">/</span>
                <InfinityIcon className="h-4 w-4" />
                <span>무제한</span>
              </span>
            </div>
          </div>
          <div className="text-xs text-slate-500 dark:text-zinc-400 sm:text-right font-mono-tabular">
            용량 제한 없음
            <br />
            폴더 {storage?.folderCount ?? 0}개 · 파일 {storage?.totalFileCount ?? 0}개
          </div>
        </div>

        {/* Media Type Proportion Bar */}
        <div className="space-y-2">
          <div className="h-3 w-full rounded-full bg-slate-100 dark:bg-white/10 overflow-hidden flex">
            {imagePct > 0 && (
              <div className="h-full bg-[#2563EB]" style={{ width: `${imagePct}%` }} />
            )}
            {videoPct > 0 && (
              <div className="h-full bg-emerald-500" style={{ width: `${videoPct}%` }} />
            )}
            {otherPct > 0 && (
              <div className="h-full bg-amber-500" style={{ width: `${otherPct}%` }} />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600 dark:text-zinc-300">
            <span className="inline-flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-sm bg-[#2563EB]" />
              <span>사진</span>
              <span className="font-mono-tabular text-slate-500 dark:text-zinc-400">
                {formatBytes(storage?.imageBytes ?? 0, 1)} ({storage?.imageCount ?? 0}건)
              </span>
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" />
              <span>동영상</span>
              <span className="font-mono-tabular text-slate-500 dark:text-zinc-400">
                {formatBytes(storage?.videoBytes ?? 0, 1)} ({storage?.videoCount ?? 0}건)
              </span>
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" />
              <span>기타 파일</span>
              <span className="font-mono-tabular text-slate-500 dark:text-zinc-400">
                {formatBytes(storage?.otherBytes ?? 0, 1)} ({storage?.otherCount ?? 0}건)
              </span>
            </span>
          </div>
        </div>
      </section>

      {/* Storage Label Form */}
      <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 p-6 space-y-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            저장소 표시 이름
          </h3>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            개인 저장소 용량은 제한이 없으며, 원하시는 보관함 이름만 자유롭게 설정할 수 있습니다.
          </p>
        </div>

        <form onSubmit={handleSaveConfig} className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
          <div className="flex-1 space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
              저장소 이름
            </label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 focus:outline-none focus:border-[#2563EB]"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="h-11 px-6 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {saving ? '저장 중...' : '이름 저장'}
          </button>
        </form>

        {savedMsg && (
          <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
            <Check className="h-3.5 w-3.5" />
            <span>{savedMsg}</span>
          </div>
        )}
        {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
      </section>

      {/* Free Operation Principles */}
      <section className="space-y-4">
        <div className="space-y-1">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            무제한 개인 저장소 운영 원칙
          </h3>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            소프트웨어 이용료와 월간 클라우드 저장료를 0원으로 유지하며, 필요 시 개인 HDD를 추가해 확장합니다.
          </p>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {FREE_PRINCIPLES.map((item) => (
            <div
              key={item.num}
              className="rounded-xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 p-4 space-y-1.5"
            >
              <div className="font-mono-tabular text-xs text-[#2563EB] dark:text-[#60A5FA] font-medium">
                {item.num}.
              </div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                {item.title}
              </div>
              <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                {item.desc}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
