import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, normalize, sep } from 'node:path';
import type { AppIconCandidateDto } from '@hub/shared';
import { HUB_CONFIG, HubConfig } from '../../config/hub-config';
import { DiskFileStore } from '../../common/stored-files';
import { findIconCandidates, ICON_TYPES, looksLikeImage, MAX_ICON_BYTES } from './app-icon-finder';
import type { App } from './app.entity';
import { AppsService } from './apps.service';

/**
 * 앱 아이콘 이미지. 내용은 ~/.hub/files/<uuid><확장자>에 두고 apps.icon_file에 저장 이름만 둔다.
 * 저장소의 파일은 복사해 둔다(저장소에서 지우거나 옮겨도 아이콘은 남는다).
 */
@Injectable()
export class AppIconService {
  private readonly log = new Logger(AppIconService.name);
  private readonly store: DiskFileStore;

  constructor(
    private readonly apps: AppsService,
    @Inject(HUB_CONFIG) config: HubConfig,
  ) {
    this.store = new DiskFileStore(join(config.hubHome, 'files'));
  }

  /**
   * 올린 이미지를 아이콘으로 정한다. 전 이미지는 지운다.
   * @param appId 앱 id
   * @param name 올린 파일 이름 (확장자로 형식을 정한다)
   * @param body 파일 내용
   */
  async upload(appId: number, name: string, body: Buffer): Promise<App> {
    const ext = extname(name).toLowerCase();
    if (!ICON_TYPES[ext]) throw new BadRequestException('아이콘은 png, jpg, webp, gif, svg, ico 그림만 올릴 수 있어요');
    if (body.length > MAX_ICON_BYTES) throw new BadRequestException('아이콘은 2MB까지 올릴 수 있어요');
    if (!looksLikeImage(body, ext)) throw new BadRequestException(`${ext.slice(1)} 그림 파일이 아니에요`);
    return this.replace(appId, this.store.put(body, `icon${ext}`));
  }

  /**
   * 저장소 안의 그림을 복사해 아이콘으로 정한다.
   * @param appId 앱 id
   * @param rel 앱 폴더 기준 상대 경로 (후보 목록의 path)
   */
  async fromRepo(appId: number, rel: string): Promise<App> {
    const app = await this.apps.get(appId);
    const file = this.repoFile(app, rel);
    const body = readFileSync(file);
    const ext = extname(file).toLowerCase();
    if (!looksLikeImage(body, ext)) throw new BadRequestException(`${ext.slice(1)} 그림 파일이 아니에요`);
    return this.replace(appId, this.store.put(body, `icon${ext}`));
  }

  /**
   * 아이콘 이미지를 지운다 (이모지는 그대로 둔다).
   * @param appId 앱 id
   */
  async remove(appId: number): Promise<App> {
    return this.replace(appId, null);
  }

  /**
   * 보낼 아이콘 파일. 없으면 404.
   * @param appId 앱 id
   */
  async open(appId: number): Promise<{ root: string; stored: string; type: string }> {
    const app = await this.apps.get(appId);
    if (!app.iconFile) throw new NotFoundException('아이콘 이미지가 없어요');
    return { root: this.store.dir, stored: app.iconFile, type: ICON_TYPES[extname(app.iconFile).toLowerCase()] ?? 'application/octet-stream' };
  }

  /**
   * 앱 폴더에서 찾은 아이콘 후보.
   * @param appId 앱 id
   */
  async candidates(appId: number): Promise<AppIconCandidateDto[]> {
    const app = await this.apps.get(appId);
    if (!app.repoPath) return [];
    return findIconCandidates(app.repoPath).map((c) => ({
      path: c.path,
      label: c.label,
      size: c.size,
      previewUrl: `/api/apps/${app.id}/icon/candidates/preview?path=${encodeURIComponent(c.path)}`,
    }));
  }

  /**
   * 후보 미리보기로 보낼 파일. 앱 폴더 밖이나 그림이 아닌 파일은 거절한다.
   * @param appId 앱 id
   * @param rel 앱 폴더 기준 상대 경로
   */
  async candidateFile(appId: number, rel: string): Promise<{ file: string; type: string }> {
    const file = this.repoFile(await this.apps.get(appId), rel);
    return { file, type: ICON_TYPES[extname(file).toLowerCase()] };
  }

  /**
   * 아이콘이 하나도 없는 앱이면 저장소에서 가장 알맞은 그림을 골라 채운다. 새 앱을 등록할 때 부른다.
   * 실패해도 앱 등록은 그대로 둔다.
   * @param app 막 등록한 앱
   */
  async autoFill(app: App): Promise<App> {
    if (app.iconFile || app.iconEmoji || !app.repoPath) return app;
    try {
      const [best] = findIconCandidates(app.repoPath, 1);
      return best ? await this.fromRepo(app.id, best.path) : app;
    } catch (e) {
      this.log.warn(`${app.code} 아이콘 자동 채우기 실패: ${(e as Error).message}`);
      return app;
    }
  }

  /** 저장 이름을 바꾸고 전 파일을 지운다 */
  private async replace(appId: number, stored: string | null): Promise<App> {
    try {
      const { app, previous } = await this.apps.setIconFile(appId, stored);
      if (previous && previous !== stored) this.store.remove(previous);
      return app;
    } catch (e) {
      if (stored) this.store.remove(stored); // 앱이 없는 등 저장에 실패하면 방금 쓴 파일을 남기지 않는다
      throw e;
    }
  }

  /**
   * 앱 폴더 안의 그림 파일 절대 경로. 심볼릭 링크나 ../로 밖을 가리키면 거절한다.
   * @param app 앱
   * @param rel 앱 폴더 기준 상대 경로
   */
  private repoFile(app: App, rel: string): string {
    if (!app.repoPath) throw new BadRequestException('앱 폴더(저장소 경로)가 없어요');
    if (!ICON_TYPES[extname(rel).toLowerCase()]) throw new BadRequestException('그림 파일이 아니에요');
    // 밖을 가리키는 경로는 파일이 있는지 보기 전에 거절한다 (앱 폴더 밖 파일이 있는지 알려 주지 않는다)
    const norm = normalize(rel);
    if (isAbsolute(norm) || norm === '..' || norm.startsWith(`..${sep}`)) throw new BadRequestException('앱 폴더 밖의 파일은 쓸 수 없어요');
    let root: string;
    let file: string;
    try {
      root = realpathSync(app.repoPath);
      file = realpathSync(join(root, rel));
    } catch {
      throw new NotFoundException(`파일이 없어요: ${rel}`);
    }
    if (!file.startsWith(root + sep)) throw new BadRequestException('앱 폴더 밖의 파일은 쓸 수 없어요');
    const st = statSync(file);
    if (!st.isFile()) throw new BadRequestException('파일이 아니에요');
    if (st.size > MAX_ICON_BYTES) throw new BadRequestException('아이콘은 2MB까지 쓸 수 있어요');
    return file;
  }
}
