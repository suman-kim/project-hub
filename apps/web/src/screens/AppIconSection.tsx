import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { AppDto, AppIconCandidateDto } from '@hub/shared';
import { api, errorText } from '../api/client';
import { useAction, useUpdateApp } from '../api/mutations';
import { keys } from '../api/queries';
import { AppIcon } from '../components/AppIcon';
import { Section } from '../components/forms';
import { useUi } from '../components/ui';

/** 올릴 수 있는 그림 형식 (서버 ICON_TYPES와 같다) */
const ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.svg,.ico,image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon';
/** 고르기 쉬운 이모지 몇 개 */
const QUICK_EMOJI = ['📱', '💻', '🛠️', '🤖', '🎨', '🎬', '🍳', '🌤️', '📚', '🔖', '💬', '🎮', '📍', '💰', '🧾', '🌙'];

/**
 * 설정 탭의 "아이콘" 칸. 바꾸면 바로 적용된다(아래 저장 막대와 상관없다).
 * 저장소에서 찾은 그림 고르기, 그림 올리기, 이모지 정하기, 지우기.
 * @param app 앱
 */
export function AppIconSection({ app }: { app: AppDto }) {
  const ui = useUi();
  const qc = useQueryClient();
  const update = useUpdateApp();
  const fileRef = useRef<HTMLInputElement>(null);
  const [emoji, setEmoji] = useState(app.iconEmoji ?? '');
  const [showRepo, setShowRepo] = useState(false);
  useEffect(() => setEmoji(app.iconEmoji ?? ''), [app.iconEmoji]);

  /** 서버가 돌려준 앱으로 목록 캐시를 바로 맞춘다 */
  const apply = (next: AppDto) => {
    qc.setQueryData<AppDto[]>(keys.apps, (list) => list?.map((a) => (a.id === next.id ? next : a)));
    void qc.invalidateQueries({ queryKey: keys.appStatus });
  };

  const candidates = useQuery({
    queryKey: ['app-icon-candidates', app.id],
    queryFn: () => api.get<AppIconCandidateDto[]>(`/api/apps/${app.id}/icon/candidates`),
    enabled: showRepo,
    staleTime: 30_000,
  });

  const upload = useAction(async (file: File) => {
    apply(await api.upload<AppDto>(`/api/apps/${app.id}/icon?name=${encodeURIComponent(file.name)}`, file, 'PUT'));
    ui.toast('아이콘 그림을 바꿨어요');
  });
  const pick = useAction(async (c: AppIconCandidateDto) => {
    apply(await api.post<AppDto>(`/api/apps/${app.id}/icon/from-repo`, { path: c.path }));
    ui.toast('저장소의 그림을 아이콘으로 정했어요');
  });
  const removeImage = useAction(async () => {
    apply(await api.del<AppDto>(`/api/apps/${app.id}/icon`));
    ui.toast(app.iconEmoji ? '그림을 지웠어요 · 이모지로 보여요' : '그림을 지웠어요 · 앱 코드 글자로 보여요');
  });
  const saveEmoji = useAction(async (value: string) => {
    await update(app.id, { iconEmoji: value.trim() || null });
    ui.toast(value.trim() ? `이모지를 ${value.trim()}(으)로 정했어요` : '이모지를 지웠어요');
  });
  const busy = upload.busy || pick.busy || removeImage.busy || saveEmoji.busy;
  const emojiDirty = emoji.trim() !== (app.iconEmoji ?? '');
  const using = app.iconUrl ? '그림' : app.iconEmoji ? '이모지' : '앱 코드 글자';

  return (
    <Section title="아이콘" sub="사이드바, 앱 목록, 앱 필터에 보여요 · 그림 → 이모지 → 앱 코드 글자 순으로 써요 · 바꾸면 바로 적용돼요">
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
        <AppIcon app={app} size={64} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>지금 {using}로 보여요</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-3)' }}>
            작게 보면
            <AppIcon app={app} size={26} />
            <AppIcon app={app} size={20} />
          </span>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span className="field-label">그림</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className="btn" disabled={busy || !app.repoPath} onClick={() => setShowRepo((v) => !v)} aria-expanded={showRepo}>
            {showRepo ? '저장소 그림 닫기' : '저장소에서 찾기'}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>
            {upload.busy ? '올리는 중…' : '그림 올리기'}
          </button>
          {app.iconUrl && (
            <button type="button" className="btn" disabled={busy} onClick={() => void removeImage.run()}>
              그림 지우기
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void upload.run(f);
            }}
          />
        </div>
        <span className="field-hint">{app.repoPath ? 'png, jpg, webp, gif, svg, ico · 2MB까지 · 정사각형 그림이 잘 맞아요' : '저장소 경로가 없어서 저장소에서 찾을 수 없어요 · 그림 올리기는 돼요'}</span>
        {showRepo && <RepoCandidates q={candidates} busy={busy} onPick={(c) => void pick.run(c)} />}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <label className="field-label" htmlFor={`icon-emoji-${app.id}`}>
          이모지 <span style={{ fontWeight: 400, color: 'var(--text-3)' }}>· 그림이 없을 때 써요</span>
        </label>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <input
            id={`icon-emoji-${app.id}`}
            className="input"
            value={emoji}
            maxLength={16}
            placeholder="예: 📱"
            onChange={(e) => setEmoji(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && emojiDirty) void saveEmoji.run(emoji);
            }}
            style={{ width: 120, fontSize: 18 }}
          />
          <button type="button" className="btn" disabled={busy || !emojiDirty} onClick={() => void saveEmoji.run(emoji)}>
            저장
          </button>
          {app.iconEmoji && (
            <button type="button" className="btn" disabled={busy} onClick={() => void saveEmoji.run('')}>
              이모지 지우기
            </button>
          )}
        </div>
        <div role="group" aria-label="이모지 빨리 고르기" style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {QUICK_EMOJI.map((e) => (
            <button key={e} type="button" title={`${e} 쓰기`} disabled={busy} onClick={() => void saveEmoji.run(e)} aria-pressed={app.iconEmoji === e} className="emoji-pick" style={{ width: 36, height: 36, borderRadius: 8, border: `1px solid ${app.iconEmoji === e ? 'var(--accent)' : 'var(--line)'}`, background: 'var(--surface)', fontSize: 18, cursor: 'pointer' }}>
              {e}
            </button>
          ))}
        </div>
      </div>
    </Section>
  );
}

/**
 * 긴 경로는 뒤쪽 두 조각만 보인다 (전체 경로는 title로)
 * @param path 앱 폴더 기준 상대 경로
 */
const shortPath = (path: string) => {
  const parts = path.split('/');
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : path;
};

/**
 * 저장소에서 찾은 아이콘 후보 목록. 불러오는 중·오류·빈 상태를 보여 준다.
 * @param q 후보 조회
 * @param busy 다른 동작 중이면 고르기를 막는다
 * @param onPick 후보를 골랐을 때
 */
function RepoCandidates({ q, busy, onPick }: { q: { isLoading: boolean; error: unknown; data?: AppIconCandidateDto[]; refetch(): unknown }; busy: boolean; onPick(c: AppIconCandidateDto): void }) {
  const box = { padding: '12px 14px', borderRadius: 8, background: 'var(--sunken)', fontSize: 13, color: 'var(--text-2)', lineHeight: 1.5 } as const;
  if (q.isLoading) return <div style={box}>저장소에서 아이콘 그림을 찾는 중이에요…</div>;
  if (q.error)
    return (
      <div style={{ ...box, color: 'var(--risk)' }}>
        찾지 못했어요: {errorText(q.error)}{' '}
        <button type="button" className="link" onClick={() => void q.refetch()}>
          다시 찾기
        </button>
      </div>
    );
  const list = q.data ?? [];
  if (!list.length) return <div style={box}>저장소에서 아이콘 그림을 못 찾았어요. iOS·안드로이드 앱 아이콘, 스토어 아이콘, 웹 파비콘 자리를 봤어요. 그림을 올리거나 이모지를 정하세요.</div>;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
      {list.map((c) => (
        <button
          key={c.path}
          type="button"
          disabled={busy}
          onClick={() => onPick(c)}
          title={`${c.path}\n이 그림을 아이콘으로 쓰기`}
          className="list-item"
          style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', textAlign: 'left', cursor: 'pointer', minWidth: 0 }}
        >
          <img src={c.previewUrl} alt="" width={44} height={44} loading="lazy" style={{ width: 44, height: 44, flex: 'none', objectFit: 'cover', borderRadius: 10, border: '1px solid var(--line)', background: 'var(--sunken)' }} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>{c.label}</span>
            <span className="ellipsis" style={{ fontSize: 12, color: 'var(--text-3)' }}>
              {shortPath(c.path)}
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{c.size < 1024 ? `${c.size}B` : `${Math.round(c.size / 1024)}KB`}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
