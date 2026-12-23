import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';

/**
 * 微信支付回调守卫
 *
 * 背景：支付回调接口不接受客户端用户调用，否则任意登录用户都可以通过伪造
 * out_trade_no 把任意一笔订单置为「已支付」，与「支付他人订单」属于同一类越权。
 *
 * 当前商户号参数（appid / mchid / apiKey）仍是占位符，无法做微信支付官方验签，
 * 因此先用环境变量中的共享密钥做最小鉴权，并且默认关闭：
 * 未配置 WECHAT_PAY_CALLBACK_SECRET 时一律拒绝，避免留下「默认可伪造」的口子。
 *
 * TODO: 接入真实商户号后，替换为微信支付 V3 官方验签
 *       （Wechatpay-Signature / Wechatpay-Timestamp / Wechatpay-Nonce + 平台证书）
 */
@Injectable()
export class WechatPayCallbackGuard implements CanActivate {
  private readonly logger = new Logger('wechat-pay-callback.guard.ts');

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const expected = process.env.WECHAT_PAY_CALLBACK_SECRET;

    if (!expected) {
      this.logger.error(
        'WECHAT_PAY_CALLBACK_SECRET 未配置，已拒绝所有微信支付回调请求',
      );
      throw new HttpException(
        '微信支付回调未启用',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const provided = request.headers['x-pay-callback-secret'];
    if (!provided || provided !== expected) {
      this.logger.warn(
        `微信支付回调密钥校验失败: ${request.method} ${request.url}`,
      );
      throw new HttpException('回调鉴权失败', HttpStatus.UNAUTHORIZED);
    }

    return true;
  }
}
