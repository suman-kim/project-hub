import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppIconController } from './app-icon.controller';
import { AppIconService } from './app-icon.service';
import { App } from './app.entity';
import { AppsController } from './apps.controller';
import { AppsService } from './apps.service';

@Module({
  imports: [TypeOrmModule.forFeature([App])],
  controllers: [AppsController, AppIconController],
  providers: [AppsService, AppIconService],
  exports: [AppsService, AppIconService],
})
export class AppsModule {}
