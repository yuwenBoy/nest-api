import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectRepository } from '@nestjs/typeorm';
import { Connection, Repository, DataSource } from 'typeorm';
import { OrderEntity, OrderStatus, PayStatus } from '../../../../entities/business/order.entity';
import { OrderItemEntity } from '../../../../entities/business/order_item.entity';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { UserEntity } from '../../../../entities/admin/t_user.entity';
import { WxPayService } from './wxpay.service';
import { ChatGateway } from '../../../../gateway/chat.gateway';

@Injectable()
export class PayService {
  constructor(
    @InjectRepository(OrderEntity)
    private orderRepo: Repository<OrderEntity>,
    private readonly wxPayService: WxPayService,
    private chatGateway: ChatGateway,
    private dataSource: DataSource,
  ) {}

  /**
   * 归一化调用方用户ID。
   * 缺失 / 非法一律判定为「无身份」，直接拒绝，绝不继续执行查询。
   */
  private normalizeCallerId(userId: any): number | null {
    if (userId === null || userId === undefined || userId === '') {
      return null;
    }
    const id = Number(userId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return null;
    }
    return id;
  }

  /**
   * 按主键取订单，并在代码层显式校验归属。
   *
   * 为什么不能把 userId 直接放进 where 条件：
   * TypeORM 0.3 会静默丢弃 where 中值为 undefined 的键。一旦调用方身份异常，
   * 查询就退化成「不带归属限制地查询任意订单」，从而形成越权（可支付他人订单）。
   * 因此这里只按主键取单，再由代码显式比对 user_id。
   */
  private async findOwnedOrder(
    orderId: number,
    callerId: number,
  ): Promise<OrderEntity | null> {
    const order = await this.orderRepo.findOne({ where: { id: orderId } });
    if (!order) {
      return null;
    }
    // user_id 是 bigint 列，驱动开启 bigNumberStrings 后返回的是字符串，需转数字再比较
    if (Number(order.userId) !== callerId) {
      return null;
    }
    return order;
  }

  /**
   * 统一支付
   *
   * 归属校验说明：客户端 JWT 载荷是 { userId, phone, userType }，并没有 id 字段。
   * 历史实现取 req.user.id 得到 undefined，TypeORM 随之丢弃 user_id 条件，
   * 导致任意登录用户都可以支付他人的订单。这里统一从载荷取 userId，
   * 并由 findOwnedOrder 在服务层再校验一次归属。
   */
  async unifiedPay(orderId: number, payType: string, userId: number) {
    const callerId = this.normalizeCallerId(userId);
    if (callerId === null) {
      return { success: false, message: '用户身份无效，请重新登录' };
    }

    const order = await this.findOwnedOrder(orderId, callerId);
    if (!order) {
      // 订单不存在与无权操作返回同一提示，避免通过订单号枚举他人订单
      return { success: false, message: '订单不存在或无权操作' };
    }

    if (Number(order.orderStatus) !== OrderStatus.UNPAID) {
      return { success: false, message: '订单状态不正确' };
    }

    if (payType === 'wechat') {
      // 微信小程序支付
      //   const payParams = await this.wxPayService.createH5Order(
      //     order.orderNo,
      //     Math.round(Number(order.finalTotal) * 100),
      //     order.storeName,
      //     '',
      //   );
      //   return { success: true, payParams };
      return this.payOrder(orderId, callerId, payType);
    }

    return { success: false, message: '暂不支持该支付方式' };
  }

  /**
   * 微信支付回调
   * @param body
   * @returns
   */
  async handleWechatNotify(body) {
    const orderNo = body.out_trade_no;
    
    // 1. 查询订单
    const order = await this.orderRepo.findOne({
      where: { orderNo },
    });
    
    if (!order) {
      return { code: -1, message: '订单不存在' };
    }
    
    // 2. 防止重复处理
    if (order.payStatus === 1) {
      return { code: 0, message: '订单已处理' };
    }
    
    const now = new Date();

    // 3. 条件更新订单状态为已支付+待接单
    // 以 pay_status = 0 作为更新条件，保证同一订单只会被真正处理一次（幂等），
    // 避免并发 / 重复回调把订单重复置为已支付。
    const updateResult = await this.orderRepo.update(
      { orderNo, payStatus: PayStatus.UNPAID },
      {
        orderStatus: OrderStatus.PENDING_ACCEPT,
        payStatus: PayStatus.PAID,
        payMethod: 'wechat',
        payTime: now,
      },
    );

    if (!updateResult || updateResult.affected === 0) {
      return { code: 0, message: '订单已处理' };
    }

    // 4. 推送新订单通知给商家
    await this.pushOrderToMerchant(order.id, orderNo, order.storeId, now);

    return { code: 0, message: '成功' };
  }
  
  /**
   * 推送订单给商家（提取公共方法）
   */
  private async pushOrderToMerchant(orderId: number, orderNo: string, storeId: number, payTime: Date) {
    // 获取更新后的订单信息
    const updatedOrder = await this.orderRepo.findOne({
      where: { id: orderId },
    });

    if (!updatedOrder) return;

    // 查询门店对应的商家用户ID
    const store = await this.dataSource.getRepository(StoreEntity).findOne({
      where: { id: storeId },
      select: ['business_id'],
    });

    if (!store || !store.business_id) return;

    // 查询商家对应的用户ID（商家后台登录用户）
    const merchantUser = await this.dataSource.getRepository(UserEntity).findOne({
      where: { business_id: store.business_id },
      select: ['id'],
    });

    if (!merchantUser) return;

    // 查询订单商品详情
    const orderItems = await this.dataSource.getRepository(OrderItemEntity).find({
      where: { orderId },
    });

    // 构建订单推送数据
    const orderPushData = {
      type: 'new_order',
      orderId: updatedOrder.id,
      orderNo: updatedOrder.orderNo,
      storeId: updatedOrder.storeId,
      storeName: updatedOrder.storeName,
      finalTotal: updatedOrder.finalTotal,
      orderStatus: updatedOrder.orderStatus,
      statusText: '新订单（待接单）',
      payTime: payTime,
      autoAccepted: false,
      message: '您有新订单，请及时接单',
      timestamp: payTime,
      addressName: updatedOrder.addressName,
      addressPhone: updatedOrder.addressPhone,
      addressDetail: updatedOrder.addressDetail,
      remark: updatedOrder.remark,
      items: orderItems.map(item => ({
        goodsName: item.productName,
        specName: item.specName || '',
        quantity: item.count,
        unitPrice: item.price,
        totalPrice: (Number(item.price) * Number(item.count)).toFixed(2),
      })),
    };

    // 推送给商家用户（使用用户ID而非商家ID）
    this.chatGateway.sendOrderToMerchant(merchantUser.id, orderPushData);
  }

  /**
   * 支付宝支付回调
   */
  async handleAlipayNotify(body) {
    const orderNo = body.out_trade_no;
    
    // 1. 查询订单
    const order = await this.orderRepo.findOne({
      where: { orderNo },
    });
    
    if (!order) {
      return 'fail';
    }
    
    // 2. 防止重复处理
    if (order.payStatus === 1) {
      return 'success';
    }
    
    const now = new Date();
    
    // 3. 更新订单状态为已支付+待接单
    await this.orderRepo.update(
      { orderNo },
      {
        orderStatus: OrderStatus.PENDING_ACCEPT,
        payStatus: 1,
        payMethod: 'alipay',
        payTime: now,
      },
    );
    
    // 4. 推送新订单通知给商家
    await this.pushOrderToMerchant(order.id, orderNo, order.storeId, now);
    
    return 'success';
  }

  async payOrder(orderId: number, userId: number, payType: string) {
    // 1. 校验调用方身份，并查询订单、校验归属（只允许支付本人订单）
    const callerId = this.normalizeCallerId(userId);
    if (callerId === null) {
      return { success: false, message: '用户身份无效，请重新登录' };
    }

    const order = await this.findOwnedOrder(orderId, callerId);
    if (!order) {
      return { success: false, message: '订单不存在或无权操作' };
    }

    // 2. 判断订单状态
    if (Number(order.orderStatus) !== OrderStatus.UNPAID) {
      return { success: false, message: '订单状态不正确' };
    }

    // ======================
    // 这里是模拟支付
    // 上线时替换成 微信支付 / 支付宝支付
    // ======================

    const now = new Date();

    // 3. 支付成功 → 修改订单状态为【待接单】，由商家手动接单
    await this.orderRepo.update(orderId, {
      orderStatus: OrderStatus.PENDING_ACCEPT, // 1 = 待接单
      payStatus: 1, // 1 = 已支付
      payMethod: payType,
      payTime: now,
    });

    // 4. 获取更新后的订单信息
    const updatedOrder = await this.orderRepo.findOne({
      where: { id: orderId },
    });

    // 5. 查询门店对应的商家用户ID并推送新订单通知
    const store = await this.dataSource.getRepository(StoreEntity).findOne({
      where: { id: order.storeId },
      select: ['business_id'],
    });

    // 查询商家对应的用户ID（商家后台登录用户）
    let merchantUserId: number | null = null;
    if (store && store.business_id) {
      const merchantUser = await this.dataSource.getRepository(UserEntity).findOne({
        where: { business_id: store.business_id },
        select: ['id'],
      });
      if (merchantUser) {
        merchantUserId = merchantUser.id;
      }
    }

    // 查询订单商品详情（直接从 order_item 取快照数据，无需 JOIN）
    const orderItems = await this.dataSource.getRepository(OrderItemEntity).find({
      where: { orderId },
    });

    // 构建订单推送数据（包含前端需要的完整信息）
    const orderPushData = {
      type: 'new_order',
      orderId: updatedOrder.id,
      orderNo: updatedOrder.orderNo,
      storeId: updatedOrder.storeId,
      storeName: updatedOrder.storeName,
      finalTotal: updatedOrder.finalTotal,
      orderStatus: updatedOrder.orderStatus,
      statusText: '新订单（待接单）',
      payTime: now,
      autoAccepted: false,
      message: '您有新订单，请及时接单',
      timestamp: now,
      // 顾客信息（前端弹窗需要）
      addressName: updatedOrder.addressName,
      addressPhone: updatedOrder.addressPhone,
      addressDetail: updatedOrder.addressDetail,
      remark: updatedOrder.remark,
      // 商品列表（前端弹窗需要）
      items: orderItems.map(item => ({
        goodsName: item.productName,
        specName: item.specName || '',
        quantity: item.count,
        unitPrice: item.price,
        totalPrice: (Number(item.price) * Number(item.count)).toFixed(2),
      })),
    };

    // 推送给商家用户（使用用户ID而非商家ID）
    if (merchantUserId) {
      this.chatGateway.sendOrderToMerchant(merchantUserId, orderPushData);
    }

    // 6. 推送订单状态变更给用户端
    this.chatGateway.server
      .to(`user_${callerId}`)
      .emit('order_status_changed', {
        orderId: updatedOrder.id,
        orderNo: updatedOrder.orderNo,
        status: OrderStatus.PENDING_ACCEPT,
        statusText: '支付成功，等待商家接单',
        autoAccepted: false,
        timestamp: now,
      });

    return {
      success: true,
      message: '支付成功，等待商家接单',
      order: {
        id: updatedOrder.id,
        orderNo: updatedOrder.orderNo,
        orderStatus: OrderStatus.PENDING_ACCEPT,
        statusText: '支付成功，等待商家接单',
      },
    };
  }
}
