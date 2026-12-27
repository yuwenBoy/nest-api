import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { CurrentUser } from '../../../common/collections-permission/decorators';
import { UpdateOrderSettingDto } from '../dto/order-setting.dto';
import { OrderSettingService } from '../service/order-setting.service';

@UseGuards(AuthGuard)
@Controller('merchant/order-setting')
export class OrderSettingController {
  constructor(private readonly orderSettingService: OrderSettingService) {}

  @HttpCode(HttpStatus.OK)
  @Post('get')
  async getSetting(
    @Body() body: { storeId: number },
    @CurrentUser() user: any,
  ) {
    const storeId = Number(body?.storeId);
    if (!storeId) return { success: false, message: '缺少门店ID' };
    await this.orderSettingService.assertStoreAccess(user, storeId);
    const setting = await this.orderSettingService.getSetting(storeId);
    return { success: true, result: setting };
  }

  @HttpCode(HttpStatus.OK)
  @Post('save')
  async saveSetting(
    @Body() body: UpdateOrderSettingDto,
    @CurrentUser() user: any,
  ) {
    const storeId = Number(body?.storeId);
    if (!storeId) return { success: false, message: '缺少门店ID' };
    await this.orderSettingService.assertStoreAccess(user, storeId);
    const setting = await this.orderSettingService.saveSetting(body);
    return { success: true, result: setting, message: '订单设置已保存' };
  }

  /** 手动触发一次超时/自动接单扫描（自测用） */
  @HttpCode(HttpStatus.OK)
  @Post('run-once')
  async runOnce(@CurrentUser() user: any) {
    const result = await this.orderSettingService.runOnce(user);
    return { success: true, result };
  }
}
