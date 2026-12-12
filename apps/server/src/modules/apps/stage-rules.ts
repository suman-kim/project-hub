import type { AppLifecycle, AppStage, StageHint } from '@hub/shared';

/**
 * 앱 단계를 신호로 판단하는 규칙들 (HB-56).
 * 규칙 하나가 "이 앱은 지금보다 앞 단계로 옮길 만하다"를 제안하고, 앞에 있는 규칙(뒤쪽 단계)이 먼저 이긴다.
 * 새 신호가 생기면 StageRule을 하나 더해 STAGE_RULES에 넣는다 (Strategy). 배포 대상 칸(HB-65)이 그렇게 더해졌다.
 * 규칙은 기본 단계 key(plan~operate)가 앱의 단계 목록에 있을 때만 쓴다. 직접 만든 단계는 에이전트가 조건 글을 보고 판단한다.
 */

/** 단계 판단에 쓰는 앱의 신호 (DB에서 모은 숫자) */
export interface StageFacts {
  /** 앱 진행 상태 */
  lifecycle: AppLifecycle;
  /** PR이 머지되어 완료된 task 수 (status done, pr_url 있음) */
  mergedTasks: number;
  /** 성공한 배포 수: 운영(production)과 스토어(store) 중 대상을 모르는 것 */
  liveDeploys: number;
  /** 성공한 배포 수: 대상이 내부 테스트·비공개 테스트인 것 (HB-65) */
  testerReleases: number;
  /** 성공한 배포 수: 대상이 공개 출시인 것 (HB-65) */
  publicReleases: number;
  /** 성공한 배포 수: 스테이징(staging)과 미리보기(preview) */
  trialDeploys: number;
}

/** 앱의 단계 목록과 현재 단계 */
export interface StageView {
  /** 단계 목록 (앞에서부터) */
  stages: AppStage[];
  /** 현재 단계 key. 없으면 null */
  stage: string | null;
}

/** 규칙 하나가 내놓는 제안 */
export interface StageProposal {
  /** 옮길 만한 단계 key (앞쪽 것부터). 둘 이상이면 사용자가 고른다 */
  to: string[];
  /** 왜 그렇게 보는지. 화면과 단계 기록에 그대로 쓴다 */
  reason: string;
  /** 사람에게 묻지 않고 Hub가 바로 옮겨도 되는 확실한 신호인지 */
  sure: boolean;
}

/** 단계 규칙 */
export interface StageRule {
  /** 규칙 이름 (테스트·기록용) */
  key: string;
  /**
   * 이 앱을 지금보다 앞 단계로 옮길 만하면 제안을 돌려준다
   * @param view 단계 목록과 현재 단계
   * @param facts 앱 신호
   */
  propose(view: StageView, facts: StageFacts): StageProposal | null;
}

/**
 * 단계 key의 위치. 없으면 -1
 * @param view 단계 목록과 현재 단계
 * @param key 단계 key
 */
const indexOf = (view: StageView, key: string | null): number => (key ? view.stages.findIndex((s) => s.key === key) : -1);

/**
 * key 단계가 목록에 있고 현재 단계보다 뒤(앞으로 나아가는 쪽)인지
 * @param view 단계 목록과 현재 단계
 * @param key 단계 key
 */
export function isAhead(view: StageView, key: string): boolean {
  const target = indexOf(view, key);
  return target >= 0 && target > indexOf(view, view.stage);
}

/** 진행 상태가 '운영 중'이면 '운영' 단계. 사용자가 정한 진행 상태라 확실하다 */
const operatingRule: StageRule = {
  key: 'operating',
  propose: (view, f) => (f.lifecycle === 'operating' && isAhead(view, 'operate') ? { to: ['operate'], reason: "진행 상태가 '운영 중'이에요", sure: true } : null),
};

/** 공개 출시가 성공했는데 아직 배포 앞이면 '배포' (HB-65) */
const publicReleaseRule: StageRule = {
  key: 'public-release',
  propose: (view, f) => (f.publicReleases > 0 && isAhead(view, 'deploy') ? { to: ['deploy'], reason: `공개 출시가 ${f.publicReleases}번 성공했어요`, sure: false } : null),
};

/** 내부·비공개 테스트 배포가 성공했는데 아직 테스트 앞이면 '테스트' (HB-65) */
const testerReleaseRule: StageRule = {
  key: 'tester-release',
  propose: (view, f) => (f.testerReleases > 0 && isAhead(view, 'test') ? { to: ['test'], reason: `테스터에게 낸 배포가 ${f.testerReleases}번 성공했어요`, sure: false } : null),
};

/**
 * 대상을 모르는 운영·스토어 배포가 성공했는데 아직 테스트 앞이면 '테스트' 또는 '배포'. 사용자가 고른다.
 * 대상을 아는 출시(테스터·공개)가 하나라도 있으면 그것으로 판단하고 이 규칙은 쉰다.
 * 앱 출시 중에 서버를 운영에 배포한 것을 '공개 출시'로 잘못 보지 않게 하려는 것이다.
 */
const liveDeployRule: StageRule = {
  key: 'live-deploy',
  propose: (view, f) => {
    if (f.testerReleases > 0 || f.publicReleases > 0) return null;
    if (f.liveDeploys <= 0 || !isAhead(view, 'test')) return null;
    const to = ['test', 'deploy'].filter((k) => isAhead(view, k));
    return { to, reason: `운영·스토어 배포 성공이 ${f.liveDeploys}번 있어요 · 테스터에게만 냈으면 '테스트', 공개로 냈으면 '배포'예요`, sure: false };
  },
};

/** 스테이징·미리보기 배포만 있고 아직 테스트 앞이면 '테스트' */
const trialDeployRule: StageRule = {
  key: 'trial-deploy',
  propose: (view, f) => (f.trialDeploys > 0 && isAhead(view, 'test') ? { to: ['test'], reason: `스테이징·미리보기 배포 성공이 ${f.trialDeploys}번 있어요`, sure: false } : null),
};

/** PR이 머지된 task가 있는데 아직 개발 앞이면 '개발' */
const mergedRule: StageRule = {
  key: 'merged',
  propose: (view, f) => (f.mergedTasks > 0 && isAhead(view, 'develop') ? { to: ['develop'], reason: `PR이 머지된 task가 ${f.mergedTasks}개 있어요`, sure: false } : null),
};

/** 뒤쪽 단계 규칙부터 본다. 먼저 맞는 규칙이 이긴다 */
export const STAGE_RULES: readonly StageRule[] = [operatingRule, publicReleaseRule, testerReleaseRule, liveDeployRule, trialDeployRule, mergedRule];

/**
 * 규칙을 차례로 보고 첫 제안을 돌려준다
 * @param view 단계 목록과 현재 단계
 * @param facts 앱 신호
 * @param rules 볼 규칙 (기본 STAGE_RULES)
 */
export function proposeStage(view: StageView, facts: StageFacts, rules: readonly StageRule[] = STAGE_RULES): StageProposal | null {
  // 멈춤·보관한 앱은 단계를 제안하지 않는다
  if (facts.lifecycle === 'paused' || facts.lifecycle === 'archived') return null;
  for (const rule of rules) {
    const p = rule.propose(view, facts);
    if (p && p.to.length) return p;
  }
  return null;
}

/**
 * 화면에 보일 제안 (단계 이름을 붙인다)
 * @param view 단계 목록과 현재 단계
 * @param p 규칙의 제안
 */
export function toStageHint(view: StageView, p: StageProposal | null): StageHint | null {
  if (!p) return null;
  return { to: p.to.map((key) => ({ key, name: view.stages.find((s) => s.key === key)?.name ?? key })), reason: p.reason };
}
