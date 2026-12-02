import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, Repository } from 'typeorm';
import {
  OrderEntity,
  OrderStatus,
  PayStatus,
} from '../../../../entities/business/order.entity';
import { ChatGateway } from '../../../../gateway/chat.gateway';

/**
 * 未支付订单超时自动关闭
 * 每分钟扫描一次，超过 15 分钟未支付的订单置为超时关闭并通知用户
 */
@Injectable()
export class OrderTimeoutService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderTimeoutService.name);
  private timer: NodeJS.Timeout;

  private readonly UNPAID_TIMEOUT_MINUTES = 15;
  private readonly SCAN_INTERVAL_MS = 60 * 1000;

  constructor(
    @InjectRepository(OrderEntity)
    private orderRepo: Repository<OrderEntity>,
    private chatGateway: ChatGateway,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      this.closeTimeoutOrders().catch((err) =>
        this.logger.error('关闭超时订单失败', err?.stack || err),
      );
    }, this.SCAN_INTERVAL_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async closeTimeoutOrders() {
    const deadline = new Date(
      Date.now() - this.UNPAID_TIMEOUT_MINUTES * 60 * 1000,
    );

    const timeoutOrders = await this.orderRepo.find({
      where: {
        orderStatus: OrderStatus.UNPAID,
        payStatus: PayStatus.UNPAID,
        createdAt: LessThan(deadline),
      },
      select: ['id', 'userId', 'orderNo'],
    });

    if (timeoutOrders.length === 0) return;

    // 带状态条件更新，避免与支付回调并发时误关已支付订单
    const result = await this.orderRepo.update(
      {
        id: In(timeoutOrders.map((o) => o.id)),
        orderStatus: OrderStatus.UNPAID,
        payStatus: PayStatus.UNPAID,
      },
      {
        orderStatus: OrderStatus.CANCELED_TIMEOUT,
        cancelReason: '超时未支付，系统自动关闭',
        cancelTime: new Date(),
      },
    );

    for (const order of timeoutOrders) {
      this.chatGateway.server
        .to(`user_${order.userId}`)
        .emit('order_status_changed', {
          orderId: order.id,
          orderNo: order.orderNo,
          status: OrderStatus.CANCELED_TIMEOUT,
          statusText: '订单超时未支付，已自动关闭',
          timestamp: new Date(),
        });
    }

    this.logger.log(
      `超时关单完成，命中 ${timeoutOrders.length} 单，实际更新 ${result.affected} 单`,
    );
  }
}
