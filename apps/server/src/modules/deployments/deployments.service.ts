import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DEPLOY_AUDIENCE_LABEL, guessAudience } from '@hub/shared';
import type { ActivityActor, DeployAudience, DeployEnv, DeploymentDto, DeploySource, DeployStatus } from '@hub/shared';
import { Repository } from 'typeorm';
import { ActivitiesService } from '../activities/activities.service';
import { App } from '../apps/app.entity';
import { ReposService } from '../repos/repos.service';
import { HubEventsService } from '../realtime/hub-events.service';
import { Deployment } from './deployment.entity';

export const DEPLOY_ENV_LABEL: Record<DeployEnv, string> = {
  production: '운영',
  staging: '스테이징',
  development: '개발',
  preview: '미리보기',
  store: '스토어',
};
export const DEPLOY_STATUS_LABEL: Record<DeployStatus, string> = {
  queued: '대기',
  in_progress: '진행 중',
  success: '성공',
  failure: '실패',
  cancelled: '취소',
  // Railway·Vercel은 새 배포가 나오면 예전 배포를 inactive로 바꾼다.
  inactive: '교체됨',
};

export function toDeploymentDto(d: Deployment, appCode: string): DeploymentDto {
  return {
    id: d.id,
    appCode,
    repoId: d.repoId,
    repoName: d.repo?.name ?? null,
    source: d.source,
    externalId: d.externalId,
    environment: d.environment,
    env: d.env,
    version: d.version,
    sha: d.sha,
    status: d.status,
    audience: d.audience ?? null,
    url: d.url,
    notes: d.notes,
    startedAt: d.startedAt?.toISOString() ?? null,
    finishedAt: d.finishedAt?.toISOString() ?? null,
  };
}

export interface DeployInput {
  env: DeployEnv;
  status: DeployStatus;
  environment?: string;
  version?: string | null;
  sha?: string | null;
  url?: string | null;
  notes?: string | null;
  /** 배포한 저장소 id. 안 주면(undefined) 저장소가 하나뿐인 앱은 그 저장소로 남긴다. null이면 '앱 전체' 기록이다 */
  repoId?: number | null;
  /** 누구에게 나갔는지. 안 주면(undefined) 스토어 배포는 메모에서 짐작한다. null이면 '모름'으로 둔다 (HB-65) */
  audience?: DeployAudience | null;
}

/**
 * 새 배포의 대상. 준 값이 있으면 그것을, 없으면 스토어 배포일 때만 글에서 짐작한다.
 * 서버·웹의 운영 배포는 누구에게 나갔다고 말할 수 없어 비워 둔다.
 * @param env 배포 환경
 * @param given 받은 대상 (undefined면 고르지 않은 것)
 * @param text 짐작에 쓸 글 (메모, 워크플로 이름)
 */
export function audienceFor(env: DeployEnv, given: DeployAudience | null | undefined, text: string | null | undefined): DeployAudience | null {
  if (given !== undefined) return given;
  return env === 'store' ? guessAudience(text) : null;
}

/** 배포 기록. GitHub에서 가져온 것과 직접 남긴 것을 같은 곳에 둔다 */
@Injectable()
export class DeploymentsService {
  constructor(
    @InjectRepository(Deployment) private readonly repo: Repository<Deployment>,
    private readonly activities: ActivitiesService,
    private readonly events: HubEventsService,
    private readonly repos: ReposService,
  ) {}

  list(appId: number, q: { env?: DeployEnv; repoId?: number; limit: number }): Promise<Deployment[]> {
    const qb = this.repo
      .createQueryBuilder('d')
      .leftJoinAndSelect('d.repo', 'repo')
      .where('d.app_id = :appId', { appId })
      .orderBy('COALESCE(d.started_at, d.created_at)', 'DESC')
      .limit(q.limit);
    if (q.env) qb.andWhere('d.env = :env', { env: q.env });
    if (q.repoId) qb.andWhere('d.repo_id = :repoId', { repoId: q.repoId });
    return qb.getMany();
  }

  /** 저장소·환경마다 가장 최근 배포 하나 */
  async latest(appId: number): Promise<Deployment[]> {
    const ids: Array<{ id: number }> = await this.repo.query(
      `SELECT DISTINCT ON (COALESCE(repo_id, 0), env) id FROM deployments WHERE app_id = $1
       ORDER BY COALESCE(repo_id, 0), env, COALESCE(started_at, created_at) DESC`,
      [appId],
    );
    if (!ids.length) return [];
    return this.repo
      .createQueryBuilder('d')
      .leftJoinAndSelect('d.repo', 'repo')
      .where('d.id IN (:...ids)', { ids: ids.map((r) => r.id) })
      .orderBy("CASE d.env WHEN 'production' THEN 0 WHEN 'store' THEN 1 WHEN 'staging' THEN 2 ELSE 3 END", 'ASC')
      .getMany();
  }

  /** 화면이나 Claude가 직접 남기는 배포 (GitHub에 남지 않는 스토어 제출 등) */
  async record(app: App, input: DeployInput, actor: ActivityActor): Promise<Deployment> {
    const source = actor === 'claude' ? 'claude' : 'manual';
    const now = new Date();
    const saved = await this.repo.save(
      this.repo.create({
        appId: app.id,
        repoId: await this.repoIdFor(app, input.repoId),
        source,
        externalId: `${source}-${randomUUID()}`,
        environment: input.environment ?? DEPLOY_ENV_LABEL[input.env],
        env: input.env,
        status: input.status,
        audience: audienceFor(input.env, input.audience, input.notes),
        version: input.version ?? null,
        sha: input.sha ?? null,
        url: input.url ?? null,
        notes: input.notes ?? null,
        startedAt: now,
        finishedAt: ['success', 'failure', 'cancelled'].includes(input.status) ? now : null,
      }),
    );
    return this.afterChange(saved.id, app.code, actor, null);
  }

  /**
   * 직접 남기는 배포의 저장소. 저장소가 하나뿐인 앱은 저장소를 빼고 남겨도 그 저장소로 둔다.
   * 그러지 않으면 '최근 배포 상태' 표에 같은 저장소의 기록이 두 줄로 갈라진다(HB-57).
   * @param app 앱
   * @param repoId 받은 저장소 id. undefined면 고르지 않은 것, null이면 일부러 '앱 전체'로 고른 것
   */
  private async repoIdFor(app: App, repoId: number | null | undefined): Promise<number | null> {
    if (repoId !== undefined) return repoId;
    const repos = await this.repos.list(app.id);
    return repos.length === 1 ? repos[0].id : null;
  }

  async update(id: number, appCode: string, input: Partial<DeployInput>, actor: ActivityActor): Promise<Deployment> {
    const d = await this.get(id);
    const before = d.status;
    Object.assign(d, input);
    if (input.status && ['success', 'failure', 'cancelled'].includes(input.status) && !d.finishedAt) d.finishedAt = new Date();
    await this.repo.save(d);
    return this.afterChange(d.id, appCode, actor, before);
  }

  findExternal(source: DeploySource, externalId: string): Promise<Deployment | null> {
    return this.repo.findOneBy({ source, externalId });
  }

  /** GitHub에서 가져온 배포를 넣거나 상태를 바꾼다. 히스토리 시각은 배포가 일어난 시각이다 */
  async upsertExternal(
    app: App,
    input: DeployInput & { source: DeploySource; externalId: string; environment: string; startedAt: Date; finishedAt: Date | null },
  ): Promise<Deployment> {
    const known = await this.findExternal(input.source, input.externalId);
    // 대상은 처음 가져올 때만 워크플로 이름에서 짐작한다. 그 뒤에는 사용자가 고친 값을 덮어쓰지 않는다.
    const created = known ? null : this.repo.create({ appId: app.id, audience: audienceFor(input.env, input.audience, input.environment) });
    const saved = await this.repo.save(Object.assign(known ?? created!, input));
    return this.afterChange(saved.id, app.code, 'github', known?.status ?? null);
  }

  async get(id: number): Promise<Deployment> {
    const d = await this.repo.findOne({ where: { id }, relations: { repo: true } });
    if (!d) throw new NotFoundException(`배포 ${id}가 없다`);
    return d;
  }

  /** 상태가 새로 생기거나 바뀌면 히스토리와 실시간 이벤트로 알린다 */
  private async afterChange(id: number, appCode: string, actor: ActivityActor, before: DeployStatus | null): Promise<Deployment> {
    const d = await this.get(id);
    this.events.emit('deployment.updated', { deployment: toDeploymentDto(d, appCode) });
    if (before !== d.status) {
      const what = [DEPLOY_ENV_LABEL[d.env], d.version ?? d.sha?.slice(0, 7), d.audience ? `[${DEPLOY_AUDIENCE_LABEL[d.audience]}]` : null, d.repo ? `(${d.repo.name})` : null].filter(Boolean).join(' ');
      await this.activities.record({
        appId: d.appId, kind: 'deploy', actor, refType: 'deployment', refId: String(d.id),
        at: d.source === 'github_deployment' || d.source === 'workflow_run' ? (d.finishedAt ?? d.startedAt ?? undefined) : undefined,
        summary: `배포 ${DEPLOY_STATUS_LABEL[d.status]} · ${what}${d.notes ? `: ${d.notes}` : ''}`,
        data: { env: d.env, status: d.status, version: d.version, source: d.source, audience: d.audience },
      });
    }
    return d;
  }
}
