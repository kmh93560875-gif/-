import { Laptop, Server, Smartphone, ArrowLeftRight, HardDrive } from 'lucide-react';

const STACK_ROWS = [
  { role: '운영체제', tool: 'Ubuntu Server', cost: '무료' },
  { role: '파일 관리 서버', tool: 'Nextcloud', cost: '무료' },
  { role: '데이터베이스', tool: 'PostgreSQL', cost: '무료' },
  { role: '외부 접속', tool: 'Tailscale', cost: '개인용 무료 플랜 범위' },
  { role: '웹사이트 제작', tool: 'React', cost: '무료' },
  { role: '서버 프로그램', tool: 'Node.js', cost: '무료' },
  { role: '동영상 재생', tool: 'HTML5 Video', cost: '무료' },
  { role: '사진 확대', tool: '오픈소스 이미지 뷰어', cost: '무료' },
  { role: '저장공간', tool: '개인 HDD', cost: '보유 장치 활용' },
];

const BUILD_STEPS = [
  { num: '1', title: '서버 준비', desc: '기존 컴퓨터를 상시 서버로 활용할 수 있는지 확인' },
  { num: '2', title: '무료 운영체제 설치', desc: 'Ubuntu Server 등 가볍고 안정적인 OS 설치' },
  { num: '3', title: '개인 저장소 설치', desc: 'Nextcloud 및 PostgreSQL 데이터베이스 구성' },
  { num: '4', title: '외부 접속 설정', desc: 'Tailscale 연결로 승인된 PC와 아이폰만 허용' },
  { num: '5', title: '개인 홈페이지 개발', desc: '관리자 1인 로그인 및 폴더 관리 화면 연동' },
  { num: '6', title: '미디어 플레이어 개발', desc: '사진·동영상 확대/축소 및 사용자 지정 재생속도' },
  { num: '7', title: '모바일 최적화', desc: '아이폰 Safari 홈 화면 추가 및 터치 확대·업로드' },
  { num: '8', title: '보안 및 백업', desc: '외부 접근 차단 점검 및 별도 백업 HDD 복구 테스트' },
];

const FINAL_SPECS = [
  ['홈페이지', '나만의 개인 SNS형 비공개 미디어 사이트'],
  ['로그인 / 회원가입', '관리자 1명 · 회원가입 기능 없음'],
  ['외부인 접근', '원칙적으로 차단 (VPN + 로그인 이중 방어)'],
  ['폴더 관리', '자유로운 생성 · 삭제 · 이름 변경 · 이동'],
  ['사진 감상', '원본 저장 · 확대/축소 · 1:1 원본 보기 · 전체 화면'],
  ['동영상 감상', '원본 저장 · 재생 중 확대/축소 · 0.5x~2x 및 직접 입력'],
  ['호환 기기', '컴퓨터 및 아이폰(스마트폰) 지원'],
  ['저장 및 백업', '개인 HDD 기반 확장 · 별도 백업 디스크 복사'],
  ['월간 소프트웨어 비용', '0원 목표 (클라우드 구독 미사용)'],
];

export function SelfHostGuideView() {
  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-8">
      <div className="space-y-1">
        <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
          구성 안내 및 외부 접속
        </h2>
        <p className="text-sm text-slate-500 dark:text-zinc-400">
          집 컴퓨터와 개인 HDD에 서버를 구축하여 부산·서울·제주 등 어디서든 안전하게 접속하는 구성입니다.
        </p>
      </div>

      {/* Remote Access Flow */}
      <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 p-6 space-y-5">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
          외부 지역 안전 접속 구조
        </h3>

        <div className="grid md:grid-cols-3 gap-4 items-center">
          <div className="rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/10 p-4 space-y-2 text-center">
            <div className="mx-auto h-10 w-10 rounded-lg bg-slate-900 dark:bg-white/10 text-white flex items-center justify-center">
              <Server className="h-5 w-5" />
            </div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">집 컴퓨터 서버</div>
            <div className="text-xs text-slate-500 dark:text-zinc-400 inline-flex items-center gap-1">
              <HardDrive className="h-3.5 w-3.5" />
              <span>개인 HDD 원본 저장</span>
            </div>
          </div>

          <div className="flex flex-col items-center justify-center text-center gap-1.5 py-2">
            <ArrowLeftRight className="h-5 w-5 text-[#2563EB] dark:text-[#60A5FA]" />
            <div className="text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
              Tailscale 개인 네트워크
            </div>
            <div className="text-[11px] text-slate-500 dark:text-zinc-400">
              암호화된 원격 연결 · 승인된 기기만 허용
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/10 p-4 space-y-2 text-center">
            <div className="mx-auto flex items-center justify-center gap-2">
              <div className="h-10 w-10 rounded-lg bg-[#2563EB]/10 text-[#2563EB] dark:text-[#60A5FA] flex items-center justify-center">
                <Smartphone className="h-5 w-5" />
              </div>
              <div className="h-10 w-10 rounded-lg bg-[#2563EB]/10 text-[#2563EB] dark:text-[#60A5FA] flex items-center justify-center">
                <Laptop className="h-5 w-5" />
              </div>
            </div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">내 아이폰 · 노트북</div>
            <div className="text-xs text-slate-500 dark:text-zinc-400">
              서울 · 제주 등 외부 지역 접속
            </div>
          </div>
        </div>

        <ul className="grid sm:grid-cols-2 gap-2 pt-3 border-t border-slate-100 dark:border-white/[0.08] text-xs text-slate-600 dark:text-zinc-300">
          <li>· 집 서버 컴퓨터가 켜져 있어야 합니다.</li>
          <li>· 집 인터넷이 안정적으로 연결되어 있어야 합니다.</li>
          <li>· 접속 기기가 Tailscale 개인 네트워크에 승인되어야 합니다.</li>
          <li>· 집 인터넷 업로드 속도가 동영상 재생 품질에 영향을 줍니다.</li>
        </ul>
      </section>

      {/* Software Stack Table */}
      <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-white/10">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            권장 오픈소스 구성
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-white/[0.03] text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-white/[0.08]">
              <tr>
                <th className="py-2.5 px-5 font-medium">항목</th>
                <th className="py-2.5 px-5 font-medium">프로그램</th>
                <th className="py-2.5 px-5 font-medium">비용</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              {STACK_ROWS.map((row) => (
                <tr key={row.role}>
                  <td className="py-2.5 px-5 font-medium text-slate-700 dark:text-zinc-300">{row.role}</td>
                  <td className="py-2.5 px-5 text-slate-900 dark:text-zinc-100">{row.tool}</td>
                  <td className="py-2.5 px-5 text-slate-500 dark:text-zinc-400">{row.cost}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 8-Step Setup Order */}
      <section className="space-y-4">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">
          실제 구축 순서 (8단계)
        </h3>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {BUILD_STEPS.map((step) => (
            <div
              key={step.num}
              className="rounded-xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 p-4 space-y-1.5"
            >
              <div className="font-mono-tabular text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                STEP {step.num}
              </div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                {step.title}
              </div>
              <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                {step.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Final Specs */}
      <section className="rounded-2xl bg-white dark:bg-[#141417] border border-slate-200 dark:border-white/10 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-white/10">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            최종 제작 사양 기준
          </h3>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
          {FINAL_SPECS.map(([label, val]) => (
            <div key={label} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-zinc-300">{label}</span>
              <span className="text-slate-600 dark:text-zinc-400">{val}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
