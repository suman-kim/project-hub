import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { basename, dirname } from 'node:path';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { readUpload } from '../../common/stored-files';
import { MAX_ICON_BYTES } from './app-icon-finder';
import { AppIconService } from './app-icon.service';
import { toAppDto } from './apps.service';

/** 올린 파일 이름 (확장자로 형식을 정한다) */
const nameSchema = z.string().trim().min(1, '파일 이름(name)이 필요하다').max(300);
/** 앱 폴더 기준 상대 경로 */
const pathSchema = z.string().trim().min(1, '경로(path)가 필요하다').max(1000);
const fromRepoSchema = z.object({ path: pathSchema });

/**
 * 그림 응답 공통 헤더. 대시보드와 같은 출처라서, 주소를 직접 열어도 svg 속 스크립트가 돌지 않게 CSP sandbox를 건다.
 * @param res 응답
 * @param type Content-Type
 * @param cache 캐시 방식 (아이콘은 주소에 버전이 있어 오래 둔다)
 */
function imageHeaders(res: Response, type: string, cache: string): void {
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
  res.setHeader('Cache-Control', cache);
}

/** 앱 아이콘: 이미지 올리기·지우기, 저장소에서 찾기. 이모지는 PATCH /api/apps/:id의 iconEmoji로 바꾼다 */
@Controller('api/apps/:id/icon')
export class AppIconController {
  constructor(private readonly icons: AppIconService) {}

  /** 아이콘 이미지. 주소의 ?v=가 바뀌면 새 그림이라 1년 캐시해도 된다 */
  @Get()
  async file(@Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const { root, stored, type } = await this.icons.open(id);
    imageHeaders(res, type, 'private, max-age=31536000, immutable');
    // ~/.hub처럼 점으로 시작하는 폴더도 열리게 root를 따로 준다
    res.sendFile(stored, { root });
  }

  /** 이미지 올리기. 본문은 파일 바이트 그대로, 이름은 ?name= */
  @Put()
  async upload(@Param('id', ParseIntPipe) id: number, @Query('name', new ZodPipe(nameSchema)) name: string, @Req() req: Request) {
    return toAppDto(await this.icons.upload(id, name, await readUpload(req, MAX_ICON_BYTES)));
  }

  /** 이미지 지우기 (이모지는 남긴다) */
  @Delete()
  async remove(@Param('id', ParseIntPipe) id: number) {
    return toAppDto(await this.icons.remove(id));
  }

  /** 앱 폴더에서 찾은 아이콘 후보. 좋은 것부터 */
  @Get('candidates')
  candidates(@Param('id', ParseIntPipe) id: number) {
    return this.icons.candidates(id);
  }

  /** 후보 미리보기 */
  @Get('candidates/preview')
  async preview(@Param('id', ParseIntPipe) id: number, @Query('path', new ZodPipe(pathSchema)) path: string, @Res() res: Response) {
    const { file, type } = await this.icons.candidateFile(id, path);
    imageHeaders(res, type, 'private, no-cache');
    // 앱 폴더 경로에 점으로 시작하는 폴더(~/.hub 등)가 있어도 열리게 root를 파일 폴더로 준다
    res.sendFile(basename(file), { root: dirname(file) });
  }

  /** 저장소의 그림을 복사해 아이콘으로 */
  @Post('from-repo')
  async fromRepo(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(fromRepoSchema)) body: z.infer<typeof fromRepoSchema>) {
    return toAppDto(await this.icons.fromRepo(id, body.path));
  }
}
