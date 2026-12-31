import {
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ChatGateway } from '../../../../gateway/chat.gateway';
import { OrderStatus } from '../../../../entities/business/order.entity';
import { restoreOrderStock } from '../../../../utils/order-stock';
import { UpdateOrderSettingDto } from '../dto/order-setting.dto';

interface OrderSettingRow {
  id?: number;
  store_id: number;
  auto_accept: number;
  auto_accept_delay: number;
  unpaid_cancel_minutes: number;
  pending_accept_cancel_minutes: number;
  prepare_timeout_remind_minutes: number;
  delivery_timeout_remind_minutes: number;
}

export interface OrderSettingVo {
  storeId: number;
  autoAccept: boolean;
  autoAcceptDelay: number;
  unpaidCancelMinutes: number;
  pendingAcceptCancelMinutes: number;
  prepareTimeoutRemindMinutes: number;
  deliveryTimeoutRemindMinutes: number;
  isDefault: boolean;
}

export interface OrderSettingTickResult {
  accepted: number;
  unpaidCanceled: number;
  acceptTimeoutCanceled: number;
  prepareReminded: number;
  deliveryReminded: number;
}

const DEFAULT_SETTING: Omit<OrderSettingVo, 'storeId' | 'isDefault'> = {
  autoAccept: false,
  autoAcceptDelay: 0,
  unpaidCancelMinutes: 15,
  pendingAcceptCancelMinutes: 10,
  prepareTimeoutRemindMinutes: 15,
  deliveryTimeoutRemindMinutes: 30,
};

/** 只扫描最近 24 小时内的订单，避免历史测试订单被定时任务误关 */
const MAX_ORDER_AGE_HOURS = 24;
const TICK_INTERVAL_MS = 60 * 1000;

@Injectable()
export class OrderSettingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderSettingService.name);
  private timer: NodeJS.Timeout | null = null;
  private bootTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  /** 门店 -> 商家用户房间号缓存 */
  private merchantRoomCache = new Map<number, string | null>();

  constructor(
    private readonly dataSource: DataSource,
    private readonly chatGateway: ChatGateway,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      this.tick().catch((e) => this.logger.error('订单设置定时任务执行失败', e));
    }, TICK_INTERVAL_MS);
    // 避免影响进程退出
    this.timer.unref?.();
    // 启动后延迟 10 秒跑一次，避免与服务初始化抢资源
    this.bootTimer = setTimeout(() => {
      this.tick().catch((e) => this.logger.error('订单设置定时任务执行失败', e));
    }, 10 * 1000);
    this.bootTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.bootTimer) clearTimeout(this.bootTimer);
    this.timer = null;
    this.bootTimer = null;
  }

  async getSetting(storeId: number): Promise<OrderSettingVo> {
    const rows: OrderSettingRow[] = await this.dataSource.query(
      'SELECT * FROM store_order_setting WHERE store_id = ? LIMIT 1',
      [storeId],
    );
    const row = rows[0];
    if (!row) {
      return { storeId, ...DEFAULT_SETTING, isDefault: true };
    }
    return {
      storeId,
      autoAccept: Number(row.auto_accept) === 1,
      autoAcceptDelay: Number(row.auto_accept_delay),
      unpaidCancelMinutes: Number(row.unpaid_cancel_minutes),
      pendingAcceptCancelMinutes: Number(row.pending_accept_cancel_minutes),
      prepareTimeoutRemindMinutes: Number(row.prepare_timeout_remind_minutes),
      deliveryTimeoutRemindMinutes: Number(row.delivery_timeout_remind_minutes),
      isDefault: false,
    };
  }

  async saveSetting(dto: UpdateOrderSettingDto): Promise<OrderSettingVo> {
    const storeId = Number(dto.storeId);
    const current = await this.getSetting(storeId);
    const next = {
      storeId,
      autoAccept: dto.autoAccept !== undefined ? Number(dto.autoAccept) === 1 : current.autoAccept,
      autoAcceptDelay:
        dto.autoAcceptDelay !== undefined ? Number(dto.autoAcceptDelay) : current.autoAcceptDelay,
      unpaidCancelMinutes:
        dto.unpaidCancelMinutes !== undefined
          ? Number(dto.unpaidCancelMinutes)
          : current.unpaidCancelMinutes,
      pendingAcceptCancelMinutes:
        dto.pendingAcceptCancelMinutes !== undefined
          ? Number(dto.pendingAcceptCancelMinutes)
          : current.pendingAcceptCancelMinutes,
      prepareTimeoutRemindMinutes:
        dto.prepareTimeoutRemindMinutes !== undefined
          ? Number(dto.prepareTimeoutRemindMinutes)
          : current.prepareTimeoutRemindMinutes,
      deliveryTimeoutRemindMinutes:
        dto.deliveryTimeoutRemindMinutes !== undefined
          ? Number(dto.deliveryTimeoutRemindMinutes)
          : current.deliveryTimeoutRemindMinutes,
    };

    await this.dataSource.query(
      `INSERT INTO store_order_setting
        (store_id, auto_accept, auto_accept_delay, unpaid_cancel_minutes,
         pending_accept_cancel_minutes, prepare_timeout_remind_minutes, delivery_timeout_remind_minutes)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         auto_accept = VALUES(auto_accept),
         auto_accept_delay = VALUES(auto_accept_delay),
         unpaid_cancel_minutes = VALUES(unpaid_cancel_minutes),
         pending_accept_cancel_minutes = VALUES(pending_accept_cancel_minutes),
         prepare_timeout_remind_minutes = VALUES(prepare_timeout_remind_minutes),
         delivery_timeout_remind_minutes = VALUES(delivery_timeout_remind_minutes)`,
      [
        next.storeId,
        next.autoAccept ? 1 : 0,
        next.autoAcceptDelay,
        next.unpaidCancelMinutes,
        next.pendingAcceptCancelMinutes,
        next.prepareTimeoutRemindMinutes,
        next.deliveryTimeoutRemindMinutes,
      ],
    );

    // 门店设置变更后清掉商家房间缓存，避免门店归属调整后推错房间
    this.merchantRoomCache.delete(storeId);
    return { ...next, isDefault: false };
  }

  /** 手动触发一次扫描（接口自测用） */
  async runOnce(user?: any): Promise<OrderSettingTickResult> {
    return await this.tick(user);
  }

  /** 校验商家账号只能读写自己门店的设置（身份缺失一律拒绝） */
  async assertStoreAccess(user: any, storeId: number): Promise<void> {
    if (Number(user?.userType) === 1) return;
    const businessId = Number(user?.business_id);
    if (!Number.isSafeInteger(businessId) || businessId <= 0) {
      throw new ForbiddenException('用户商家身份无效');
    }
    const target = Number(storeId);
    if (!Number.isSafeInteger(target) || target <= 0) {
      throw new ForbiddenException('无权操作该门店的订单设置');
    }
    const rows: { id: number }[] = await this.dataSource.query(
      'SELECT id FROM store WHERE business_id = ?',
      [businessId],
    );
    const allowed = rows.map((r) => Number(r.id));
    if (!allowed.includes(target)) {
      throw new ForbiddenException('无权操作该门店的订单设置');
    }
  }

  async tick(user?: any): Promise<OrderSettingTickResult> {
    if (this.ticking) {
      return {
        accepted: 0,
        unpaidCanceled: 0,
        acceptTimeoutCanceled: 0,
        prepareReminded: 0,
        deliveryReminded: 0,
      };
    }
    this.ticking = true;
    const result: OrderSettingTickResult = {
      accepted: 0,
      unpaidCanceled: 0,
      acceptTimeoutCanceled: 0,
      prepareReminded: 0,
      deliveryReminded: 0,
    };
    try {
      const rows: OrderSettingRow[] = await this.dataSource.query(
        'SELECT * FROM store_order_setting',
      );
      const settings: OrderSettingRow[] = rows.length
        ? rows
        : (await this.dataSource.query('SELECT id FROM store'))
            .map((s: any) => ({ store_id: Number(s.id), ...this.rowFromDefaults() }));

      // 手动触发时只跑调用者有权访问的门店
      const filtered = user
        ? (
            await Promise.all(
              settings.map(async (s) => {
                try {
                  await this.assertStoreAccess(user, s.store_id);
                  return s;
                } catch {
                  return null;
                }
              }),
            )
          ).filter((s): s is OrderSettingRow => !!s)
        : settings;

      for (const setting of filtered) {
        await this.processStore(setting, result);
      }
    } catch (error) {
      this.logger.error('订单设置扫描异常', error);
    } finally {
      this.ticking = false;
    }
    return result;
  }

  private rowFromDefaults(): Omit<OrderSettingRow, 'store_id'> {
    return {
      auto_accept: DEFAULT_SETTING.autoAccept ? 1 : 0,
      auto_accept_delay: DEFAULT_SETTING.autoAcceptDelay,
      unpaid_cancel_minutes: DEFAULT_SETTING.unpaidCancelMinutes,
      pending_accept_cancel_minutes: DEFAULT_SETTING.pendingAcceptCancelMinutes,
      prepare_timeout_remind_minutes: DEFAULT_SETTING.prepareTimeoutRemindMinutes,
      delivery_timeout_remind_minutes: DEFAULT_SETTING.deliveryTimeoutRemindMinutes,
    };
  }

  private async processStore(
    setting: OrderSettingRow,
    result: OrderSettingTickResult,
  ): Promise<void> {
    const storeId = Number(setting.store_id);

    // 1. 自动接单
    if (Number(setting.auto_accept) === 1) {
      const delay = Math.max(0, Number(setting.auto_accept_delay) || 0);
      const candidates: any[] = await this.dataSource.query(
        `SELECT id, order_no, user_id FROM \`order\`
         WHERE store_id = ? AND order_status = ? AND pay_status = 1
           AND created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
           AND created_at >= DATE_SUB(NOW(), INTERVAL ? HOUR)
         ORDER BY id ASC LIMIT 50`,
        [storeId, OrderStatus.PENDING_ACCEPT, delay, MAX_ORDER_AGE_HOURS],
      );
      for (const order of candidates) {
        const res: any = await this.dataSource.query(
          `UPDATE \`order\` SET order_status = ?, accept_time = NOW()
           WHERE id = ? AND order_status = ? AND pay_status = 1`,
          [OrderStatus.ACCEPTED_PREPARE, order.id, OrderStatus.PENDING_ACCEPT],
        );
        if (res.affectedRows > 0) {
          result.accepted++;
          this.emitToUser(order.user_id, 'order_status_changed', {
            orderId: Number(order.id),
            orderNo: order.order_no,
            status: OrderStatus.ACCEPTED_PREPARE,
            statusText: '商家已自动接单，正在备货中',
            timestamp: new Date(),
          });
        }
      }
    }

    // 2. 未支付自动取消（归还库存）
    const unpaidMinutes = Math.max(1, Number(setting.unpaid_cancel_minutes) || 15);
    const unpaidOrders: any[] = await this.dataSource.query(
      `SELECT id, order_no, user_id FROM \`order\`
       WHERE store_id = ? AND order_status = ? AND pay_status = 0
         AND created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND created_at >= DATE_SUB(NOW(), INTERVAL ? HOUR)
       ORDER BY id ASC LIMIT 50`,
      [storeId, OrderStatus.UNPAID, unpaidMinutes, MAX_ORDER_AGE_HOURS],
    );
    for (const order of unpaidOrders) {
      const ok = await this.cancelOrderWithStockRestore(
        Number(order.id),
        OrderStatus.UNPAID,
        '超时未支付，系统自动取消',
        '订单超时未支付，已自动取消',
      );
      if (ok) {
        result.unpaidCanceled++;
        this.emitToUser(order.user_id, 'order_status_changed', {
          orderId: Number(order.id),
          orderNo: order.order_no,
          status: OrderStatus.CANCELED_TIMEOUT,
          statusText: '订单超时未支付，已自动取消',
          timestamp: new Date(),
        });
      }
    }

    // 3. 待接单超时自动取消（归还库存；若自动接单先处理完则这里不会命中）
    const acceptCancelMinutes = Math.max(1, Number(setting.pending_accept_cancel_minutes) || 10);
    const pendingOrders: any[] = await this.dataSource.query(
      `SELECT id, order_no, user_id FROM \`order\`
       WHERE store_id = ? AND order_status = ?
         AND created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND created_at >= DATE_SUB(NOW(), INTERVAL ? HOUR)
       ORDER BY id ASC LIMIT 50`,
      [storeId, OrderStatus.PENDING_ACCEPT, acceptCancelMinutes, MAX_ORDER_AGE_HOURS],
    );
    for (const order of pendingOrders) {
      const ok = await this.cancelOrderWithStockRestore(
        Number(order.id),
        OrderStatus.PENDING_ACCEPT,
        '商家超时未接单，系统自动取消',
        '商家超时未接单，订单已自动取消',
      );
      if (ok) {
        result.acceptTimeoutCanceled++;
        this.emitToUser(order.user_id, 'order_status_changed', {
          orderId: Number(order.id),
          orderNo: order.order_no,
          status: OrderStatus.CANCELED_TIMEOUT,
          statusText: '商家超时未接单，订单已自动取消',
          timestamp: new Date(),
        });
      }
    }

    // 4. 备货超时提醒（每单只推一次）
    const prepareRemindMinutes = Math.max(1, Number(setting.prepare_timeout_remind_minutes) || 15);
    const prepareOrders: any[] = await this.dataSource.query(
      `SELECT id, order_no FROM \`order\`
       WHERE store_id = ? AND order_status = ? AND prepare_remind_at IS NULL
         AND accept_time IS NOT NULL
         AND accept_time <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND accept_time >= DATE_SUB(NOW(), INTERVAL ? HOUR)
       ORDER BY id ASC LIMIT 50`,
      [storeId, OrderStatus.ACCEPTED_PREPARE, prepareRemindMinutes, MAX_ORDER_AGE_HOURS],
    );
    for (const order of prepareOrders) {
      const res: any = await this.dataSource.query(
        'UPDATE `order` SET prepare_remind_at = NOW() WHERE id = ? AND prepare_remind_at IS NULL',
        [order.id],
      );
      if (res.affectedRows > 0) {
        result.prepareReminded++;
        await this.emitToMerchant(storeId, 'order_timeout_remind', {
          orderId: Number(order.id),
          orderNo: order.order_no,
          type: 'prepare',
          title: '备货超时提醒',
          message: `订单 ${order.order_no} 备货已超时，请尽快处理`,
          timestamp: new Date(),
        });
      }
    }

    // 5. 配送超时提醒（每单只推一次）
    const deliveryRemindMinutes = Math.max(1, Number(setting.delivery_timeout_remind_minutes) || 30);
    const deliveryOrders: any[] = await this.dataSource.query(
      `SELECT id, order_no FROM \`order\`
       WHERE store_id = ? AND order_status IN (?, ?) AND delivery_remind_at IS NULL
         AND COALESCE(delivery_start_time, prepare_time) IS NOT NULL
         AND COALESCE(delivery_start_time, prepare_time) <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
         AND COALESCE(delivery_start_time, prepare_time) >= DATE_SUB(NOW(), INTERVAL ? HOUR)
       ORDER BY id ASC LIMIT 50`,
      [
        storeId,
        OrderStatus.DAIPEISONG,
        OrderStatus.PEISONGZHONG,
        deliveryRemindMinutes,
        MAX_ORDER_AGE_HOURS,
      ],
    );
    for (const order of deliveryOrders) {
      const res: any = await this.dataSource.query(
        'UPDATE `order` SET delivery_remind_at = NOW() WHERE id = ? AND delivery_remind_at IS NULL',
        [order.id],
      );
      if (res.affectedRows > 0) {
        result.deliveryReminded++;
        await this.emitToMerchant(storeId, 'order_timeout_remind', {
          orderId: Number(order.id),
          orderNo: order.order_no,
          type: 'delivery',
          title: '配送超时提醒',
          message: `订单 ${order.order_no} 配送已超时，请尽快处理`,
          timestamp: new Date(),
        });
      }
    }
  }

  /** 事务内原子关单并归还库存 */
  private async cancelOrderWithStockRestore(
    orderId: number,
    expectedStatus: OrderStatus,
    cancelReason: string,
    _userText: string,
  ): Promise<boolean> {
    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      const rows: any[] = await qr.query(
        'SELECT id, order_status FROM `order` WHERE id = ? FOR UPDATE',
        [orderId],
      );
      if (!rows.length || Number(rows[0].order_status) !== expectedStatus) {
        await qr.rollbackTransaction();
        return false;
      }
      const res: any = await qr.query(
        `UPDATE \`order\` SET order_status = ?, cancel_reason = ?, cancel_time = NOW()
         WHERE id = ? AND order_status = ?`,
        [OrderStatus.CANCELED_TIMEOUT, cancelReason, orderId, expectedStatus],
      );
      if (res.affectedRows === 0) {
        await qr.rollbackTransaction();
        return false;
      }
      await restoreOrderStock(qr, orderId);
      await qr.commitTransaction();
      return true;
    } catch (error) {
      await qr.rollbackTransaction();
      throw error;
    } finally {
      await qr.release();
    }
  }

  private emitToUser(userId: any, event: string, payload: any) {
    try {
      this.chatGateway.server?.to(`user_${userId}`)?.emit(event, payload);
    } catch {
      // 推送失败不影响定时任务
    }
  }

  private async emitToMerchant(storeId: number, event: string, payload: any) {
    try {
      let room = this.merchantRoomCache.get(storeId);
      if (room === undefined) {
        const stores: any[] = await this.dataSource.query(
          'SELECT business_id FROM store WHERE id = ? LIMIT 1',
          [storeId],
        );
        const businessId = stores[0]?.business_id;
        if (!businessId) {
          this.merchantRoomCache.set(storeId, null);
          return;
        }
        const users: any[] = await this.dataSource.query(
          'SELECT id FROM t_user WHERE business_id = ? LIMIT 1',
          [businessId],
        );
        room = users[0]?.id ? `user_${users[0].id}` : null;
        this.merchantRoomCache.set(storeId, room);
      }
      if (room) {
        this.chatGateway.server?.to(room)?.emit(event, payload);
      }
    } catch {
      // 推送失败不影响定时任务
    }
  }
}
