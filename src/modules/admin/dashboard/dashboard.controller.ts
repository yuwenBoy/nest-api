import { Controller, Post, Req, UseGuards, HttpCode, HttpStatus } from '@nestjs/common';
import { AuthGuard } from '../../common/auth/auth.guard';
import { CurrentUser } from '../../common/collections-permission/decorators';
import { DashboardService } from './dashboard.service';

@UseGuards(AuthGuard)
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  /**
   * 首页聚合数据：根据登录用户类型返回商家端或系统管理员端首页数据
   */
  @HttpCode(HttpStatus.OK)
  @Post('home')
  async getHome(@CurrentUser() user: any, @Req() req: any) {
    return await this.dashboardService.getHomeData(user, req);
  }

  /**
   * 商家端门店配置完整度检查（顶部强制提示条）
   */
  @HttpCode(HttpStatus.OK)
  @Post('store-setup')
  async getStoreSetup(@CurrentUser() user: any, @Req() req: any) {
    return await this.dashboardService.getStoreSetupCheck(user, req);
  }
}
