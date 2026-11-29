import { useEffect, useState, type CSSProperties } from 'react';
import type { AppDto } from '@hub/shared';

/** 아이콘을 그리는 데 필요한 앱 정보 */
export type AppIconInfo = Pick<AppDto, 'code' | 'name'> & Partial<Pick<AppDto, 'iconUrl' | 'iconEmoji'>>;

/**
 * 앱 아이콘. 이미지 → 이모지 → 앱 코드 글자 순으로 보여 준다(이미지를 못 읽으면 다음 것으로).
 * 사이드바, 앱 머리, 앱 필터 칩, 대시보드에서 같은 모양으로 쓴다.
 * @param app 앱 (iconUrl, iconEmoji가 없으면 코드 글자)
 * @param size 한 변 픽셀
 * @param dashed 보관한 앱처럼 점선 테두리
 * @param current 지금 보고 있는 앱이면 강조 테두리
 * @param style 덧붙일 스타일
 */
export function AppIcon({ app, size = 26, dashed, current, style }: { app: AppIconInfo; size?: number; dashed?: boolean; current?: boolean; style?: CSSProperties }) {
  const [broken, setBroken] = useState(false);
  // 아이콘을 바꾸면 주소가 바뀌니, 새 주소는 다시 시도한다
  useEffect(() => setBroken(false), [app.iconUrl]);
  const img = app.iconUrl && !broken ? app.iconUrl : null;
  const emoji = !img && app.iconEmoji ? app.iconEmoji : null;
  const radius = Math.round(size * 0.24);
  const box: CSSProperties = {
    width: size,
    height: size,
    flex: 'none',
    borderRadius: radius,
    border: `1px ${dashed ? 'dashed' : 'solid'} ${current ? 'var(--accent)' : 'var(--line-strong)'}`,
    background: 'var(--surface)',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    opacity: dashed ? 0.7 : undefined,
    ...style,
  };
  if (img) {
    return (
      <span aria-hidden="true" style={{ ...box, padding: 0 }}>
        <img src={img} alt="" width={size} height={size} loading="lazy" onError={() => setBroken(true)} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
      </span>
    );
  }
  if (emoji) {
    return (
      <span aria-hidden="true" style={{ ...box, fontSize: Math.round(size * 0.6), lineHeight: 1 }}>
        {emoji}
      </span>
    );
  }
  // 코드 글자: 4자 코드도 들어가게 크기를 줄인다
  const font = Math.max(9, Math.round(size * (app.code.length > 2 ? 0.3 : 0.38)));
  return (
    <span aria-hidden="true" style={{ ...box, fontFamily: 'var(--mono)', fontSize: font, fontWeight: 600, color: dashed ? 'var(--text-3)' : 'var(--text-2)', letterSpacing: '-0.02em' }}>
      {app.code}
    </span>
  );
}
