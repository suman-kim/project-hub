import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { sep } from 'node:path';
import { Repository } from 'typeorm';
import type { ActivityActor, AppDto, AppLifecycle } from '@hub/shared';
import { ActivitiesService } from '../activities/activities.service';
import { HubEventsService } from '../realtime/hub-events.service';
import { App } from './app.entity';
import { CreateAppInput, UpdateAppInput } from './apps.schemas';
import { proposeStage } from './stage-rules';

/** update의 덧붙임 옵션 */
export interface UpdateAppOptions {
  /** 단계를 옮긴 이유. 단계 기록(히스토리)에 남는다 */
  stageReason?: string;
}

export function toAppDto(app: App): AppDto {
  return {
    id: app.id,
    code: app.code,
    name: app.name,
    repoPath: app.repoPath,
    defaultBranch: app.defaultBranch,
    folderNames: app.folderNames,
    setupCmd: app.setupCmd,
    ideaCron: app.ideaCron,
    guardEnabled: app.guardEnabled,
    directionNote: app.directionNote,
    allowedTools: app.allowedTools,
    checkCmd: app.checkCmd,
    worktreeRoot: app.worktreeRoot,
    nextTaskSeq: app.nextTaskSeq,
    description: app.description,
    links: app.links ?? {},
    stack: app.stack,
    stages: app.stages,
    stage: app.stage,
    lifecycle: app.lifecycle,
    iconEmoji: app.iconEmoji ?? null,
    // 저장 이름이 바뀌면 주소도 바뀌어 브라우저 캐시가 새 그림을 받는다
    iconUrl: app.iconFile ? `/api/apps/${app.id}/icon?v=${app.iconFile.slice(0, 8)}` : null,
  };
}

export const LIFECYCLE_LABEL: Record<AppLifecycle, string> = { developing: '개발 중', operating: '운영 중', paused: '멈춤', archived: '보관' };

/**
 * 경로 조각을 뒤에서부터 보며 앱 폴더(repo_path)나 folder_names와 맞는 앱을 찾는다.
 * worktree(~/.hub/worktrees/<app>/<task>)나 저장소 안 하위 폴더에서도 찾을 수 있다.
 * 폴더 이름이 folder_names에 없어도 앱 폴더 안이면 그 앱이다.
 */
export function matchAppByPath<T extends Pick<App, 'folderNames'> & Partial<Pick<App, 'repoPath'>>>(apps: T[], cwd: string): T | null {
  const parts = cwd.split(sep).filter(Boolean);
  const trim = (p: string) => (p.length > 1 && p.endsWith(sep) ? p.slice(0, -1) : p);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const dir = sep + parts.slice(0, i + 1).join(sep);
    const found = apps.find((a) => a.repoPath && trim(a.repoPath) === dir) ?? apps.find((a) => a.folderNames.includes(parts[i]));
    if (found) return found;
  }
  return null;
}

@Injectable()
export class AppsService {
  constructor(
    @InjectRepository(App) private readonly repo: Repository<App>,
    private readonly events: HubEventsService,
    private readonly activities: ActivitiesService,
  ) {}

  list(): Promise<App[]> {
    return this.repo.find({ order: { id: 'ASC' } });
  }

  async get(id: number): Promise<App> {
    const app = await this.repo.findOneBy({ id });
    if (!app) throw new NotFoundException(`앱 ${id}이 없다`);
    return app;
  }

  async getByCode(code: string): Promise<App> {
    const app = await this.repo.findOneBy({ code: code.toUpperCase() });
    if (!app) throw new NotFoundException(`앱 ${code}가 없다`);
    return app;
  }

  async create(input: CreateAppInput): Promise<App> {
    if (await this.repo.existsBy({ code: input.code })) throw new ConflictException(`앱 ${input.code}가 이미 있다`);
    if (input.stage && input.stages && !input.stages.some((s) => s.key === input.stage)) {
      throw new BadRequestException(`단계 ${input.stage}가 단계 목록에 없다`);
    }
    const app = await this.repo.save(this.repo.create({ ...input, folderNames: input.folderNames ?? [] }));
    this.events.emit('app.updated', { app: toAppDto(app) });
    await this.activities.record({ appId: app.id, kind: 'app.created', actor: 'me', summary: `앱 등록: ${app.code} ${app.name}` });
    return app;
  }

  /**
   * 단계 목록을 바꾸면 없어진 단계에 묶인 task는 "단계 없음"이 되고, 현재 단계가 없어지면 비운다.
   * 단계·진행 상태가 바뀌면 히스토리에 남긴다.
   */
  async update(id: number, input: UpdateAppInput, actor: ActivityActor = 'me', opts: UpdateAppOptions = {}): Promise<App> {
    const app = await this.get(id);
    const before = { stage: app.stage, lifecycle: app.lifecycle, stages: app.stages };
    const stages = input.stages ?? app.stages;
    if (input.stage && !stages.some((s) => s.key === input.stage)) throw new BadRequestException(`단계 ${input.stage}가 단계 목록에 없다`);

    Object.assign(app, input);
    if (input.stages) {
      const keys = input.stages.map((s) => s.key);
      const removed = before.stages.map((s) => s.key).filter((k) => !keys.includes(k));
      if (removed.length) await this.repo.query('UPDATE tasks SET stage = NULL WHERE app_id = $1 AND stage = ANY($2)', [app.id, removed]);
      if (app.stage && !keys.includes(app.stage)) app.stage = null;
    }
    // 단계를 옮긴 이유. 진행 상태를 '운영 중'으로 바꾸면 단계도 '운영'으로 옮긴다(단계를 함께 보내지 않았을 때, 앞으로만, HB-56)
    let stageReason = opts.stageReason?.trim() || null;
    if (input.lifecycle && input.lifecycle !== before.lifecycle && input.stage === undefined) {
      const sure = proposeStage({ stages: app.stages, stage: app.stage }, { lifecycle: input.lifecycle, mergedTasks: 0, liveDeploys: 0, testerReleases: 0, publicReleases: 0, trialDeploys: 0 });
      if (sure?.sure) {
        app.stage = sure.to[0];
        stageReason = sure.reason;
      }
    }
    const saved = await this.repo.save(app);
    this.events.emit('app.updated', { app: toAppDto(saved) });

    const nameOf = (key: string | null, list = saved.stages) => (key ? (list.find((s) => s.key === key)?.name ?? key) : '없음');
    if (input.stages && JSON.stringify(input.stages) !== JSON.stringify(before.stages)) {
      await this.activities.record({
        appId: saved.id, kind: 'app.stages', actor,
        summary: `단계 목록 변경: ${saved.stages.map((s) => s.name).join(' → ')}`,
        data: { before: before.stages, after: saved.stages },
      });
    }
    if (saved.stage !== before.stage) {
      await this.activities.record({
        appId: saved.id, kind: 'app.stage', actor,
        summary: `단계 이동: ${nameOf(before.stage, before.stages)} → ${nameOf(saved.stage)}${stageReason ? ` · ${stageReason.slice(0, 200)}` : ''}`,
        data: { from: before.stage, to: saved.stage, reason: stageReason },
      });
    }
    if (saved.lifecycle !== before.lifecycle) {
      await this.activities.record({
        appId: saved.id, kind: 'app.lifecycle', actor,
        summary: `진행 상태: ${LIFECYCLE_LABEL[before.lifecycle]} → ${LIFECYCLE_LABEL[saved.lifecycle]}`,
        data: { from: before.lifecycle, to: saved.lifecycle },
      });
    }
    return saved;
  }

  /**
   * 에이전트(Claude)가 단계를 옮긴다. 앞으로만 옮기고, 뒤로 돌리는 것은 사용자만 한다 (HB-56)
   * @param id 앱 id
   * @param key 옮길 단계 key
   * @param reason 옮기는 이유. 단계 기록에 남는다
   * @param actor 누가 옮기는지
   * @returns 앱과 실제로 옮겼는지 (이미 그 단계면 moved false)
   */
  async advanceStage(id: number, key: string, reason: string | null, actor: ActivityActor): Promise<{ app: App; moved: boolean }> {
    const app = await this.get(id);
    const to = app.stages.findIndex((s) => s.key === key);
    if (to < 0) throw new BadRequestException(`단계 ${key}가 단계 목록에 없다 (${app.stages.map((s) => s.key).join(', ')})`);
    const cur = app.stage ? app.stages.findIndex((s) => s.key === app.stage) : -1;
    if (to === cur) return { app, moved: false };
    if (to < cur) throw new BadRequestException(`단계를 뒤로(${app.stages[cur].name} → ${app.stages[to].name}) 옮기는 것은 사용자만 한다. 지금 단계는 ${app.stages[cur].name}다`);
    return { app: await this.update(id, { stage: key }, actor, { stageReason: reason ?? undefined }), moved: true };
  }

  /**
   * 아이콘 이미지 저장 이름을 바꾸고 화면에 알린다. 파일 자체는 AppIconService가 다룬다.
   * @param id 앱 id
   * @param iconFile 새 저장 이름. null이면 이미지 없음
   * @returns 저장한 앱과 바뀌기 전 저장 이름 (지울 파일)
   */
  async setIconFile(id: number, iconFile: string | null): Promise<{ app: App; previous: string | null }> {
    const app = await this.get(id);
    const previous = app.iconFile;
    app.iconFile = iconFile;
    const saved = await this.repo.save(app);
    this.events.emit('app.updated', { app: toAppDto(saved) });
    return { app: saved, previous };
  }

  async findByCwd(cwd: string): Promise<App | null> {
    if (!cwd) return null;
    return matchAppByPath(await this.list(), cwd);
  }
}
