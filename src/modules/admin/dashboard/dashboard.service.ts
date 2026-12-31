import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrderStatus, OrderStatusText } from '../../../entities/business/order.entity';
import { getStoreSetupIssues } from '../../../utils/store-setup';
import { resolveStoreValidity } from '../../../utils/store-validity';
import {
  assertStoreAccess,
  isPlatformUser,
  toPositiveInt,
} from '../../../utils/store-access';

/**
 * 商家端 / 系统管理员端首页聚合数据
 */
@Injectable()
export class DashboardService {
  constructor(private readonly dataSource: DataSource) {}

  async getHomeData(user: any, req: any): Promise<any> {
    const isAdmin = Number(user?.userType) === 1;
    return isAdmin ? this.getAdminHome() : this.getBusinessHome(user, req);
  }

  /**
   * 商家端首页
   */
  private async getBusinessHome(user: any, req: any): Promise<any> {
    const storeId = await this.resolveStoreId(user, req);

    // 当前门店信息
    const storeRows = await this.query(
      'SELECT id, store_name, avatar_img FROM store WHERE id = ? LIMIT 1',
      [storeId || -1],
    );
    const store = storeRows[0] || {};
    const storeName = store.store_name || '当前门店';
    const storeAvatar = store.avatar_img || '';

    // 今日订单数与销售额
    const todayStats = storeId
      ? (
          await this.query(
            `SELECT COUNT(*) AS total,
                    COALESCE(SUM(CASE WHEN order_status NOT IN (0,6,7,8) THEN final_total ELSE 0 END), 0) AS sales,
                    COALESCE(SUM(CASE WHEN order_status IN (1,2,3,4) THEN 1 ELSE 0 END), 0) AS pending
             FROM \`order\`
             WHERE store_id = ? AND DATE(created_at) = CURDATE()`,
            [storeId],
          )
        )[0]
      : { total: 0, sales: 0, pending: 0 };

    // 在售商品数
    const productCount = storeId
      ? Number(
          (
            await this.query(
              'SELECT COUNT(*) AS n FROM product WHERE store_id = ? AND is_active = 1',
              [storeId],
            )
          )[0]?.n || 0,
        )
      : 0;

    // 累计订单数
    const storeOrders = storeId
      ? Number(
          (
            await this.query('SELECT COUNT(*) AS n FROM `order` WHERE store_id = ?', [storeId])
          )[0]?.n || 0,
        )
      : 0;

    // 最近订单（含商品明细）
    const recentOrders = storeId ? await this.getRecentOrders(storeId) : [];

    // 待办提醒（按真实数据生成）
    const todoList = storeId ? await this.getBusinessTodos(storeId) : [];
    const todoCount = todoList.reduce((sum, item) => sum + Number(item.num || 0), 0);

    return {
      role: 'business',
      storeId,
      storeName,
      storeAvatar,
      todayOrders: Number(todayStats.total || 0),
      todaySales: Number(todayStats.sales || 0),
      productCount,
      pendingCount: Number(todayStats.pending || 0),
      storeOrders,
      recentOrders,
      todoList,
      todoCount,
    };
  }

  /**
   * 系统管理员端首页
   */
  private async getAdminHome(): Promise<any> {
    const businessCount = Number(
      (await this.query('SELECT COUNT(*) AS n FROM business'))[0]?.n || 0,
    );
    // 仅统计系统账号（平台管理员 + 商家账号），顾客（user_type=3）在「顾客管理」单独统计，
    // 与「组织架构 → 用户管理」列表口径保持一致
    const userCount = Number(
      (
        await this.query(
          'SELECT COUNT(*) AS n FROM t_user WHERE user_type IN (1, 2)',
        )
      )[0]?.n || 0,
    );
    const storeCount = Number(
      (await this.query('SELECT COUNT(*) AS n FROM store'))[0]?.n || 0,
    );
    const todayOrder = (
      await this.query(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN order_status NOT IN (0,6,7,8) THEN final_total ELSE 0 END), 0) AS revenue
         FROM \`order\` WHERE DATE(created_at) = CURDATE()`,
      )
    )[0] || { total: 0, revenue: 0 };

    // 待审核列表（audit_log.status = 0 表示待审核）
    const auditRows = await this.query(
      `SELECT a.id, a.targetId, a.targetType, a.created_at,
              b.title AS name, b.contact_name AS contact, b.contact_phone AS phone,
              b.address, b.logo_url AS avatar
       FROM audit_log a
       LEFT JOIN t_user u ON u.id = a.applicantId
       LEFT JOIN business b ON b.id = u.business_id
       WHERE a.status = 0
       ORDER BY a.created_at DESC
       LIMIT 6`,
    );
    const pendingBusiness = auditRows.map((row) => ({
      id: row.id,
      name: row.name || '待审核商家',
      contact: row.contact || '-',
      phone: row.phone || '',
      address: row.address || '',
      avatar: this.normalizeImageUrl(row.avatar),
      applyTime: this.formatRelativeTime(row.created_at),
      route: '/audit/list',
    }));

    // 最近操作日志
    const logRows = await this.query(
      `SELECT operator, operationType, operationContent, operationTime, statusCode
       FROM t_operation_log
       ORDER BY id DESC
       LIMIT 5`,
    );
    const recentLogs = logRows.map((row) => {
      const failed = Number(row.statusCode) >= 400;
      return {
        type: failed ? 'warning' : 'success',
        icon: failed ? 'el-icon-warning' : 'el-icon-check',
        text: row.operationContent || `${row.operator || '系统'} ${row.operationType || '操作'}`,
        time: this.formatRelativeTime(row.operationTime),
        route: '/monitor/log',
      };
    });

    return {
      role: 'admin',
      businessCount,
      userCount,
      storeCount,
      orderCount: Number(todayOrder.total || 0),
      revenue: Number(todayOrder.revenue || 0),
      pendingAuditCount: pendingBusiness.length,
      pendingBusiness,
      recentLogs,
    };
  }

  private async getRecentOrders(storeId: number): Promise<any[]> {
    const rows = await this.query(
      `SELECT id, order_no, order_status, final_total, goods_total, created_at
       FROM \`order\`
       WHERE store_id = ?
       ORDER BY created_at DESC
       LIMIT 5`,
      [storeId],
    );
    if (rows.length === 0) return [];

    const orderIds = rows.map((r) => r.id);
    const itemRows = await this.query(
      `SELECT order_id, product_name, spec_name, count, price, image_url
       FROM order_item
       WHERE order_id IN (${orderIds.map(() => '?').join(',')})`,
      orderIds,
    );
    const itemMap = new Map<number, any[]>();
    for (const item of itemRows) {
      const list = itemMap.get(item.order_id) || [];
      list.push(item);
      itemMap.set(item.order_id, list);
    }

    return rows.map((row) => {
      const status = Number(row.order_status);
      const items = itemMap.get(row.id) || [];
      return {
        id: row.id,
        orderNo: row.order_no,
        status: OrderStatusText[status as OrderStatus] || '未知状态',
        statusClass: this.getStatusClass(status),
        totalQty: items.reduce((sum, item) => sum + Number(item.count || 0), 0),
        amount: Number(row.final_total || 0),
        time: this.formatRelativeTime(row.created_at),
        products: items.map((item) => ({
          name: item.product_name || '商品',
          spec: item.spec_name || '',
          quantity: Number(item.count || 0),
          image: this.normalizeImageUrl(item.image_url),
        })),
      };
    });
  }

  private async getBusinessTodos(storeId: number): Promise<any[]> {
    const statusRows = await this.query(
      `SELECT order_status, COUNT(*) AS n
       FROM \`order\`
       WHERE store_id = ? AND order_status IN (1,2,3)
       GROUP BY order_status`,
      [storeId],
    );
    const statusMap = new Map<number, number>();
    for (const row of statusRows) {
      statusMap.set(Number(row.order_status), Number(row.n || 0));
    }

    const soldOut = Number(
      (
        await this.query(
          `SELECT COUNT(*) AS n
           FROM product_spec pspec
           INNER JOIN product p ON p.id = pspec.product_id
           WHERE p.store_id = ? AND pspec.stock = 0`,
          [storeId],
        )
      )[0]?.n || 0,
    );

    const todos: any[] = [];
    const pendingAccept = statusMap.get(OrderStatus.PENDING_ACCEPT) || 0;
    if (pendingAccept > 0) {
      todos.push({
        title: '待接单订单',
        time: '需要及时处理',
        type: 'warning',
        num: String(pendingAccept),
        route: '/processing?status=1',
      });
    }
    const preparing = statusMap.get(OrderStatus.ACCEPTED_PREPARE) || 0;
    if (preparing > 0) {
      todos.push({
        title: '备货中订单',
        time: '待出餐',
        type: 'info',
        num: String(preparing),
        route: '/processing?status=2',
      });
    }
    const pendingDelivery = statusMap.get(OrderStatus.DAIPEISONG) || 0;
    if (pendingDelivery > 0) {
      todos.push({
        title: '待配送订单',
        time: '待分配骑手',
        type: 'info',
        num: String(pendingDelivery),
        route: '/processing?status=3',
      });
    }
    if (soldOut > 0) {
      todos.push({
        title: '商品库存不足',
        time: '建议及时补货',
        type: 'danger',
        num: String(soldOut),
        route: '/product/index',
      });
    }
    return todos;
  }

  /**
   * 商家端门店配置完整度检查（顶部提示条使用）
   * 平台管理员直接返回 ready，不展示提示
   */
  async getStoreSetupCheck(user: any, req: any): Promise<any> {
    const isAdmin = Number(user?.userType) === 1;
    if (isAdmin) {
      return {
        storeId: null,
        storeName: '',
        storeStatus: null,
        statusText: '',
        ready: true,
        valid: true,
        canOnline: false,
        effectiveStatus: '',
        issues: [],
        setupIssues: [],
        blockingReasons: [],
        onlineBlockReasons: [],
      };
    }
    const storeId = await this.resolveStoreId(user, req);
    if (!storeId) {
      const noStoreReason = [
        {
          key: 'noStore',
          label: '未关联门店',
          tip: '当前账号未关联任何门店，请先完成门店入驻',
        },
      ];
      return {
        storeId: null,
        storeName: '',
        storeStatus: null,
        statusText: '',
        ready: false,
        valid: false,
        canOnline: false,
        effectiveStatus: 'invalid',
        issues: noStoreReason,
        setupIssues: [],
        blockingReasons: noStoreReason,
        onlineBlockReasons: noStoreReason,
      };
    }
    const validity = await resolveStoreValidity(this.dataSource, storeId);
    return {
      storeId,
      storeName: validity.storeName || `门店${storeId}`,
      storeStatus: validity.status ?? null,
      statusText: validity.statusText,
      ready: validity.valid,
      valid: validity.valid,
      canOnline: validity.canOnline,
      effectiveStatus: validity.effectiveStatus,
      // 兼容旧字段：配置缺失项
      issues: validity.setupIssues,
      setupIssues: validity.setupIssues,
      blockingReasons: validity.blockingReasons,
      onlineBlockReasons: validity.onlineBlockReasons,
    };
  }

  private getStoreStatusText(status: any): string {
    switch (Number(status)) {
      case 0:
        return '已下线';
      case 1:
        return '审核中';
      case 2:
        return '待上线';
      case 3:
        return '营业中';
      case 4:
        return '暂停营业';
      case 5:
        return '永久封禁';
      case 6:
        return '审核驳回';
      default:
        return '未知状态';
    }
  }

  private async resolveStoreId(user: any, req: any): Promise<number | null> {
    const headerStoreId = toPositiveInt(req?.headers?.['x-store-id']);
    if (isPlatformUser(user)) {
      return headerStoreId;
    }
    if (headerStoreId) {
      return await assertStoreAccess(this.dataSource, user, headerStoreId);
    }
    const stores = (user?.business && user.business.store) || [];
    const fallback =
      toPositiveInt(stores.find((s: any) => Number(s.isDefault) === 1)?.id) ||
      toPositiveInt(stores[0]?.id);
    if (!fallback) return null;
    return await assertStoreAccess(this.dataSource, user, fallback);
  }

  private getStatusClass(status: number): string {
    if (status === OrderStatus.YIWANCHENG) return 'success';
    if (status === OrderStatus.PENDING_ACCEPT || status === OrderStatus.ACCEPTED_PREPARE) return 'pending';
    if (status === OrderStatus.UNPAID) return 'warning';
    if (status >= OrderStatus.CANCELED_MANUAL) return 'closed';
    return 'info';
  }

  private normalizeImageUrl(url: any): string {
    if (!url || typeof url !== 'string') return '';
    // 失效的七牛/老图片域名统一按文件名映射到本地静态目录
    if (/^(https?:)?\/\/(image\.jxxqz\.com|tds9nsh1d\.hb-bkt\.clouddn\.com)/i.test(url)) {
      const filename = url.split('/').pop().split('?')[0];
      return filename ? `/upload/${filename}` : '';
    }
    return url;
  }

  private formatRelativeTime(value: any): string {
    if (!value) return '-';
    const time = new Date(value).getTime();
    if (Number.isNaN(time)) return String(value);
    const diff = Math.max(0, Date.now() - time);
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes}分钟前`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}小时前`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}天前`;
    const d = new Date(time);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  private async query(sql: string, params: any[] = []): Promise<any[]> {
    return await this.dataSource.query(sql, params);
  }
}
