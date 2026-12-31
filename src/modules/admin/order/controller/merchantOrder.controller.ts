import {
  Controller,
  Post,
  Body,
  Req,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/typeorm';
import { Connection } from 'typeorm';
import { MerchantOrderService } from '../service/merchantOrder.service';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { CurrentUser } from '../../../common/collections-permission/decorators';
import {
  assertOrderStoreAccess,
  assertSameStore,
  assertStoreAccess,
} from '../../../../utils/store-access';

@UseGuards(AuthGuard)
@Controller('merchant/order')
export class MerchantOrderController {
  constructor(
    private readonly merchantOrderService: MerchantOrderService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /** 所有订单接口均按登录用户校验门店归属，不信任 body 里的 storeId */
  private async assertScope(
    req: any,
    body: { storeId?: any; orderId?: any },
  ): Promise<void> {
    const headerStoreId = Array.isArray(req.headers['x-store-id'])
      ? req.headers['x-store-id'][0]
      : req.headers['x-store-id'];
    const user = req.user;
    if (body && body.orderId !== undefined && body.orderId !== null) {
      const order = await assertOrderStoreAccess(
        this.connection,
        user,
        body.orderId,
        headerStoreId,
      );
      assertSameStore(body.storeId, order.storeId);
      return;
    }
    await assertStoreAccess(this.connection, user, body?.storeId, headerStoreId);
  }

  /**
   * 获取商家订单列表
   */
  @HttpCode(HttpStatus.OK)
  @Post('list')
  async getOrderList(
    @Body() body: {
      storeId: number;
      status?: number | number[];
      page?: number;
      pageSize?: number;
      orderNo?: string;
      customerName?: string;
      customerPhone?: string;
      startDate?: string;
      endDate?: string;
    },
    @Req() req: any,
    @CurrentUser() userInfo: any,
  ) {
    await this.assertScope(req, body);
    const { storeId, status, page, pageSize, orderNo, customerName, customerPhone, startDate, endDate } = body;
    return await this.merchantOrderService.getMerchantOrders(
      storeId,
      status,
      page,
      pageSize,
      { orderNo, customerName, customerPhone, startDate, endDate },
    );
  }

  /**
   * 商家接单
   */
  @HttpCode(HttpStatus.OK)
  @Post('accept')
  async acceptOrder(
    @Body() body: { orderId: number; storeId: number },
    @Req() req: any,
    @CurrentUser() userInfo: any,
  ) {
    await this.assertScope(req, body);
    const { orderId, storeId } = body;
    return await this.merchantOrderService.acceptOrder(orderId, storeId);
  }

  /**
   * 商家拒绝接单
   */
  @HttpCode(HttpStatus.OK)
  @Post('reject')
  async rejectOrder(
    @Body() body: { orderId: number; storeId: number; cancelReason: string },
    @Req() req: any,
    @CurrentUser() userInfo: any,
  ) {
    await this.assertScope(req, body);
    const { orderId, storeId, cancelReason } = body;
    return await this.merchantOrderService.rejectOrder(
      orderId,
      storeId,
      cancelReason,
    );
  }

  /**
   * 备货完成
   */
  @HttpCode(HttpStatus.OK)
  @Post('finish-prepare')
  async finishPreparation(
    @Body() body: { orderId: number; storeId: number },
    @Req() req: any,
    @CurrentUser() userInfo: any,
  ) {
    await this.assertScope(req, body);
    const { orderId, storeId } = body;
    return await this.merchantOrderService.finishPreparation(orderId, storeId);
  }

  /**
   * 分配骑手
   */
  @HttpCode(HttpStatus.OK)
  @Post('assign-rider')
  async assignRider(
    @Body()
    body: {
      orderId: number;
      storeId: number;
      riderId: number;
      riderName: string;
      riderPhone: string;
    },
    @Req() req: any,
    @CurrentUser() userInfo: any,
  ) {
    await this.assertScope(req, body);
    const { orderId, storeId, riderId, riderName, riderPhone } = body;
    return await this.merchantOrderService.assignRider(orderId, storeId, {
      riderId,
      riderName,
      riderPhone,
    });
  }

  /**
   * 订单送达确认
   */
  @HttpCode(HttpStatus.OK)
  @Post('complete-delivery')
  async completeDelivery(
    @Body() body: { orderId: number; storeId: number },
    @Req() req: any,
    @CurrentUser() userInfo: any,
  ) {
    await this.assertScope(req, body);
    const { orderId, storeId } = body;
    return await this.merchantOrderService.completeDelivery(orderId, storeId);
  }

  /**
   * 获取订单统计
   */
  @HttpCode(HttpStatus.OK)
  @Post('statistics')
  async getStatistics(
    @Body() body: { storeId: number },
    @Req() req: any,
    @CurrentUser() userInfo: any,
  ) {
    await this.assertScope(req, body);
    const { storeId } = body;
    return await this.merchantOrderService.getOrderStatistics(storeId);
  }

  /**
   * 获取最新订单（用于支付成功后自动接单跳转）
   */
  @HttpCode(HttpStatus.OK)
  @Post('latest')
  async getLatestOrder(
    @Body() body: { storeId: number },
    @Req() req: any,
    @CurrentUser() userInfo: any,
  ) {
    await this.assertScope(req, body);
    const { storeId } = body;
    return await this.merchantOrderService.getLatestOrder(storeId);
  }

  /**
   * 获取待处理订单列表（备货中、待配送）
   */
  @HttpCode(HttpStatus.OK)
  @Post('processing-list')
  async getProcessingOrders(
    @Body() body: { storeId: number; page?: number; pageSize?: number },
    @Req() req: any,
    @CurrentUser() userInfo: any,
  ) {
    await this.assertScope(req, body);
    const { storeId, page, pageSize } = body;
    return await this.merchantOrderService.getProcessingOrders(storeId, page, pageSize);
  }
}
