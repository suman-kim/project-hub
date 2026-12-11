export const TASK_STATUSES = ['todo', 'doing', 'input', 'review', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const RUN_STATUSES = ['queued', 'running', 'input', 'done', 'failed', 'stopped'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const IDEA_STATUSES = ['pending', 'revising', 'approved', 'rejected'] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];

/** feature: 등록된 앱의 다음 기능 기획, app: 저장소 없이 구상하는 새 앱 기획 */
export const IDEA_KINDS = ['feature', 'app'] as const;
export type IdeaKind = (typeof IDEA_KINDS)[number];

export const TASK_SIZES = ['S', 'M', 'L'] as const;
export type TaskSize = (typeof TASK_SIZES)[number];

/** feature: 기능, bug: 버그, chore: 잡무 */
export const TASK_TYPES = ['feature', 'bug', 'chore'] as const;
export type TaskType = (typeof TASK_TYPES)[number];

/** claude: Hub runner나 Claude 세션이 하는 일, me: 사용자가 직접 할 일 */
export const TASK_ASSIGNEES = ['claude', 'me'] as const;
export type TaskAssignee = (typeof TASK_ASSIGNEES)[number];

export const BUG_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type BugSeverity = (typeof BUG_SEVERITIES)[number];

/** 앱 진행 상태. 사용자가 정한다 */
export const APP_LIFECYCLES = ['developing', 'operating', 'paused', 'archived'] as const;
export type AppLifecycle = (typeof APP_LIFECYCLES)[number];

/** 앱마다 바꿀 수 있는 개발 단계의 기본값 */
export const DEFAULT_STAGES: ReadonlyArray<{ key: string; name: string }> = [
  { key: 'plan', name: '기획' },
  { key: 'design', name: '디자인' },
  { key: 'develop', name: '개발' },
  { key: 'test', name: '테스트' },
  { key: 'deploy', name: '배포' },
  { key: 'operate', name: '운영' },
];

/**
 * 기본 단계마다 '들어가는 조건'. 에이전트가 다음 단계로 옮길 때와 화면 설명에 쓴다.
 * 앱마다 단계 설정에서 바꿀 수 있고(AppStage.enter), 비우면 이 값을 쓴다 (HB-56)
 */
export const DEFAULT_STAGE_ENTER: Readonly<Record<string, string>> = {
  plan: '앱을 등록했고 무엇을 만들지 정하는 중',
  design: '화면 시안·디자인 작업을 시작함',
  develop: '첫 기능 코드가 main에 머지됨',
  test: '테스터에게 처음 배포함 (TestFlight, 비공개 테스트, 스테이징)',
  deploy: '스토어 공개 출시 또는 정식 서비스 첫 배포',
  operate: '출시 뒤 사용자를 받으며 운영 중 (진행 상태 운영 중)',
};

/**
 * 단계에 들어가는 조건 글. 앱에서 정한 것이 없으면 기본 단계의 조건, 그것도 없으면 null
 * @param s 단계 (key, 이름, 앱에서 정한 조건)
 */
export function stageEnterOf(s: { key: string; enter?: string | null }): string | null {
  return s.enter?.trim() || DEFAULT_STAGE_ENTER[s.key] || null;
}

export const DEPLOY_ENVS = ['production', 'staging', 'development', 'preview', 'store'] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

/**
 * 배포가 누구에게 나갔는지 (HB-65). 주로 스토어 배포에 쓴다. 모르면 null.
 * internal: 내부 테스트(Play 내부 테스트, TestFlight 내부), closed: 비공개 테스트(Play alpha, TestFlight 외부),
 * public: 공개 출시(Play 프로덕션, App Store 출시)
 */
export const DEPLOY_AUDIENCES = ['internal', 'closed', 'public'] as const;
export type DeployAudience = (typeof DEPLOY_AUDIENCES)[number];

/** 화면에 보이는 대상 이름 */
export const DEPLOY_AUDIENCE_LABEL: Record<DeployAudience, string> = {
  internal: '내부 테스트',
  closed: '비공개 테스트',
  public: '공개 출시',
};

/**
 * 스토어 배포의 글(메모, 워크플로 이름)에서 대상을 짐작한다. 분명한 낱말이 없으면 null.
 * '비공개 테스트 빌드를 프로덕션에 올림'처럼 둘 다 있으면 공개 출시로 본다.
 * @param text 배포 메모나 환경 이름
 */
export function guessAudience(text: string | null | undefined): DeployAudience | null {
  const t = (text ?? '').toLowerCase();
  if (!t) return null;
  if (/프로덕션|production|정식 출시|공개 출시|app store 출시/.test(t)) return 'public';
  if (/비공개 테스트|closed test|alpha|알파|베타|beta|testflight/.test(t)) return 'closed';
  if (/내부 테스트|internal test|internal track/.test(t)) return 'internal';
  return null;
}

export const DEPLOY_STATUSES = ['queued', 'in_progress', 'success', 'failure', 'cancelled', 'inactive'] as const;
export type DeployStatus = (typeof DEPLOY_STATUSES)[number];

/** github_deployment: Railway·Vercel 등이 남긴 GitHub 배포 기록, workflow_run: GitHub Actions, manual: 화면, claude: MCP */
export const DEPLOY_SOURCES = ['github_deployment', 'workflow_run', 'manual', 'claude'] as const;
export type DeploySource = (typeof DEPLOY_SOURCES)[number];

export const ACTIVITY_ACTORS = ['me', 'claude', 'hub', 'github'] as const;
export type ActivityActor = (typeof ACTIVITY_ACTORS)[number];

export const SPEC_KINDS = ['spec', 'handoff'] as const;
export type SpecKind = (typeof SPEC_KINDS)[number];

export const SESSION_ORIGINS = ['local', 'hub'] as const;
export type SessionOrigin = (typeof SESSION_ORIGINS)[number];

// todo → doing ⇄ input → review → done. cancelled는 어느 상태에서든 갈 수 있다.
const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  todo: ['doing'],
  doing: ['input', 'review'],
  input: ['doing', 'review'],
  review: ['done'],
  done: [],
  cancelled: [],
};

// 내 할 일은 리뷰가 없다: todo ⇄ doing → done, todo → done, done → todo(다시 열기)
const MY_TODO_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  todo: ['doing', 'done'],
  doing: ['todo', 'done'],
  input: ['doing', 'done'],
  review: ['done'],
  done: ['todo'],
  cancelled: [],
};

/** 같은 상태로의 "전이"는 메모만 남기는 용도라 허용한다. */
export function canTransitionTask(from: TaskStatus, to: TaskStatus, assignee: TaskAssignee = 'claude'): boolean {
  if (from === to) return true;
  if (to === 'cancelled') return true;
  return (assignee === 'me' ? MY_TODO_TRANSITIONS : TASK_TRANSITIONS)[from].includes(to);
}

// queued → running ⇄ input → done / failed / stopped
const RUN_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  queued: ['running', 'stopped', 'failed'],
  running: ['input', 'done', 'failed', 'stopped'],
  input: ['running', 'stopped', 'failed'],
  done: [],
  failed: [],
  stopped: [],
};

// pending → revising(수정 요청으로 다음 버전 생성 중) → pending, pending → approved / rejected
const IDEA_TRANSITIONS: Record<IdeaStatus, readonly IdeaStatus[]> = {
  pending: ['revising', 'approved', 'rejected'],
  revising: ['pending'],
  approved: [],
  rejected: [],
};

export function canTransitionIdea(from: IdeaStatus, to: IdeaStatus): boolean {
  return IDEA_TRANSITIONS[from].includes(to);
}

export const RULE_SCOPES = ['global', 'app'] as const;
export type RuleScope = (typeof RULE_SCOPES)[number];

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  return from === to || RUN_TRANSITIONS[from].includes(to);
}
