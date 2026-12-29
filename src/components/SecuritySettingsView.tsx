import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Check, Copy, KeyRound, ShieldCheck, ShieldAlert } from 'lucide-react';
import type { AuditEntry, AuthStatus } from '../types';
import { apiFetch, setAuthMemory } from '../utils/api';
import { formatDate } from '../utils/format';

interface SecuritySettingsViewProps {
  auth: AuthStatus;
  onAuthUpdated: (patch: Partial<AuthStatus>) => void;
}

const AUDIT_LABELS: Record<AuditEntry['action'], string> = {
  login_success: '로그인 성공',
  login_failed: '로그인 실패',
  login_locked: '차단 중 시도',
  logout: '로그아웃',
  credentials_changed: '계정 정보 변경',
  totp_enabled: '2단계 인증 활성',
  totp_disabled: '2단계 인증 해제',
};

export function SecuritySettingsView({ auth, onAuthUpdated }: SecuritySettingsViewProps) {
  const [logs, setLogs] = useState<AuditEntry[]>([]);

  // Credential change form
  const [currentPassword, setCurrentPassword] = useState('');
  const [newUsername, setNewUsername] = useState(auth.username || '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [credBusy, setCredBusy] = useState(false);
  const [credMsg, setCredMsg] = useState<string | null>(null);
  const [credErr, setCredErr] = useState<string | null>(null);

  // TOTP 2FA setup
  const [pendingSecret, setPendingSecret] = useState<string | null>(null);
  const [pendingUri, setPendingUri] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [totpBusy, setTotpBusy] = useState(false);
  const [totpMsg, setTotpMsg] = useState<string | null>(null);
  const [totpErr, setTotpErr] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const loadAudit = useCallback(async () => {
    try {
      const res = await apiFetch<{ logs: AuditEntry[] }>('/api/auth/audit');
      setLogs(res.logs);
    } catch {
      // ignore audit load error
    }
  }, []);

  useEffect(() => {
    loadAudit();
  }, [loadAudit]);

  const handleChangeCredentials = async (e: FormEvent) => {
    e.preventDefault();
    setCredErr(null);
    setCredMsg(null);
    if (newPassword && newPassword !== confirmPassword) {
      setCredErr('새 비밀번호 확인이 일치하지 않습니다.');
      return;
    }
    setCredBusy(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        token?: string;
        mediaTicket?: string;
        username: string;
        passwordChangedFromDefault: boolean;
      }>('/api/auth/change-credentials', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newUsername: newUsername.trim() !== auth.username ? newUsername.trim() : undefined,
          newPassword: newPassword || undefined,
        }),
      });
      if (res.token || res.mediaTicket) {
        setAuthMemory(res.token, res.mediaTicket);
      }
      onAuthUpdated({
        username: res.username,
        passwordChangedFromDefault: res.passwordChangedFromDefault,
        ...(res.mediaTicket ? { mediaTicket: res.mediaTicket } : {}),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setCredMsg('관리자 계정 정보가 안전하게 암호화되어 저장되었습니다.');
      loadAudit();
    } catch (err) {
      setCredErr((err as Error).message || '계정 정보를 변경하지 못했습니다.');
    } finally {
      setCredBusy(false);
    }
  };

  const handleStartTotp = async () => {
    setTotpErr(null);
    setTotpMsg(null);
    setTotpBusy(true);
    try {
      const res = await apiFetch<{ secret: string; otpauthUri: string }>('/api/auth/totp/setup', {
        method: 'POST',
      });
      setPendingSecret(res.secret);
      setPendingUri(res.otpauthUri);
      setVerifyCode('');
    } catch (err) {
      setTotpErr((err as Error).message || '키 생성에 실패했습니다.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleEnableTotp = async (e: FormEvent) => {
    e.preventDefault();
    setTotpErr(null);
    setTotpMsg(null);
    setTotpBusy(true);
    try {
      await apiFetch('/api/auth/totp/enable', {
        method: 'POST',
        body: JSON.stringify({ code: verifyCode.trim() }),
      });
      setPendingSecret(null);
      setPendingUri(null);
      setVerifyCode('');
      onAuthUpdated({ totpEnabled: true });
      setTotpMsg('2단계 인증(OTP)이 활성화되었습니다.');
      loadAudit();
    } catch (err) {
      setTotpErr((err as Error).message || '인증 코드 확인에 실패했습니다.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleDisableTotp = async (e: FormEvent) => {
    e.preventDefault();
    setTotpErr(null);
    setTotpMsg(null);
    setTotpBusy(true);
    try {
      await apiFetch('/api/auth/totp/disable', {
        method: 'POST',
        body: JSON.stringify({ password: disablePassword, code: disableCode.trim() }),
      });
      setDisablePassword('');
      setDisableCode('');
      onAuthUpdated({ totpEnabled: false });
      setTotpMsg('2단계 인증이 해제되었습니다.');
      loadAudit();
    } catch (err) {
      setTotpErr((err as Error).message || '2단계 인증 해제에 실패했습니다.');
    } finally {
      setTotpBusy(false);
    }
  };

  const copySecret = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      // ignore clipboard error
    }
  };

  const securityMatrix = [
    { item: '관리자 계정', value: `1명 (${auth.username})` },
    { item: '회원가입 기능', value: '완전 제거 (API 403 차단)' },
    { item: '일반인 계정 생성', value: '불가능' },
    { item: '비밀번호 암호화', value: 'scrypt 해시 + 고유 솔트' },
    { item: '2단계 인증 (OTP)', value: auth.totpEnabled ? '사용 중' : '미설정 (적용 권장)' },
    { item: '로그인 실패 제한', value: '5회 연속 실패 시 15분 차단' },
    { item: '외부인 파일 열람', value: '세션·서명 티켓 없으면 전면 차단' },
    { item: '검색엔진 노출 방지', value: 'noindex / nofollow 적용' },
  ];

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-8">
      <div className="space-y-1">
        <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
          보안 및 접근 설정
        </h2>
        <p className="text-sm text-slate-500 dark:text-zinc-400">
          외부인의 접근을 차단하고 관리자 1인의 계정 보안을 강화합니다.
        </p>
      </div>

      {!auth.passwordChangedFromDefault && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-4 py-3.5 flex items-start gap-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <div>
            <div className="font-semibold mb-0.5">초기 비밀번호 변경 권장</div>
            외부 네트워크로 공유하거나 상시 운영하기 전에 아래에서 비밀번호를 더 복잡한 값으로 변경하고 2단계 인증(OTP)을 켜두는 것을 권장합니다.
          </div>
        </div>
      )}

      {/* Security Matrix */}
      <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-white/10 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            보안 항목 현재 적용 상태
          </h3>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
          {securityMatrix.map((row) => (
            <div
              key={row.item}
              className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
            >
              <span className="font-medium text-slate-700 dark:text-zinc-300">{row.item}</span>
              <span className="text-slate-600 dark:text-zinc-400">{row.value}</span>
            </div>
          ))}
        </div>
      </section>

      <div className="grid lg:grid-cols-2 gap-6">
        {/* Change Admin ID / Password */}
        <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 p-6 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              관리자 아이디 · 비밀번호 변경
            </h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              변경 시 다른 기기에 열려 있던 세션은 자동으로 로그아웃됩니다.
            </p>
          </div>

          <form onSubmit={handleChangeCredentials} className="space-y-3">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
                현재 비밀번호
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="현재 비밀번호 입력"
                className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
                관리자 아이디
              </label>
              <input
                type="text"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
                새 비밀번호 (변경 시 입력)
              </label>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="6자 이상 입력"
                className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            {newPassword && (
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
                  새 비밀번호 확인
                </label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="한 번 더 입력"
                  className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 focus:outline-none focus:border-[#2563EB]"
                />
              </div>
            )}

            {credMsg && (
              <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
                <Check className="h-3.5 w-3.5" />
                <span>{credMsg}</span>
              </div>
            )}
            {credErr && <p className="text-xs text-rose-600 dark:text-rose-400">{credErr}</p>}

            <button
              type="submit"
              disabled={credBusy}
              className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {credBusy ? '저장 중...' : '계정 정보 변경'}
            </button>
          </form>
        </section>

        {/* TOTP 2FA */}
        <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                2단계 인증 (TOTP)
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                아이폰 기본 암호 앱, Google OTP 등과 연동하여 비밀번호 유출을 방지합니다.
              </p>
            </div>
            <KeyRound className="h-4 w-4 text-slate-400 shrink-0" />
          </div>

          {!auth.totpEnabled && !pendingSecret && (
            <button
              type="button"
              disabled={totpBusy}
              onClick={handleStartTotp}
              className="w-full h-11 rounded-xl border border-slate-300 dark:border-white/15 hover:bg-slate-50 dark:hover:bg-white/10 text-sm font-semibold transition-colors"
            >
              {totpBusy ? '생성 중...' : '2단계 인증 설정 시작'}
            </button>
          )}

          {!auth.totpEnabled && pendingSecret && (
            <form onSubmit={handleEnableTotp} className="space-y-3">
              <div className="rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/10 p-3.5 space-y-2">
                <div className="text-[11px] text-slate-500 dark:text-zinc-400">
                  인증 앱에 아래 설정 키를 직접 입력하세요.
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 font-mono-tabular text-xs break-all text-slate-900 dark:text-white">
                    {pendingSecret}
                  </code>
                  <button
                    type="button"
                    onClick={() => copySecret(pendingSecret)}
                    aria-label="설정 키 복사"
                    className="h-8 w-8 rounded-lg bg-white dark:bg-white/10 border border-slate-200 dark:border-white/10 flex items-center justify-center shrink-0"
                  >
                    {copiedKey ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                </div>
                {pendingUri && (
                  <button
                    type="button"
                    onClick={() => copySecret(pendingUri)}
                    className="text-[11px] text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                  >
                    otpauth:// 주소 복사
                  </button>
                )}
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400">
                  앱에 표시된 6자리 코드 확인
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 font-mono-tabular tracking-[0.2em] text-center focus:outline-none focus:border-[#2563EB]"
                />
              </div>

              <button
                type="submit"
                disabled={totpBusy || verifyCode.length !== 6}
                className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold disabled:opacity-50"
              >
                {totpBusy ? '확인 중...' : '2단계 인증 활성화'}
              </button>
            </form>
          )}

          {auth.totpEnabled && (
            <form onSubmit={handleDisableTotp} className="space-y-3">
              <div className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                현재 2단계 인증이 활성화되어 있습니다.
              </div>
              <input
                type="password"
                required
                value={disablePassword}
                onChange={(e) => setDisablePassword(e.target.value)}
                placeholder="현재 비밀번호 입력"
                className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12"
              />
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="현재 OTP 6자리 코드"
                className="w-full h-11 px-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/12 font-mono-tabular"
              />
              <button
                type="submit"
                disabled={totpBusy}
                className="w-full h-11 rounded-xl border border-rose-300 dark:border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 text-sm font-semibold"
              >
                2단계 인증 해제
              </button>
            </form>
          )}

          {totpMsg && <p className="text-xs text-emerald-600 dark:text-emerald-400">{totpMsg}</p>}
          {totpErr && <p className="text-xs text-rose-600 dark:text-rose-400">{totpErr}</p>}
        </section>
      </div>

      {/* Access Mode Comparison */}
      <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 p-6 space-y-4">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
          두 가지 접속 방식 안내
        </h3>
        <div className="grid sm:grid-cols-2 gap-4 text-xs leading-relaxed">
          <div className="rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/[0.08] p-4 space-y-1.5">
            <div className="font-semibold text-slate-900 dark:text-white">
              일반적인 비공개 홈페이지
            </div>
            <p className="text-slate-600 dark:text-zinc-400">
              누구나 로그인 화면까지는 볼 수 있지만, 관리자 계정이 없으면 내부 폴더와 파일에 들어갈 수 없습니다.
            </p>
          </div>
          <div className="rounded-xl bg-blue-50/60 dark:bg-[#2563EB]/10 border border-blue-200 dark:border-[#3B82F6]/30 p-4 space-y-1.5">
            <div className="font-semibold text-[#1D4ED8] dark:text-[#93C5FD]">
              완전한 비공개 네트워크 (권장)
            </div>
            <p className="text-slate-700 dark:text-zinc-300">
              Tailscale 같은 무료 VPN 앱을 컴퓨터와 아이폰에 설치·승인하면, 외부인은 로그인 화면조차 볼 수 없습니다.
            </p>
          </div>
        </div>
      </section>

      {/* Audit Log */}
      <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-white/10">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            최근 접속 및 보안 기록
          </h3>
        </div>
        {logs.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-400">
            기록된 접속 이력이 없습니다.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-white/[0.03] text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-white/[0.08]">
                <tr>
                  <th className="py-2.5 px-4 font-medium whitespace-nowrap">일시</th>
                  <th className="py-2.5 px-4 font-medium whitespace-nowrap">구분</th>
                  <th className="py-2.5 px-4 font-medium whitespace-nowrap">IP</th>
                  <th className="py-2.5 px-4 font-medium">내용</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                {logs.slice(0, 20).map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                    <td className="py-2.5 px-4 font-mono-tabular whitespace-nowrap text-slate-500 dark:text-zinc-400">
                      {formatDate(entry.timestamp)}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap font-medium text-slate-800 dark:text-zinc-200">
                      {AUDIT_LABELS[entry.action]}
                    </td>
                    <td className="py-2.5 px-4 font-mono-tabular whitespace-nowrap text-slate-500 dark:text-zinc-400">
                      {entry.ip}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-zinc-300">
                      {entry.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
