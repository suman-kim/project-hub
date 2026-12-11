import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { ZodPipe } from '../../common/zod.pipe';
import { AppIconService } from './app-icon.service';
import { AppsService, toAppDto } from './apps.service';
import { createAppSchema, CreateAppInput, patchAppSchema, PatchAppInput } from './apps.schemas';

@Controller('api/apps')
export class AppsController {
  constructor(
    private readonly apps: AppsService,
    private readonly icons: AppIconService,
  ) {}

  @Get()
  async list() {
    return (await this.apps.list()).map(toAppDto);
  }

  @Post()
  async create(@Body(new ZodPipe(createAppSchema)) body: CreateAppInput) {
    // 저장소에 아이콘 그림이 있으면 등록할 때 바로 채운다
    return toAppDto(await this.icons.autoFill(await this.apps.create(body)));
  }

  @Patch(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(patchAppSchema)) body: PatchAppInput) {
    const { stageReason, ...input } = body;
    return toAppDto(await this.apps.update(id, input, 'me', { stageReason }));
  }
}
