import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { IdeationSettingsDto, SessionPermissionMode } from '@hub/shared';
import { api } from '../../api/client';
import { useAction } from '../../api/mutations';
import { keys, useApps, useIdeationSettings } from '../../api/queries';
import { Field, ScheduleEditor, Segmented } from '../../components/forms';
import { Dialog, ErrorBox, Skeleton, useUi } from '../../components/ui';
import { parseCron, schedError, toCron, type Sched } from '../../lib/cron';
import { tildify, untildify } from '../../lib/paths';

/** 설정 창에서 고치는 값 */
interface IdeationDraft {
  /** 구상 방향 메모. 새 앱 기획 프롬프트 맨 앞에 들어간다 */
  memo: string;
  /** 자동 생성 주기 */
  sched: Sched;
  /** 새 앱 폴더를 만들 위치. 화면에서는 ~/로 줄여 보여 준다 */
  base: string;
  /** GitHub 소유자(조직). 비우면 gh에 로그인한 계정 */
  owner: string;
  /** 승인 뒤 띄우는 시작 세션의 권한 모드 */
  permMode: SessionPermissionMode;
}

/**
 * 저장된 설정 → 창에서 고치는 값
 * @param s 서버에 저장된 새 앱 기획 설정
 */
const draftOf = (s: IdeationSettingsDto): IdeationDraft => ({
  memo: s.directionNote ?? '',
  sched: parseCron(s.cron),
  base: tildify(s.projectRoot),
  owner: s.githubOwner ?? '',
  permMode: s.sessionPermissionMode,
});

/**
 * 새 앱 기획 설정 창. 기획 인박스의 "새 앱" 탭, 새 앱 기획 생성 창, 팔레트에서 연다.
 * 예전 사이드바 "프로젝트 기획 생성" 화면 아래에 있던 설정이다 (HB-60).
 * @param onClose 창을 닫을 때
 */
export function IdeationSettingsDialog({ onClose }: { onClose(): void }) {
  const ui = useUi();
  const ideation = useIdeationSettings();
  const apps = useApps();
  /** 저장하지 않은 바뀐 항목 수. 닫을 때 물어보는 데 쓴다 */
  const [dirty, setDirty] = useState(0);
  const close = async () => {
    if (dirty && !(await ui.confirm({ title: '저장하지 않고 닫을까요?', body: `바꾼 항목 ${dirty}개가 사라져요.`, label: '저장하지 않고 닫기', cancelLabel: '계속 수정' }))) return;
    onClose();
  };
  return (
    <Dialog label="새 앱 기획 설정" onClose={() => void close()} width={640}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h2>새 앱 기획 설정</h2>
        <span style={{ fontSize: 13, color: 'var(--text-3)', lineHeight: 1.5 }}>아직 저장소가 없는 새 앱을 구상하는 기획의 설정이에요. 기획을 승인하면 &apos;만들 곳&apos;에 폴더와 저장소를 만들어요.</span>
      </div>
      {ideation.data ? (
        <SettingsForm saved={ideation.data} home={apps.data?.find((a) => a.repoPath)?.repoPath ?? null} onDirty={setDirty} onCancel={() => void close()} onSaved={onClose} />
      ) : ideation.error ? (
        <ErrorBox error={ideation.error} onRetry={() => void ideation.refetch()} />
      ) : (
        <Skeleton rows={4} height={56} />
      )}
    </Dialog>
  );
}

/**
 * 설정 칸들과 저장 단추
 * @param saved 서버에 저장된 설정
 * @param home ~/를 풀 때 쓸 경로 (등록된 앱의 폴더 하나)
 * @param onDirty 바뀐 항목 수가 달라질 때
 * @param onCancel 닫기를 눌렀을 때
 * @param onSaved 저장한 뒤
 */
function SettingsForm({ saved, home, onDirty, onCancel, onSaved }: { saved: IdeationSettingsDto; home: string | null; onDirty(n: number): void; onCancel(): void; onSaved(): void }) {
  const ui = useUi();
  const qc = useQueryClient();
  const base = useMemo(() => draftOf(saved), [saved]);
  const [d, setD] = useState(base);
  useEffect(() => setD(base), [base]);
  const set = (p: Partial<IdeationDraft>) => setD((x) => ({ ...x, ...p }));

  // ~/를 풀 홈: 저장된 폴더 위치가 /Users 아래면 그것을, 아니면 등록된 앱 폴더를 빌린다
  const knownHome = [saved.projectRoot, home].find((x) => x?.startsWith('/Users/')) ?? null;
  const projectRoot = untildify(d.base.trim(), knownHome);
  const err: Record<string, string> = {};
  if (!projectRoot.startsWith('/')) err.base = '경로는 / 또는 ~/로 시작해요';
  if (d.owner.trim() && !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(d.owner.trim())) err.owner = '영문, 숫자, 하이픈만 써요';
  const se = schedError(d.sched);
  if (se) err.sched = se;

  const patch: Partial<IdeationSettingsDto> = {};
  if ((d.memo.trim() || null) !== saved.directionNote) patch.directionNote = d.memo.trim() || null;
  if (toCron(d.sched) !== saved.cron) patch.cron = toCron(d.sched);
  if (projectRoot !== saved.projectRoot) patch.projectRoot = projectRoot;
  if ((d.owner.trim() || null) !== saved.githubOwner) patch.githubOwner = d.owner.trim() || null;
  if (d.permMode !== saved.sessionPermissionMode) patch.sessionPermissionMode = d.permMode;
  const count = Object.keys(patch).length;
  useEffect(() => onDirty(count), [count, onDirty]);

  const save = useAction(async () => {
    const next = await api.patch<IdeationSettingsDto>('/api/settings/ideation', patch);
    qc.setQueryData(keys.ideation, next);
    onDirty(0);
    onSaved();
    ui.toast('새 앱 기획 설정을 저장했어요');
  });
  const hasErr = Object.keys(err).length > 0;

  return (
    <>
      <Group title="구상" changed={'directionNote' in patch}>
        <Field label="구상 방향 메모" hint="새 앱 기획을 만들 때 프롬프트 맨 앞에 들어가요 · 예: 1인 개발, 3개월 MVP, Flutter + NestJS">
          <textarea className="textarea" rows={3} value={d.memo} onChange={(e) => set({ memo: e.target.value })} placeholder="관심 분야와 조건" />
        </Field>
      </Group>
      <Group title="자동 생성 주기" changed={'cron' in patch}>
        <ScheduleEditor value={d.sched} onChange={(sched) => set({ sched })} />
        {err.sched && <span style={{ fontSize: 12, color: 'var(--risk)' }}>{err.sched}</span>}
        <span className="field-hint">5시간·7일 사용량 중 하나라도 80%를 넘으면 그 회차는 건너뛰어요 · 웹 조사가 들어가 기능 기획보다 오래 걸리고 비용이 커요</span>
      </Group>
      <Group title="만들 곳" changed={'projectRoot' in patch || 'githubOwner' in patch}>
        <Field label="새 앱 폴더 위치" error={err.base} hint="승인하면 이 아래에 폴더를 만들어요 · 예: ~/project/fine-jar">
          <input className="input mono" value={d.base} onChange={(e) => set({ base: e.target.value })} aria-invalid={!!err.base} />
        </Field>
        <Field label="GitHub 소유자" error={err.owner} hint={d.owner.trim() ? `github.com/${d.owner.trim()} 조직에 비공개로 만들어요` : 'gh에 로그인한 계정에 비공개로 만들어요'}>
          <input className="input mono" value={d.owner} onChange={(e) => set({ owner: e.target.value })} placeholder="비우면 gh에 로그인한 계정" aria-invalid={!!err.owner} />
        </Field>
      </Group>
      <Group title="시작 세션 권한 모드" changed={'sessionPermissionMode' in patch}>
        <Segmented
          label="권한 모드"
          options={[
            ['auto', '오토'],
            ['acceptEdits', '편집만 자동 승인'],
          ]}
          value={d.permMode}
          onChange={(permMode) => set({ permMode })}
        />
        <span style={{ fontSize: 13, color: 'var(--text-2)', lineHeight: 1.6 }}>
          {d.permMode === 'auto' ? '허락 질문 없이 진행해요. 승인한 기획대로 바로 만들기 시작해요.' : '파일 편집은 자동으로 허락하고, 명령은 실행할 때마다 물어요. 세션이 "허락 대기"로 자주 멈춰요.'}
        </span>
      </Group>
      <div className="dialog-actions" style={{ alignItems: 'center' }}>
        <span style={{ flex: '1 1 200px', fontSize: 13, color: hasErr ? 'var(--risk)' : 'var(--text-3)' }}>{hasErr ? '빨간 칸을 먼저 고쳐 주세요' : count ? `바꾼 항목 ${count}개 · 아직 저장하지 않았어요` : '바꾼 것이 없어요'}</span>
        {count > 0 && (
          <button type="button" className="btn" disabled={save.busy} onClick={() => setD(base)}>
            되돌리기
          </button>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          닫기
        </button>
        <button type="button" className="btn btn-primary" disabled={!count || hasErr || save.busy} onClick={() => void save.run()}>
          {save.busy ? '저장하는 중' : '저장'}
        </button>
      </div>
    </>
  );
}

/**
 * 설정 창 안의 한 묶음. 바뀐 묶음은 왼쪽 선으로 표시한다
 * @param title 묶음 이름
 * @param changed 저장하지 않은 바뀐 값이 있는지
 */
function Group({ title, changed, children }: { title: string; changed: boolean; children: ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingLeft: 12, borderLeft: `3px solid ${changed ? 'var(--accent)' : 'var(--line)'}` }}>
      <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
        {title}
        {changed && <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent-ink)' }}>바뀜</span>}
      </h3>
      {children}
    </section>
  );
}
