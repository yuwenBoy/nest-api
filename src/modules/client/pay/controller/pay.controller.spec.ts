import { ExecutionContext, INestApplication, Module } from '@nestjs/common';
import { RouterModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { PayController } from './pay.controller';
import { PayService } from '../service/pay.service';
import { ClientAuthGuard } from '../../../common/auth/client-auth.guard';
import { WechatPayCallbackGuard } from '../../../common/auth/wechat-pay-callback.guard';

const payServiceMock = {
  unifiedPay: jest.fn(),
  payOrder: jest.fn(),
  handleWechatNotify: jest.fn(),
};

/**
 * 与生产环境保持一致的路由结构：
 * PayModule 通过 RouterModule 注册在 'client' 前缀下，
 * 因此线上真实路径是 /basic-api/client/pay/*。
 */
@Module({
  imports: [RouterModule.register([{ path: 'client', module: PayTestModule }])],
  controllers: [PayController],
  providers: [
    { provide: PayService, useValue: payServiceMock },
    WechatPayCallbackGuard,
  ],
})
class PayTestModule {}

describe('PayController 支付接口归属校验（越权防护集成测试）', () => {
  const OWNER_ID = 198;
  const ORDER_ID = 19;

  let app: INestApplication;
  let injectedUser: any;

  beforeEach(async () => {
    payServiceMock.unifiedPay
      .mockReset()
      .mockResolvedValue({ success: true, message: 'ok' });
    payServiceMock.payOrder
      .mockReset()
      .mockResolvedValue({ success: true, message: 'ok' });
    payServiceMock.handleWechatNotify
      .mockReset()
      .mockResolvedValue({ code: 0, message: '成功' });

    const moduleRef = await Test.createTestingModule({
      imports: [PayTestModule],
    })
      .overrideGuard(ClientAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          // 模拟 ClientAuthGuard：request.user = JWT 解出来的载荷
          context.switchToHttp().getRequest().user = injectedUser;
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('basic-api');
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    delete process.env.WECHAT_PAY_CALLBACK_SECRET;
  });

  describe('POST /client/pay/unified', () => {
    it('从 JWT 载荷取 userId 传给服务层（载荷中并没有 id 字段）', async () => {
      // 真实客户端 JWT 载荷：user.service.ts 签发的就是这三个字段
      injectedUser = { userId: OWNER_ID, phone: '15120079153', userType: 1 };

      await request(app.getHttpServer())
        .post('/basic-api/client/pay/unified')
        .send({ orderId: ORDER_ID, payType: 'wechat' })
        .expect(200);

      expect(payServiceMock.unifiedPay).toHaveBeenCalledWith(
        ORDER_ID,
        'wechat',
        OWNER_ID,
      );
    });

    it('不会退回到使用载荷里的 id 字段', async () => {
      injectedUser = {
        id: 7,
        userId: OWNER_ID,
        phone: '15120079153',
        userType: 1,
      };

      await request(app.getHttpServer())
        .post('/basic-api/client/pay/unified')
        .send({ orderId: ORDER_ID, payType: 'wechat' })
        .expect(200);

      expect(payServiceMock.unifiedPay).toHaveBeenCalledWith(
        ORDER_ID,
        'wechat',
        OWNER_ID,
      );
      expect(payServiceMock.unifiedPay).not.toHaveBeenCalledWith(
        ORDER_ID,
        'wechat',
        7,
      );
    });

    it('载荷中没有 userId 时不会伪造用户标识，交由服务层拒绝', async () => {
      injectedUser = { phone: '15120079153', userType: 1 };

      await request(app.getHttpServer())
        .post('/basic-api/client/pay/unified')
        .send({ orderId: ORDER_ID, payType: 'wechat' })
        .expect(200);

      const callArgs = payServiceMock.unifiedPay.mock.calls[0];
      expect(callArgs[2]).toBeUndefined();
    });

    it('未指定 payType 时默认走 wechat', async () => {
      injectedUser = { userId: OWNER_ID, phone: '15120079153', userType: 1 };

      await request(app.getHttpServer())
        .post('/basic-api/client/pay/unified')
        .send({ orderId: ORDER_ID })
        .expect(200);

      expect(payServiceMock.unifiedPay).toHaveBeenCalledWith(
        ORDER_ID,
        'wechat',
        OWNER_ID,
      );
    });
  });

  describe('POST /client/pay/mock-pay', () => {
    it('同样使用载荷中的 userId', async () => {
      injectedUser = { userId: OWNER_ID, phone: '15120079153', userType: 1 };

      await request(app.getHttpServer())
        .post('/basic-api/client/pay/mock-pay')
        .send({ orderId: ORDER_ID, payType: 'wechat' })
        .expect(200);

      expect(payServiceMock.payOrder).toHaveBeenCalledWith(
        ORDER_ID,
        OWNER_ID,
        'wechat',
      );
    });
  });

  describe('POST /client/pay/wechat 支付回调', () => {
    it('未配置回调密钥时一律拒绝，且不会进入服务层', async () => {
      delete process.env.WECHAT_PAY_CALLBACK_SECRET;

      await request(app.getHttpServer())
        .post('/basic-api/client/pay/wechat')
        .send({ out_trade_no: 'NO202612230001' })
        .expect(503);

      expect(payServiceMock.handleWechatNotify).not.toHaveBeenCalled();
    });

    it('回调密钥不正确时拒绝，且不会进入服务层', async () => {
      process.env.WECHAT_PAY_CALLBACK_SECRET = 'right-secret';

      await request(app.getHttpServer())
        .post('/basic-api/client/pay/wechat')
        .set('x-pay-callback-secret', 'wrong-secret')
        .send({ out_trade_no: 'NO202612230001' })
        .expect(401);

      expect(payServiceMock.handleWechatNotify).not.toHaveBeenCalled();
    });

    it('回调密钥正确时放行', async () => {
      process.env.WECHAT_PAY_CALLBACK_SECRET = 'right-secret';

      await request(app.getHttpServer())
        .post('/basic-api/client/pay/wechat')
        .set('x-pay-callback-secret', 'right-secret')
        .send({ out_trade_no: 'NO202612230001' })
        .expect(201);

      expect(payServiceMock.handleWechatNotify).toHaveBeenCalled();
    });
  });
});
