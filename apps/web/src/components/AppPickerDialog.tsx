import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { AppDto, AppLifecycle, AppStatusDto } from '@hub/shared';
import { useApps, useAppStatus, useTasks } from '../api/queries';
import { ago } from '../lib/format';
import { DOT_LABEL, LIFE } from '../lib/labels';
import { usePrefs } from '../lib/prefs';
import { AppIcon } from './AppIcon';

/** 창 위쪽 진행 상태 필터. paused는 멈춘 앱이 있을 때만 보인다 */
type LifeFilter = 'all' | Exclude<AppLifecycle, 'archived'>;
/** 카드 묶음 순서 */
const GROUPS: AppLifecycle[] = ['operating', 'developing', 'paused', 'archived'];
/** 상태 점: 짧은 이름과 색. 자세한 뜻은 DOT_LABEL(title) */
const DOT_SHORT: Record<AppStatusDto['signals']['dot'], [string, string]> = {
  risk: ['주의 필요', 'var(--risk)'],
  attn: ['확인 필요', 'var(--attn-dot)'],
  prog: ['실행 중', 'var(--prog-dot)'],
  quiet: ['조용함', 'var(--muted-dot)'],
  ok: ['괜찮음', 'var(--done-dot)'],
};
const LIFE_COLOR: Record<AppLifecycle, string> = { operating: 'var(--done)', developing: 'var(--accent-ink)', paused: 'var(--text-3)', archived: 'var(--text-3)' };

/** 카드 한 장에 보일 숫자 */
interface AppNumbers {
  /** 할 일·진행·답 대기 task 수 */
  open: number;
  /** PR을 올려 머지를 기다리는 task 수 */
  review: number;
}

/**
 * 앱 고르기 창. 프로젝트마다 큰 카드로 보여 주고, 이름·코드로 찾는다.
 * 카드를 누르면 onPick을 부르고 닫힌다(닫기는 부르는 쪽이 한다).
 * @param selected 지금 고른 앱 코드. 'all'이면 전체
 * @param counts 이 화면에서 앱마다 보이는 항목 수 (보드의 task 수 등). 있으면 카드에 "이 화면 n"으로 보인다
 * @param onPick 앱(또는 'all')을 골랐을 때
 * @param onClose 바깥·닫기·Esc로 닫을 때
 */
export function AppPickerDialog({ selected, counts, onPick, onClose }: { selected: string; counts?: Record<string, number>; onPick(code: string): void; onClose(): void }) {
  const { m } = usePrefs();
  const apps = useApps();
  const status = useAppStatus();
  const tasks = useTasks();
  const [q, setQ] = useState('');
  const [life, setLife] = useState<LifeFilter>('all');
  const list = apps.data ?? [];
  // 보관한 앱을 고른 상태면 처음부터 보관한 앱도 보인다
  const [showArchived, setShowArchived] = useState(() => list.some((a) => a.code === selected && a.lifecycle === 'archived'));
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** 앱마다 열린 task·리뷰 수 */
  const numbers = useMemo(() => {
    const map = new Map<string, AppNumbers>();
    for (const t of tasks.data ?? []) {
      const n = map.get(t.appCode) ?? { open: 0, review: 0 };
      if (t.status === 'todo' || t.status === 'doing' || t.status === 'input') n.open += 1;
      else if (t.status === 'review') n.review += 1;
      map.set(t.appCode, n);
    }
    return map;
  }, [tasks.data]);
  const signalsOf = (code: string) => status.data?.find((s) => s.code === code)?.signals;

  const needle = q.trim().toLowerCase();
  const match = (a: AppDto) => !needle || a.name.toLowerCase().includes(needle) || a.code.toLowerCase().includes(needle);
  const visible = list.filter((a) => (showArchived || a.lifecycle !== 'archived') && (life === 'all' || a.lifecycle === life) && match(a));
  const archivedHits = !showArchived && needle ? list.filter((a) => a.lifecycle === 'archived' && match(a)).length : 0;
  const live = list.filter((a) => a.lifecycle !== 'archived');
  const countOf = (k: LifeFilter | 'archived') => list.filter((a) => (k === 'all' ? a.lifecycle !== 'archived' : a.lifecycle === k)).length;
  const lifeTabs: Array<[LifeFilter, string]> = [
    ['all', '전체'],
    ['operating', LIFE.operating[0]],
    ['developing', LIFE.developing[0]],
    ...(countOf('paused') ? ([['paused', LIFE.paused[0]]] as Array<[LifeFilter, string]>) : []),
  ];
  // 검색어·필터가 없을 때만 맨 위에 "전체 앱" 카드
  const showAllCard = !needle && life === 'all';

  /** 화살표로 카드 사이를 옮긴다. 검색 칸에서 Enter면 첫 카드를 고른다 */
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const cards = Array.from(bodyRef.current?.querySelectorAll<HTMLButtonElement>('[data-pick]') ?? []);
    if (!cards.length) return;
    if (e.key === 'Enter' && e.target === inputRef.current && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onPick(cards[0].dataset.pick!);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    // 검색 칸 안에서 좌우 화살표는 글자 사이를 옮기는 데 쓴다
    if (e.target === inputRef.current && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
    e.preventDefault();
    const i = cards.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) {
      if (e.key === 'ArrowDown') cards[0].focus();
      return;
    }
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
    if (i === 0 && step < 0) {
      inputRef.current?.focus();
      return;
    }
    cards[Math.min(cards.length - 1, i + step)].focus();
  };

  return (
    <div className="scrim" onClick={onClose} style={m ? { padding: 0, alignItems: 'stretch' } : undefined}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="앱 고르기"
        className="app-picker"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        style={{ width: m ? '100%' : 'min(100%, 980px)', height: m ? '100%' : 'min(86vh, 820px)', borderRadius: m ? 0 : 16, border: m ? 0 : '1px solid var(--line)' }}
      >
        <div className="app-picker-head">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>앱 고르기</h2>
              <p style={{ margin: '2px 0 0', fontSize: 13, color: 'var(--text-3)' }}>고른 앱의 task·기획·실행만 보여요 · 다른 화면에서도 그대로예요</p>
            </div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기" style={{ flex: 'none', width: 40, height: 40, borderRadius: 10, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text-2)', fontSize: 16, cursor: 'pointer' }}>
              ✕
            </button>
          </div>
          <label className="app-picker-search">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input ref={inputRef} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="앱 이름이나 코드로 찾기 (예: lune, LU)" aria-label="앱 찾기" />
          </label>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <div className="seg" role="group" aria-label="진행 상태">
              {lifeTabs.map(([k, label]) => (
                <button key={k} type="button" aria-pressed={life === k} onClick={() => setLife(k)}>
                  {label}
                  <span className="seg-n">{countOf(k)}</span>
                </button>
              ))}
            </div>
            {countOf('archived') > 0 && (
              <label style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 36, fontSize: 13, color: 'var(--text-2)', cursor: 'pointer' }}>
                <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} style={{ width: 16, height: 16, accentColor: 'var(--accent)' }} />
                보관한 앱 {countOf('archived')}개도 보기
              </label>
            )}
          </div>
        </div>

        <div ref={bodyRef} className="app-picker-body">
          {apps.isLoading ? (
            <div className="app-picker-empty">앱 목록을 불러오는 중이에요…</div>
          ) : apps.error ? (
            <div className="app-picker-empty" style={{ color: 'var(--risk)' }}>
              앱 목록을 불러오지 못했어요
              <button type="button" className="btn" onClick={() => void apps.refetch()}>
                다시 불러오기
              </button>
            </div>
          ) : (
            <>
              {showAllCard && <AllCard apps={live} numbers={numbers} selected={selected === 'all'} compact={m} count={counts ? Object.values(counts).reduce((a, b) => a + b, 0) : undefined} onPick={() => onPick('all')} />}
              {GROUPS.map((g) => {
                const xs = visible.filter((a) => a.lifecycle === g);
                if (!xs.length) return null;
                return (
                  <section key={g} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700, color: 'var(--text-2)' }}>
                      {LIFE[g][0]} <span style={{ fontFamily: 'var(--mono)', fontWeight: 500, color: 'var(--text-3)' }}>{xs.length}</span>
                    </h3>
                    <div className="app-picker-grid" style={m ? { gridTemplateColumns: 'minmax(0, 1fr)', gap: 8 } : undefined}>
                      {xs.map((a) => (
                        <AppCard key={a.code} app={a} signals={signalsOf(a.code)} nums={tasks.data ? (numbers.get(a.code) ?? { open: 0, review: 0 }) : undefined} here={counts ? (counts[a.code] ?? 0) : undefined} selected={selected === a.code} compact={m} onPick={() => onPick(a.code)} />
                      ))}
                    </div>
                  </section>
                );
              })}
              {!visible.length && (
                <div className="app-picker-empty">
                  <span>{needle ? `"${q.trim()}"에 맞는 앱이 없어요` : '이 상태의 앱이 없어요'}</span>
                  {archivedHits > 0 && (
                    <>
                      <span>보관한 앱에서 {archivedHits}개 찾았어요</span>
                      <button type="button" className="btn" onClick={() => setShowArchived(true)}>
                        보관한 앱도 보기
                      </button>
                    </>
                  )}
                  {needle ? (
                    <button type="button" className="btn" onClick={() => { setQ(''); inputRef.current?.focus(); }}>
                      검색어 지우기
                    </button>
                  ) : (
                    <button type="button" className="btn" onClick={() => setLife('all')}>
                      전체 상태 보기
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="app-picker-foot">
          {!m && (
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> 이동 · <kbd>Enter</kbd> 고르기 · <kbd>Esc</kbd> 닫기
            </span>
          )}
          <button type="button" className="link" style={{ marginLeft: 'auto', minHeight: 36, fontWeight: 600 }} onClick={() => onPick('all')}>
            전체 앱 보기
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 맨 위 "전체 앱" 카드
 * @param apps 보관하지 않은 앱
 * @param numbers 앱마다 열린 task·리뷰 수
 * @param selected 지금 전체를 보고 있는지
 * @param count 이 화면에 보이는 항목 수 합 (없으면 안 보인다)
 * @param compact 휴대폰 폭이면 겹친 아이콘을 3개만
 * @param onPick 눌렀을 때
 */
function AllCard({ apps, numbers, selected, count, compact, onPick }: { apps: AppDto[]; numbers: Map<string, AppNumbers>; selected: boolean; count?: number; compact: boolean; onPick(): void }) {
  const open = apps.reduce((n, a) => n + (numbers.get(a.code)?.open ?? 0), 0);
  const review = apps.reduce((n, a) => n + (numbers.get(a.code)?.review ?? 0), 0);
  const faces = [...apps.filter((a) => a.iconUrl || a.iconEmoji), ...apps.filter((a) => !a.iconUrl && !a.iconEmoji)].slice(0, compact ? 3 : 5);
  return (
    <button type="button" data-pick="all" aria-pressed={selected} onClick={onPick} className="app-card" style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
      {selected && <span className="app-card-sel">보는 중</span>}
      <span style={{ display: 'inline-flex', flex: 'none' }}>
        {faces.map((a, i) => (
          <AppIcon key={a.code} app={a} size={40} style={{ marginLeft: i ? -10 : 0, boxShadow: '0 0 0 2px var(--surface)' }} />
        ))}
      </span>
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <span style={{ fontSize: 16, fontWeight: 700 }}>전체 앱</span>
        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
          보관하지 않은 앱 {apps.length}개 모두 · 열린 task {open} · 리뷰 {review}
          {count !== undefined && ` · 이 화면 ${count}`}
        </span>
      </span>
    </button>
  );
}

/**
 * 프로젝트 카드 한 장
 * @param app 앱
 * @param signals 상태 신호 (단계, 버그, 상태 점, 마지막 활동). 아직 못 받았으면 undefined
 * @param nums 열린 task·리뷰 수. task를 아직 못 받았으면 undefined
 * @param here 이 화면에 보이는 그 앱 항목 수 (없으면 안 보인다)
 * @param selected 지금 보고 있는 앱인지
 * @param compact 휴대폰 폭이면 여백을 줄인다
 * @param onPick 눌렀을 때
 */
function AppCard({ app, signals, nums, here, selected, compact, onPick }: { app: AppDto; signals?: AppStatusDto['signals']; nums?: AppNumbers; here?: number; selected: boolean; compact: boolean; onPick(): void }) {
  const [dotName, dotColor] = DOT_SHORT[signals?.dot ?? 'ok'];
  const stage = signals?.stage ? `단계 ${signals.stage.name} ${signals.stage.index}/${signals.stage.total}` : '단계 없음';
  const bugs = signals?.bugs.open;
  const last = signals?.activity.lastAt ? ago(signals.activity.lastAt) : '활동 없음';
  const n = (v: number | undefined) => (v === undefined ? '…' : v);
  return (
    <button type="button" data-pick={app.code} aria-pressed={selected} onClick={onPick} className="app-card" style={compact ? { padding: 12, gap: 10 } : undefined} title={`${app.name} (${app.code}) 보기`}>
      {selected && <span className="app-card-sel">보는 중</span>}
      <span style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0, paddingRight: selected ? 56 : 0 }}>
        <AppIcon app={app} size={48} dashed={app.lifecycle === 'archived'} />
        <span style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, flex: 1 }}>
          <span className="app-card-name">{app.name}</span>
          <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', fontSize: 12, color: 'var(--text-3)' }}>
            <span className="app-card-code">{app.code}</span>
            <span style={{ fontWeight: 600, color: LIFE_COLOR[app.lifecycle] }}>{LIFE[app.lifecycle][0]}</span>
            <span>{stage}</span>
            {here !== undefined && <span style={{ color: 'var(--text-2)', fontWeight: 600 }}>이 화면 {here}</span>}
          </span>
        </span>
      </span>
      <span className="app-card-stats">
        <span>
          <b>{n(nums?.open)}</b>열린 task
        </span>
        <span>
          <b>{n(nums?.review)}</b>리뷰
        </span>
        <span className={bugs ? 'bad' : undefined}>
          <b>{n(bugs)}</b>버그
        </span>
      </span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-3)', minWidth: 0 }} title={signals ? DOT_LABEL[signals.dot] || undefined : undefined}>
        <span aria-hidden="true" className="dot" style={{ background: dotColor }} />
        <span className="ellipsis">
          {dotName} · 마지막 활동 {last}
        </span>
      </span>
    </button>
  );
}
