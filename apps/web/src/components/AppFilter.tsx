import { useCallback, useRef, useState } from 'react';
import { useApps } from '../api/queries';
import { usePrefs } from '../lib/prefs';
import { AppIcon } from './AppIcon';
import { AppPickerDialog } from './AppPickerDialog';
import { useUi } from './ui';

/**
 * 오늘·보드·기획·실행·세션 화면 위쪽의 앱 필터.
 * 단추 하나만 두고, 누르면 큰 창(AppPickerDialog)에서 프로젝트 카드를 보고 고른다. 처음은 전체.
 * 고른 앱은 화면을 옮겨도 그대로다(prefs의 appFilter).
 * @param counts 이 화면에서 앱마다 보이는 항목 수. 있으면 단추와 카드에 숫자가 붙는다
 */
export function AppFilter({ counts }: { counts?: Record<string, number> }) {
  const apps = useApps();
  const ui = useUi();
  const { appFilter, setAppFilter } = usePrefs();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const list = apps.data ?? [];
  const live = list.filter((a) => a.lifecycle !== 'archived');
  // 고른 앱이 지워졌으면 전체로 본다
  const current = appFilter === 'all' ? null : (list.find((a) => a.code === appFilter) ?? null);
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : undefined;
  // 단추에 겹쳐 보일 아이콘: 그림·이모지가 있는 앱 먼저
  const faces = [...live.filter((a) => a.iconUrl || a.iconEmoji), ...live.filter((a) => !a.iconUrl && !a.iconEmoji)].slice(0, 3);

  const close = useCallback(() => {
    setOpen(false);
    btnRef.current?.focus();
  }, []);
  /** 창에서 고른 앱(또는 'all')으로 바꾸고 알려 준다 */
  const pick = (code: string) => {
    setOpen(false);
    btnRef.current?.focus();
    if (code === (current ? current.code : 'all')) return;
    setAppFilter(code);
    const a = list.find((x) => x.code === code);
    ui.toast(a ? `${a.name}만 보여요 · "전체로"를 누르면 돌아가요` : '전체 앱을 보여요');
  };

  return (
    <div role="group" aria-label="앱 필터" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span style={{ flex: 'none', fontSize: 12, fontWeight: 600, color: 'var(--text-3)' }}>앱</span>
      <button ref={btnRef} type="button" className="app-filter-btn" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} title="앱 고르기">
        {current ? (
          <>
            <AppIcon app={current} size={30} dashed={current.lifecycle === 'archived'} />
            <span className="ellipsis">{current.name}</span>
            {counts && <span className="chip-count">{counts[current.code] ?? 0}</span>}
          </>
        ) : (
          <>
            <span style={{ display: 'inline-flex', flex: 'none' }}>
              {faces.map((a, i) => (
                <AppIcon key={a.code} app={a} size={30} style={{ marginLeft: i ? -10 : 0, boxShadow: '0 0 0 2px var(--surface)' }} />
              ))}
            </span>
            <span style={{ whiteSpace: 'nowrap' }}>전체 앱</span>
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-3)', whiteSpace: 'nowrap' }}>{apps.isLoading ? '…' : `${live.length}개`}</span>
            {total !== undefined && <span className="chip-count">{total}</span>}
          </>
        )}
        <span aria-hidden="true" style={{ flex: 'none', fontSize: 11, color: 'var(--text-3)' }}>
          ▾
        </span>
      </button>
      {current && (
        <button type="button" className="link" onClick={() => pick('all')} style={{ minHeight: 36, padding: '0 8px', fontSize: 13, fontWeight: 600 }}>
          전체로
        </button>
      )}
      {open && <AppPickerDialog selected={current ? current.code : 'all'} counts={counts} onPick={pick} onClose={close} />}
    </div>
  );
}
