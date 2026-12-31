import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { PlatformGuard } from '../../../common/auth/platform.guard';
import {
  ApiAuth,
  CurrentUser,
  PermissionModule,
} from '../../../common/collections-permission/decorators';
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';
import { PlatformOrderService } from '../service/platformOrder.service';

@SkipLog()
@ApiTags('平台订单管理')
@ApiBearerAuth()
@PermissionModule('平台订单')
@UseGuards(AuthGuard, PlatformGuard)
@ApiAuth()
@Controller('platform/order')
export class PlatformOrderController {
  constructor(private readonly platformOrderService: PlatformOrderService) {}

  @ApiOperation({ summary: '平台订单列表（全平台）' })
  @HttpCode(HttpStatus.OK)
  @Post('list')
  getOrders(@Body() body: any, @CurrentUser() userInfo: any) {
    return this.platformOrderService.getOrders(body, userInfo);
  }

  @ApiOperation({ summary: '平台订单状态统计' })
  @HttpCode(HttpStatus.OK)
  @Post('statistics')
  getStatistics(@Body() body: any, @CurrentUser() userInfo: any) {
    return this.platformOrderService.getStatistics(body, userInfo);
  }

  @ApiOperation({ summary: '平台订单详情' })
  @HttpCode(HttpStatus.OK)
  @Post('detail')
  getDetail(@Body() body: any, @CurrentUser() userInfo: any) {
    return this.platformOrderService.getDetail(body?.orderId, userInfo);
  }

  @ApiOperation({ summary: '平台订单筛选选项（商家/门店）' })
  @HttpCode(HttpStatus.OK)
  @Post('options')
  getFilterOptions(@CurrentUser() userInfo: any) {
    return this.platformOrderService.getFilterOptions(userInfo);
  }
}
