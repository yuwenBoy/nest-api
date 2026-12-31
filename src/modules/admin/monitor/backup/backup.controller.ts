import { Body, Controller, HttpCode, HttpStatus, Post, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { PlatformGuard } from '../../../common/auth/platform.guard';
import { CurrentUser } from '../../../common/collections-permission/decorators';
import { BackupService } from './backup.service';

@UseGuards(AuthGuard, PlatformGuard)
@Controller('backup')
export class BackupController {
  constructor(private readonly backupService: BackupService) {}

  /** 备份列表 */
  @HttpCode(HttpStatus.OK)
  @Post('list')
  async list(@CurrentUser() user: any) {
    return await this.backupService.list(user);
  }

  /** 立即执行全库备份 */
  @HttpCode(HttpStatus.OK)
  @Post('create')
  async create(@CurrentUser() user: any) {
    return await this.backupService.create(user);
  }

  /** 下载备份文件 */
  @HttpCode(HttpStatus.OK)
  @Post('download')
  async download(
    @CurrentUser() user: any,
    @Body() body: { fileName: string },
    @Res() res: Response,
  ) {
    this.backupService.download(user, body?.fileName, res);
  }

  /** 删除备份文件 */
  @HttpCode(HttpStatus.OK)
  @Post('delete')
  async delete(@CurrentUser() user: any, @Body() body: { fileName: string }) {
    return this.backupService.delete(user, body?.fileName);
  }

  /** 获取自动备份设置 */
  @HttpCode(HttpStatus.OK)
  @Post('settings')
  async getSettings(@CurrentUser() user: any) {
    return this.backupService.getSettings(user);
  }

  /** 保存自动备份设置 */
  @HttpCode(HttpStatus.OK)
  @Post('settings/save')
  async saveSettings(@CurrentUser() user: any, @Body() body: any) {
    return this.backupService.saveSettings(user, body);
  }
}
