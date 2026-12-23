import {
  Controller,
  Post,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ClientAuthGuard } from '../../../common/auth/client-auth.guard';
import { WechatPayCallbackGuard } from '../../../common/auth/wechat-pay-callback.guard';
import { CurrentUser } from '../../../common/collections-permission/decorators';
import { PayService } from '../service/pay.service';

@Controller('pay')
export class PayController {
  constructor(private readonly payService: PayService) {}

  /**
   * 统一支付接口
   *
   * 注意：客户端 JWT 载荷是 { userId, phone, userType }，并没有 id 字段。
   * 历史实现取 req.user.id 得到 undefined，TypeORM 会静默丢弃 where 中的
   * undefined 条件，等价于「不带归属限制地查询任意订单」，从而可以支付他人订单。
   * 这里必须取载荷中的 userId，归属校验在 PayService 内还会再做一次。
   */
  @UseGuards(ClientAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('unified')
  async unifiedPay(
    @Body() body: { orderId: number; payType?: string },
    @CurrentUser('userId') userId: number,
  ) {
    return this.payService.unifiedPay(
      body.orderId,
      body.payType || 'wechat',
      userId,
    );
  }

  /**
   * 模拟支付接口（用于测试自动接单功能）
   */
  @UseGuards(ClientAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('mock-pay')
  async mockPay(
    @Body() body: { orderId: number; payType?: string },
    @CurrentUser('userId') userId: number,
  ) {
    const payType = body.payType || 'wechat';
    return this.payService.payOrder(body.orderId, userId, payType);
  }

  /**
   * 微信支付回调
   *
   * 该接口由微信支付平台回调，不接受客户端用户调用：
   * - 不再挂 ClientAuthGuard（微信回调不会携带用户 JWT）
   * - 改由 WechatPayCallbackGuard 校验回调密钥
   */
  @UseGuards(WechatPayCallbackGuard)
  @Post('wechat')
  async wechatNotify(@Body() body) {
    return this.payService.handleWechatNotify(body);
  }
}
