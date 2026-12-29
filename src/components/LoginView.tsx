import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Eye, EyeOff, Lock, Shield, Smartphone } from 'lucide-react';
import type { AuthStatus } from '../types';
import { apiFetch, setAuthMemory } from '../utils/api';
import { formatCountdown } from '../utils/format';

interface LoginViewProps {
  initialStatus: AuthStatus;
  onLoginSuccess: (status: AuthStatus) => void;
}

export function LoginView({ initialStatus, onLoginSuccess }: LoginViewProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [requiresTotp, setRequiresTotp] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockSeconds, setLockSeconds] = useState(initialStatus.lockoutRemainingSeconds || 0);
  const [failedAttempts, setFailedAttempts] = useState(initialStatus.failedAttempts || 0);
  const [showIosGuide, setShowIosGuide] = useState(false);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockSeconds]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (lockSeconds > 0 || submitting) return;
    setError(null);
    setSubmitting(true);

    try {
      const res = await apiFetch<{
        authenticated: boolean;
        token: string;
        mediaTicket: string;
        username: string;
        totpEnabled: boolean;
        passwordChangedFromDefault: boolean;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          password,
          totpCode: requiresTotp ? totpCode.trim() : undefined,
        }),
      });

      setAuthMemory(res.token, res.mediaTicket);
      onLoginSuccess({
        authenticated: true,
        username: res.username,
        totpEnabled: res.totpEnabled,
        passwordChangedFromDefault: res.passwordChangedFromDefault,
        lockoutRemainingSeconds: 0,
        failedAttempts: 0,
        mediaTicket: res.mediaTicket,
      });
    } catch (err) {
      const e2 = err as Error & { data?: Record<string, unknown> };
      const data = e2.data || {};
      if (data.requiresTotp) {
        setRequiresTotp(true);
      }
      if (typeof data.lockoutRemainingSeconds === 'number' && data.lockoutRemainingSeconds > 0) {
        setLockSeconds(data.lockoutRemainingSeconds);
      }
      if (typeof data.failedAttempts === 'number') {
        setFailedAttempts(data.failedAttempts);
      }
      setError(e2.message || '로그인에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  const isLocked = lockSeconds > 0;

  return (
    <div className="min-h-dvh w-full bg-[#09090B] text-[#F4F4F5] grid lg:grid-cols-12">
      {/* Left: Focused Single-Admin Login Gate */}
      <div className="lg:col-span-5 xl:col-span-5 flex flex-col justify-between px-6 sm:px-10 lg:px-14 py-8 sm:py-10 pt-safe pb-safe">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg border border-white/15 bg-white/5 flex items-center justify-center shrink-0">
              <Lock className="h-4 w-4 text-[#3B82F6]" strokeWidth={2} />
            </div>
            <div className="min-w-0">
              <div className="font-display text-sm font-semibold tracking-tight text-white whitespace-nowrap">
                MY PRIVATE CLOUD
              </div>
              <div className="text-[11px] text-zinc-400 tracking-wide whitespace-nowrap">
                Personal Media Storage · Private
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowIosGuide(true)}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 text-xs text-zinc-300 hover:text-white border border-white/10 hover:border-white/25 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Smartphone className="h-3.5 w-3.5" />
            <span>아이폰 앱 추가</span>
          </button>
        </div>

        <main className="w-full max-w-sm mx-auto lg:mx-0 my-12">
          <div className="space-y-2 mb-8">
            <h1 className="font-display text-3xl font-semibold tracking-tight text-white">
              로그인
            </h1>
            <p className="text-sm text-zinc-400 leading-relaxed">
              관리자 전용 개인 미디어 서버입니다. 승인된 관리자 계정으로만 내부 보관함에 접근할 수 있습니다.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <label htmlFor="admin-username" className="block text-xs font-medium text-zinc-300">
                아이디
              </label>
              <input
                id="admin-username"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={isLocked || submitting}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="아이디를 입력하세요."
                className="w-full h-12 px-4 rounded-xl bg-white/[0.04] border border-white/12 text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#3B82F6] focus:ring-2 focus:ring-[#3B82F6]/25 disabled:opacity-50 transition"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="admin-password" className="block text-xs font-medium text-zinc-300">
                비밀번호
              </label>
              <div className="relative">
                <input
                  id="admin-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  disabled={isLocked || submitting}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="비밀번호를 입력하세요."
                  className="w-full h-12 pl-4 pr-12 rounded-xl bg-white/[0.04] border border-white/12 text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#3B82F6] focus:ring-2 focus:ring-[#3B82F6]/25 disabled:opacity-50 transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? '비밀번호 숨기기' : '비밀번호 보기'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 h-10 w-10 flex items-center justify-center text-zinc-400 hover:text-white rounded-lg transition-colors"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {requiresTotp && (
              <div className="space-y-1.5 pt-1">
                <label htmlFor="admin-totp" className="block text-xs font-medium text-zinc-300">
                  2단계 인증 코드 (OTP 6자리)
                </label>
                <input
                  id="admin-totp"
                  name="totpCode"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  disabled={isLocked || submitting}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="w-full h-12 px-4 rounded-xl bg-white/[0.04] border border-[#3B82F6]/50 text-white font-mono-tabular tracking-[0.25em] text-center placeholder:text-zinc-600 focus:outline-none focus:border-[#3B82F6] focus:ring-2 focus:ring-[#3B82F6]/25 transition"
                />
              </div>
            )}

            {isLocked && (
              <div
                role="alert"
                className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 leading-relaxed"
              >
                <div className="font-semibold mb-0.5">보안 잠금 활성</div>
                <div>
                  연속 실패 제한이 적용되었습니다.{' '}
                  <span className="font-mono-tabular font-semibold text-white">
                    {formatCountdown(lockSeconds)}
                  </span>{' '}
                  후 다시 로그인할 수 있습니다.
                </div>
              </div>
            )}

            {error && !isLocked && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 leading-relaxed"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={isLocked || submitting}
              className="w-full h-12 mt-2 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-zinc-800 disabled:text-zinc-500 text-white font-semibold text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6] focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090B]"
            >
              {submitting ? '확인 중...' : isLocked ? '접근 일시 차단됨' : '로그인'}
            </button>
          </form>

          <div className="mt-7 pt-5 border-t border-white/10 space-y-2 text-xs text-zinc-400">
            <div className="flex items-center gap-2 text-zinc-300">
              <Shield className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
              <span>회원가입 기능 없음 · 관리자 계정 1개</span>
            </div>
            <p className="text-[12px] text-zinc-500 leading-relaxed">
              비밀번호 암호화(scrypt) · 로그인 5회 실패 시 15분 차단 · 외부인 파일 열람 차단
              {failedAttempts > 0 && !isLocked ? ` · 현재 실패 ${failedAttempts}/5회` : ''}
            </p>
          </div>
        </main>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-zinc-500">
          <span>외부 원격 접속 권장: Tailscale 개인 VPN</span>
          <span aria-hidden="true">·</span>
          <span>월간 구독료 0원</span>
        </div>
      </div>

      {/* Right: Calm Architectural Archive Panel */}
      <div className="hidden lg:block lg:col-span-7 xl:col-span-7 relative overflow-hidden bg-[#050505] border-l border-white/10">
        <img
          src="/src/assets/images/login_ambient_vault_1798562208113.jpg"
          alt="비공개 개인 미디어 보관소 내부 분위기"
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover opacity-80"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#09090B] via-[#09090B]/30 to-[#09090B]/20" />
        <div className="absolute bottom-12 left-12 right-12 max-w-lg space-y-4">
          <div className="text-xs text-zinc-300 tracking-wide">
            Private Network Architecture
          </div>
          <h2 className="font-display text-2xl xl:text-3xl font-semibold text-white leading-snug tracking-tight">
            원본 화질 그대로 보관하는<br />나만의 비공개 미디어 서버
          </h2>
          <div className="grid grid-cols-3 gap-6 pt-4 border-t border-white/15 text-xs">
            <div>
              <div className="text-zinc-400">저장 원칙</div>
              <div className="text-white font-medium mt-1">원본 무손실 저장</div>
            </div>
            <div>
              <div className="text-zinc-400">외부 접근</div>
              <div className="text-white font-medium mt-1">승인된 기기 전용</div>
            </div>
            <div>
              <div className="text-zinc-400">호환 기기</div>
              <div className="text-white font-medium mt-1">PC · 아이폰 지원</div>
            </div>
          </div>
        </div>
      </div>

      {/* iPhone / Mobile Home Screen Guide Modal */}
      {showIosGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-[#111318] border border-white/15 p-6 text-white space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-base font-semibold">아이폰(iOS) 앱처럼 사용하기</h3>
              <p className="text-xs text-zinc-400">
                Safari 홈 화면에 추가하면 전체 화면 개인 앱으로 접속할 수 있습니다.
              </p>
            </div>
            <ol className="space-y-2.5 text-xs text-zinc-200 leading-relaxed">
              <li className="flex gap-2.5">
                <span className="font-mono-tabular text-[#3B82F6] font-semibold">1.</span>
                <span>아이폰 Safari에서 현재 주소를 열고 하단의 <strong>공유</strong> 버튼을 누릅니다.</span>
              </li>
              <li className="flex gap-2.5">
                <span className="font-mono-tabular text-[#3B82F6] font-semibold">2.</span>
                <span>메뉴에서 <strong>홈 화면에 추가</strong>를 선택합니다.</span>
              </li>
              <li className="flex gap-2.5">
                <span className="font-mono-tabular text-[#3B82F6] font-semibold">3.</span>
                <span>외부 접속 시에는 <strong>Tailscale</strong> 앱을 켜고 승인된 기기에서만 연결하는 방식을 권장합니다.</span>
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="w-full h-11 rounded-xl bg-white/10 hover:bg-white/15 text-sm font-medium transition-colors"
            >
              닫기
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
