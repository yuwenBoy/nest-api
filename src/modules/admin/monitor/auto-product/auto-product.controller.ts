import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { PlatformGuard } from '../../../common/auth/platform.guard';
import { CurrentUser } from '../../../common/collections-permission/decorators';
import { AutoProductService } from './auto-product.service';

@UseGuards(AuthGuard, PlatformGuard)
@Controller('auto-product')
export class AutoProductController {
  constructor(private readonly autoProductService: AutoProductService) {}

  /** 获取自动新增设置、门店商品数、待确认清单、执行记录 */
  @HttpCode(HttpStatus.OK)
  @Post('settings')
  async getSettings(@CurrentUser() user: any) {
    return await this.autoProductService.getSettings(user);
  }

  /** 保存自动新增设置 */
  @HttpCode(HttpStatus.OK)
  @Post('settings/save')
  async saveSettings(@CurrentUser() user: any, @Body() body: any) {
    return await this.autoProductService.saveSettings(user, body);
  }

  /** 立即生成一批待确认商品（不会直接上架） */
  @HttpCode(HttpStatus.OK)
  @Post('run')
  async runOnce(@CurrentUser() user: any) {
    return await this.autoProductService.runOnce(user);
  }

  /** 修改待确认商品的名称/价格/描述 */
  @HttpCode(HttpStatus.OK)
  @Post('pending/update')
  async updatePending(@CurrentUser() user: any, @Body() body: any) {
    return await this.autoProductService.updatePending(user, body);
  }

  /** 确认上架（指定 keys、单个 key 或 all=true） */
  @HttpCode(HttpStatus.OK)
  @Post('pending/confirm')
  async confirmPending(@CurrentUser() user: any, @Body() body: any) {
    return await this.autoProductService.confirmPending(user, body);
  }

  /** 丢弃待确认商品（不写入商品表） */
  @HttpCode(HttpStatus.OK)
  @Post('pending/discard')
  async discardPending(@CurrentUser() user: any, @Body() body: any) {
    return await this.autoProductService.discardPending(user, body);
  }
}
