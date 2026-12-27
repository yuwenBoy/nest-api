import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, SelectQueryBuilder } from 'typeorm';
import {
  OrderEntity,
  OrderStatus,
} from '../../../../entities/business/order.entity';
import { OrderItemEntity } from '../../../../entities/business/order_item.entity';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { BusinessEntity } from '../../../../entities/business/business.entity';

/**
 * 平台端订单管理
 * 与商家端 merchant/order 的区别：
 * 1. 平台管理员可查看全平台订单，支持按商家 / 门店 / 状态 / 订单号 / 下单时间筛选；
 * 2. 提供全平台订单状态统计与筛选选项；
 * 3. 只读查看，不做接单/退款等经营操作（后续售后由独立能力承载）。
 */
@Injectable()
export class PlatformOrderService {
  constructor(
    @InjectRepository(OrderEntity)
    private readonly orderRepo: Repository<OrderEntity>,
    @InjectRepository(OrderItemEntity)
    private readonly orderItemRepo: Repository<OrderItemEntity>,
    @InjectRepository(StoreEntity)
    private readonly storeRepo: Repository<StoreEntity>,
    @InjectRepository(BusinessEntity)
    private readonly businessRepo: Repository<BusinessEntity>,
  ) {}

  /** 仅平台端用户（userType=1）可访问 */
  private assertPlatform(user: any) {
    if (!user || Number(user.userType) !== 1) {
      throw new ForbiddenException('仅平台管理员可访问平台订单管理');
    }
  }

  /** 解析时间参数；结束时间只传日期时自动补到当天 23:59:59.999 */
  private parseTime(value: any, isEnd: boolean): Date | null {
    if (value === undefined || value === null || value === '') return null;
    const raw = String(value).trim();
    if (!raw) return null;
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
    const date = dateOnly
      ? new Date(`${raw}T00:00:00`)
      : new Date(raw.replace(' ', 'T'));
    if (isNaN(date.getTime())) return null;
    if (isEnd && dateOnly) {
      date.setDate(date.getDate() + 1);
      date.setMilliseconds(-1);
    }
    return date;
  }

  /** 统一拼接筛选条件 */
  private applyFilters(
    qb: SelectQueryBuilder<OrderEntity>,
    query: any,
    ignoreStatus = false,
  ): SelectQueryBuilder<OrderEntity> {
    const q = query || {};

    const orderNo = String(q.orderNo || '').trim();
    if (orderNo) {
      qb.andWhere('order.order_no LIKE :orderNo', { orderNo: `%${orderNo}%` });
    }

    const businessId = Number(q.businessId);
    if (businessId > 0) {
      qb.andWhere(
        'order.store_id IN (SELECT s.id FROM store s WHERE s.business_id = :businessId)',
        { businessId },
      );
    }

    const storeId = Number(q.storeId);
    if (storeId > 0) {
      qb.andWhere('order.store_id = :storeId', { storeId });
    }

    if (!ignoreStatus) {
      let statuses: number[] = [];
      const rawStatusList = q.statusList ?? q.status;
      if (Array.isArray(rawStatusList)) {
        statuses = rawStatusList
          .map((v) => Number(v))
          .filter((v) => !isNaN(v));
      } else if (
        rawStatusList !== undefined &&
        rawStatusList !== null &&
        rawStatusList !== ''
      ) {
        const n = Number(rawStatusList);
        if (!isNaN(n)) statuses = [n];
      }
      if (statuses.length === 1) {
        qb.andWhere('order.order_status = :statusSingle', {
          statusSingle: statuses[0],
        });
      } else if (statuses.length > 1) {
        qb.andWhere('order.order_status IN (:...statusValues)', {
          statusValues: statuses,
        });
      }
    }

    const startTime = this.parseTime(q.startTime, false);
    if (startTime) {
      qb.andWhere('order.created_at >= :startTime', { startTime });
    }
    const endTime = this.parseTime(q.endTime, true);
    if (endTime) {
      qb.andWhere('order.created_at <= :endTime', { endTime });
    }

    return qb;
  }

  /** 批量补充商家 / 门店信息 */
  private async enrich(orders: OrderEntity[]) {
    const storeIds = Array.from(new Set(orders.map((o) => o.storeId))).filter(
      (id) => !!id,
    );
    const storeMap = new Map<number, StoreEntity>();
    if (storeIds.length) {
      const stores = await this.storeRepo.find({
        where: { id: In(storeIds) },
      });
      stores.forEach((s) => storeMap.set(Number(s.id), s));
    }
    const businessIds = Array.from(
      new Set(
        Array.from(storeMap.values())
          .map((s) => Number(s.business_id))
          .filter((id) => !!id),
      ),
    );
    const businessMap = new Map<number, BusinessEntity>();
    if (businessIds.length) {
      const businesses = await this.businessRepo.find({
        where: { id: In(businessIds) },
      });
      businesses.forEach((b) => businessMap.set(Number(b.id), b));
    }
    return orders.map((order) => {
      const store = storeMap.get(Number(order.storeId));
      const business = store
        ? businessMap.get(Number(store.business_id))
        : undefined;
      return {
        ...order,
        storeName: order.storeName || store?.storeName || '',
        storeAddress: store?.detail_address || '',
        storeContact: store?.contactInfo || '',
        merchantId: business ? Number(business.id) : null,
        merchantName: business?.title || '',
      };
    });
  }

  /** 平台端订单分页列表 */
  async getOrders(query: any, user: any) {
    this.assertPlatform(user);
    const page = Math.max(1, Number(query?.page) || 1);
    const pageSize = Math.min(
      100,
      Math.max(1, Number(query?.pageSize) || 20),
    );

    const qb = this.applyFilters(
      this.orderRepo.createQueryBuilder('order'),
      query,
    );
    const [orders, total] = await qb
      .orderBy('order.created_at', 'DESC')
      .addOrderBy('order.id', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    const orderIds = orders.map((o) => Number(o.id));
    const itemsMap = new Map<number, OrderItemEntity[]>();
    if (orderIds.length) {
      const items = await this.orderItemRepo.find({
        where: { orderId: In(orderIds) },
      });
      items.forEach((item) => {
        const key = Number(item.orderId);
        if (!itemsMap.has(key)) itemsMap.set(key, []);
        itemsMap.get(key).push(item);
      });
    }

    const list = (await this.enrich(orders)).map((order) => ({
      ...order,
      items: itemsMap.get(Number(order.id)) || [],
    }));

    return {
      success: true,
      content: list,
      page,
      size: pageSize,
      totalElements: total,
      totalPage: Math.ceil(total / pageSize) || 0,
    };
  }

  /** 平台端订单状态统计（受商家 / 门店 / 时间 / 订单号筛选影响，忽略状态维度） */
  async getStatistics(query: any, user: any) {
    this.assertPlatform(user);
    const stats = await this.applyFilters(
      this.orderRepo.createQueryBuilder('order'),
      query,
      true,
    )
      .select('order.order_status', 'status')
      .addSelect('COUNT(*)', 'count')
      .groupBy('order.order_status')
      .getRawMany();

    const result = {
      total: 0,
      pendingPay: 0,
      pendingAccept: 0,
      preparing: 0,
      pendingDelivery: 0,
      delivering: 0,
      completed: 0,
      canceled: 0,
      refunded: 0,
    };

    (stats || []).forEach((item) => {
      const count = parseInt(item.count, 10) || 0;
      switch (Number(item.status)) {
        case OrderStatus.UNPAID:
          result.pendingPay = count;
          break;
        case OrderStatus.PENDING_ACCEPT:
          result.pendingAccept = count;
          break;
        case OrderStatus.ACCEPTED_PREPARE:
          result.preparing = count;
          break;
        case OrderStatus.DAIPEISONG:
          result.pendingDelivery = count;
          break;
        case OrderStatus.PEISONGZHONG:
          result.delivering = count;
          break;
        case OrderStatus.YIWANCHENG:
          result.completed = count;
          break;
        case OrderStatus.CANCELED_MANUAL:
        case OrderStatus.CANCELED_TIMEOUT:
          result.canceled += count;
          break;
        case OrderStatus.REFUND_ALL_PART:
          result.refunded += count;
          break;
        default:
          break;
      }
      result.total += count;
    });

    return result;
  }

  /** 平台端订单详情 */
  async getDetail(orderId: number, user: any) {
    this.assertPlatform(user);
    const id = Number(orderId);
    if (!id) throw new NotFoundException('订单不存在');
    const order = await this.orderRepo.findOne({ where: { id } });
    if (!order) throw new NotFoundException('订单不存在');
    const [enriched] = await this.enrich([order]);
    const items = await this.orderItemRepo.find({
      where: { orderId: id },
    });
    return {
      ...enriched,
      items,
    };
  }

  /** 平台订单筛选选项：商家与门店 */
  async getFilterOptions(user: any) {
    this.assertPlatform(user);
    const merchants = await this.businessRepo.find({
      select: ['id', 'title'],
      order: { id: 'ASC' },
    });
    const stores = await this.storeRepo.find({
      select: ['id', 'storeName', 'business_id'],
      order: { id: 'ASC' },
    });
    return {
      merchants: merchants.map((m) => ({
        id: Number(m.id),
        title: m.title || `商家${m.id}`,
      })),
      stores: stores.map((s) => ({
        id: Number(s.id),
        storeName: s.storeName || `门店${s.id}`,
        businessId: Number(s.business_id),
      })),
    };
  }
}
