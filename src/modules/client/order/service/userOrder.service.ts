import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectRepository } from '@nestjs/typeorm';
import { Connection, In, Repository } from 'typeorm';
import { OrderEntity, OrderStatus } from '../../../../entities/business/order.entity';
import { OrderItemEntity } from '../../../../entities/business/order_item.entity';
import { WxPayService } from '../../pay/service/wxpay.service';
import { ChatGateway } from '../../../../gateway/chat.gateway';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { ProductEntity } from '../../../../entities/product/product.entity';
import { ProductSpecEntity } from '../../../../entities/product/product_spec.entity';
import { StoreDeliveryAreaEntity } from '../../../../entities/store/store_deliveryarea.entity';
import { UserEntity } from '../../../../entities/admin/t_user.entity';
import {
  ProductAuditStatusEnum,
  ProductSaleStatusEnum,
  StoreStatusEnum,
} from '../../../../enum/business_enum';
import { matchDeliveryArea } from '../../../../utils/delivery-area';
import { deductOrderStock, restoreOrderStock } from '../../../../utils/order-stock';
import { resolveStoreOpenStatus } from '../../../../utils/business-hours';
import {
  formatStoreSetupIssues,
  getStoreSetupIssues,
} from '../../../../utils/store-setup';
import { UserTypeEnum } from '../../../../enum/admin_enum';

@Injectable()
export class UserOrderService {
  constructor(
    @InjectRepository(OrderEntity)
    private orderRepo: Repository<OrderEntity>,
    @InjectRepository(OrderItemEntity)
    private orderItemRepo: Repository<OrderItemEntity>,
     @InjectRepository(StoreEntity)
    private storeRepo: Repository<StoreEntity>,
    @InjectRepository(ProductEntity)
    private productRepo: Repository<ProductEntity>,
    @InjectRepository(ProductSpecEntity)
    private productSpecRepo: Repository<ProductSpecEntity>,
    @InjectRepository(StoreDeliveryAreaEntity)
    private deliveryAreaRepo: Repository<StoreDeliveryAreaEntity>,
    @InjectConnection() // 核心：添加这个装饰器
    private readonly connection: Connection,
    private readonly wxPayService: WxPayService,
    private readonly chatGateway: ChatGateway,
  ) {}

  /**
   * 创建订单
   * @param userId 用户ID
   * @param body
   * @returns
   */
  async create(userId: number, body: any) {
    // 1. 解析并校验商品明细
    let goodsItems: any[] = [];
    try {
      goodsItems = JSON.parse(body.goods);
    } catch (e) {
      throw new BadRequestException('商品数据格式错误');
    }
    if (!Array.isArray(goodsItems) || goodsItems.length === 0) {
      throw new BadRequestException('订单商品不能为空');
    }

    // 2. 门店校验（必须营业中且上线）
    const store = await this.storeRepo.findOne({
      where: { id: Number(body.storeId) },
    });
    if (!store) {
      throw new BadRequestException('门店不存在');
    }
    if (Number(store.status) !== StoreStatusEnum.ONLINE) {
      throw new BadRequestException('门店当前未营业，无法下单');
    }

    // 2.1 门店有效性校验：配置不完整的门店视为「门店无效」，不可接单
    const setupIssues = await getStoreSetupIssues(
      this.connection,
      Number(body.storeId),
    );
    if (setupIssues.length > 0) {
      throw new BadRequestException(
        `门店暂不可下单：${formatStoreSetupIssues(setupIssues)}`,
      );
    }

    // 2.2 营业时间校验：与顾客端列表/详情、商家端状态共用同一口径
    const openStatus = await resolveStoreOpenStatus(
      this.connection,
      Number(body.storeId),
    );
    if (!openStatus.isOpen) {
      throw new BadRequestException(
        openStatus.tip || `门店${openStatus.status}，暂不可下单`,
      );
    }

    // 3. 商品/规格校验，服务端重算价格（不信任前端金额）
    const productIds = [...new Set(goodsItems.map((i) => Number(i.productId)))];
    const [products, specs] = await Promise.all([
      this.productRepo.find({ where: { id: In(productIds) } }),
      this.productSpecRepo.find({ where: { productId: In(productIds) } }),
    ]);
    const productMap = new Map(products.map((p) => [p.id, p]));
    const specMap = new Map(specs.map((s) => [s.id, s]));

    let goodsTotalCents = 0;
    const itemSnapshots = goodsItems.map((item) => {
      const count = Number(item.count);
      if (!Number.isInteger(count) || count <= 0 || count > 999) {
        throw new BadRequestException('商品数量不正确');
      }
      const product = productMap.get(Number(item.productId));
      if (!product || Number(product.storeId) !== store.id) {
        throw new BadRequestException('商品不属于当前门店');
      }
      if (
        Number(product.isActive) !== ProductSaleStatusEnum.UPSALE ||
        Number(product.status) !== ProductAuditStatusEnum.SUCCESS
      ) {
        throw new BadRequestException(`商品「${product.productName}」已下架`);
      }
      const spec =
        specMap.get(Number(item.specId)) ||
        specs.find(
          (s) =>
            s.productId === product.id &&
            !!item.specName &&
            s.name === item.specName,
        );
      if (!spec || Number(spec.productId) !== product.id) {
        throw new BadRequestException(
          `商品「${product.productName}」规格不存在`,
        );
      }
      if (Number(spec.isActive) !== ProductSaleStatusEnum.UPSALE) {
        throw new BadRequestException(
          `商品「${product.productName}」当前规格已下架`,
        );
      }
      if (spec.stock != null && Number(spec.stock) < count) {
        throw new BadRequestException(`商品「${product.productName}」库存不足`);
      }
      const price = Number(spec.price);
      if (isNaN(price) || price < 0) {
        throw new BadRequestException(
          `商品「${product.productName}」价格异常`,
        );
      }
      goodsTotalCents += Math.round(price * 100) * count;
      // 规格展示值：优先用户选择的规格属性，其次规格名称，再取规格单位名（unit_info.name）
      let unitInfo: any = null;
      if (spec.unitInfo) {
        try {
          unitInfo = typeof spec.unitInfo === 'string'
            ? JSON.parse(spec.unitInfo)
            : spec.unitInfo;
        } catch (e) {
          unitInfo = null;
        }
      }
      const specDisplayName =
        item.specName || spec.name || unitInfo?.name || spec.weight || '';
      return {
        productId: product.id,
        productName: product.productName,
        specId: spec.id,
        specName: specDisplayName,
        price,
        count,
        imageUrl: ((product.imageUrl || '').split(',')[0] || '').trim(),
        attributes: item.attributes || null,
        packingFee: Number(spec.packingPrice) || 0,
      };
    });
    const goodsTotal = goodsTotalCents / 100;

    // 4. 配送费/起送价与配送范围校验
    // 未配置配送区域的门店沿用原有口径（0 配送费、不拦截）；
    // 已配置配送区域且能拿到收货坐标时，按实际命中的区域计算并在范围外拒绝下单。
    const activeAreas = await this.deliveryAreaRepo.find({
      where: { storeId: store.id, status: 1 },
    });
    let deliveryArea = activeAreas.length
      ? [...activeAreas].sort(
          (a, b) => Number(a.deliveryFee) - Number(b.deliveryFee),
        )[0]
      : null;
    let deliveryFee = deliveryArea ? Number(deliveryArea.deliveryFee) || 0 : 0;
    let minOrderAmount = deliveryArea
      ? Number(deliveryArea.minOrderAmount) || 0
      : 0;

    if (activeAreas.length > 0) {
      let userLng = Number(body.lng != null ? body.lng : body.longitude);
      let userLat = Number(body.lat != null ? body.lat : body.latitude);
      if ((!userLng || !userLat) && body.addressId) {
        const addrRows = await this.connection.query(
          'SELECT latitude, longitude FROM user_address WHERE id = ? AND profile_user_id = ?',
          [body.addressId, userId],
        );
        if (addrRows && addrRows[0]) {
          userLng = Number(addrRows[0].longitude);
          userLat = Number(addrRows[0].latitude);
        }
      }
      if (userLng && userLat) {
        const matched = matchDeliveryArea(activeAreas, userLng, userLat);
        if (!matched) {
          throw new BadRequestException('收货地址不在门店配送范围内，请更换地址或门店');
        }
        deliveryArea = matched.area;
        deliveryFee = Number(deliveryArea.deliveryFee) || 0;
        minOrderAmount = Number(deliveryArea.minOrderAmount) || 0;
      }
    }

    if (goodsTotal < minOrderAmount) {
      throw new BadRequestException(
        `未达起送价，还差￥${(minOrderAmount - goodsTotal).toFixed(2)}`,
      );
    }

    const discount = 0;
    const couponDiscount = 0;
    const finalTotal = Math.max(
      0,
      Number((goodsTotal + deliveryFee).toFixed(2)),
    );

    // 5. 前端展示金额与服务端重算不一致：价格已变更或请求被篡改
    const clientFinal = Number(body.finalTotal);
    if (!isNaN(clientFinal) && Math.abs(clientFinal - finalTotal) > 0.005) {
      throw new BadRequestException('订单金额已更新，请返回购物车重新确认');
    }

    const queryRunner = this.connection.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const orderNo = Date.now() + '' + Math.floor(Math.random() * 10000);

      // 6. 创建订单（金额全部使用服务端计算结果）
      const order = this.orderRepo.create({
        orderNo,
        userId,
        storeId: store.id,
        storeName: store.storeName,
        addressId: body.addressId,
        addressName: body.addressName,
        addressPhone: body.addressPhone,
        addressDetail: body.addressDetail,
        deliveryTime: body.deliveryTime,
        goodsTotal,
        deliveryFee,
        discount,
        couponDiscount,
        finalTotal,
        remark: body.remark,
        payMethod: body.payMethod,
        payStatus: 0,
        orderStatus: 0,
      });

      // 原子扣减库存（并发安全，失败则整个事务回滚）
      await deductOrderStock(queryRunner, itemSnapshots);

      const savedOrder = await queryRunner.manager.save(OrderEntity, order);

      // 7. 创建订单项（含规格/属性/图片/打包费快照）
      const items = itemSnapshots.map((item) =>
        this.orderItemRepo.create({
          orderId: savedOrder.id,
          orderNo: savedOrder.orderNo,
          productId: item.productId,
          productName: item.productName,
          specId: item.specId,
          specName: item.specName,
          price: item.price,
          count: item.count,
          imageUrl: item.imageUrl,
          attributes: item.attributes,
          packingFee: item.packingFee,
        }),
      );

      await queryRunner.manager.save(OrderItemEntity, items);

      await queryRunner.commitTransaction();
      return savedOrder;
    } catch (error) {
      // 回滚事务
      await queryRunner.rollbackTransaction();
      throw error; // 抛出异常让全局过滤器处理
    } finally {
      // 释放连接
      await queryRunner.release();
    }
  }

  async getList(
    userId: number,
    status: any,
    page: any = 1,
    pageSize: any = 10,
    statusList?: any,
  ) {
    // 将 status 转换为数字
    const statusNum = Number(status);
    const pageNum = Math.max(1, Number(page) || 1);
    const pageSizeNum = Math.max(1, Number(pageSize) || 10);
    // 多状态过滤（如已关闭=6,7,8），优先于单一 status
    // 兼容数组、逗号分隔字符串（form-urlencoded 提交时数组会变成字符串）以及对象
    const rawStatusList = Array.isArray(statusList)
      ? statusList
      : typeof statusList === 'string'
        ? statusList.split(',')
        : statusList && typeof statusList === 'object'
          ? Object.values(statusList)
          : [];
    const statusFilter = rawStatusList
      .map(Number)
      .filter((n) => !isNaN(n));

    // 统一的状态过滤条件
    const applyStatusFilter = (qb: any) => {
      if (statusFilter.length > 0) {
        qb.andWhere('order.order_status IN (:...statusList)', {
          statusList: statusFilter,
        });
      } else if (!isNaN(statusNum) && statusNum > -1) {
        // 传入指定状态，查询该状态
        qb.andWhere('order.order_status = :orderStatus', {
          orderStatus: statusNum,
        });
      } else {
        // 默认（全部）查询所有状态订单，含已取消、超时关闭、退款（6/7/8），保证「全部」口径完整
        qb.andWhere('order.order_status IN (0,1,2,3,4,5,6,7,8)');
      }
      return qb;
    };

    // 1. 统计订单总数（按订单计数，而非明细行）
    const total = await applyStatusFilter(
      this.orderRepo
        .createQueryBuilder('order')
        .where('order.user_id = :userId', { userId }),
    ).getCount();

    // 2. 分页查询当前页订单ID
    const pageIdRows = await applyStatusFilter(
      this.orderRepo
        .createQueryBuilder('order')
        .where('order.user_id = :userId', { userId }),
    )
      .select('order.id', 'id')
      .orderBy('order.created_at', 'DESC')
      .skip((pageNum - 1) * pageSizeNum)
      .take(pageSizeNum)
      .getRawMany();
    const pageOrderIds = pageIdRows.map((row) => row.id);

    const pagination = {
      page: pageNum,
      pageSize: pageSizeNum,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSizeNum)),
    };

    if (pageOrderIds.length === 0) {
      return { list: [], total, pagination };
    }
    
    const queryBuilder = this.orderRepo
      .createQueryBuilder('order')

      // 1. 关联订单明细表 order_item
      .leftJoinAndMapMany(
        'order.items',
        'order_item',
        'item',
        'item.order_id = order.id',
      )

      // 2. 关联门店表
      .leftJoin('store', 'store', 'store.id = order.store_id')
      .leftJoin('product', 'product', 'product.id = item.product_id')
      .leftJoin('t_user', 'user', 'user.business_id = store.business_id')
      .where('order.user_id = :userId', { userId })
      .andWhere('order.id IN (:...pageOrderIds)', { pageOrderIds });

    const orders = await queryBuilder
      .select([
        'order.id as order_id',
        'order.order_no as orderNo',
        'order.order_status as orderStatus',
        'order.final_total as finalTotal',
        'order.created_at as createTime',
        'order.user_id as userId',
        'order.rider_id as riderId',
        'order.rider_name as riderName',
        'order.rider_phone as riderPhone',
        'store.business_id as merchantId',
        'store.id as storeId',
        'user.id as merchantUserId',
        'store.store_name as storeName',
        'store.avatar_img as storeLogo',
        'store.contact_info as contactInfo',

        'item.id as itemId',
        'item.product_id as productId',
        'item.product_name as productName',
        'product.image_url as img',
        'item.spec_name as specName',
        'item.price as unitPrice',
        'item.count as quantity',
      ])

      .orderBy('order.created_at', 'DESC')
      .getRawMany();

    // 格式化结构
    const map = {};
    for (const row of orders) {
      const orderId =
        row.order_id !== undefined ? row.order_id : row.orderId !== undefined ? row.orderId : row.id;

      if (!map[orderId]) {
        map[orderId] = {
          id: orderId,
          orderNo: row.orderNo || row.order_no,
          storeName: row.storeName || row.store_name,
          storeLogo: row.storeLogo || row.store_logo,
          storePhone:row.contactInfo,
          orderStatus: row.orderStatus !== undefined ? row.orderStatus : row.order_status,
          finalTotal: row.finalTotal || row.final_total,
          createTime: row.createTime || row.created_at,
          userId: row.userId,
          riderId: row.riderId || row.rider_id,
          riderName: row.riderName || row.rider_name,
          riderPhone: row.riderPhone || row.rider_phone,
          merchantUserId: row.merchantUserId,
          merchantId: row.merchantId,
          storeId: row.storeId || row.store_id,
          items: [],
        };
      }

      if (row.itemId || row.item_id) {
        map[orderId].items.push({
          goodsName: row.productName || row.product_name,
          productName: row.productName || row.product_name,
          specName: (row.specName || row.spec_name) || '',
          unitPrice: row.unitPrice || '0.00',
          price: row.unitPrice || '0.00',
          quantity: row.quantity || 1,
          count: row.quantity || 1,
          goodsImg: row.img,
        });
      }
    }

    // 按创建时间降序排序，确保最新订单在最前面
    const list = Object.values(map).sort((a: any, b: any) => {
      return new Date(b.createTime).getTime() - new Date(a.createTime).getTime();
    });

    return { list, total, pagination };
  }

  /**
   * 获取订单详情
   * @param orderId 订单ID
   * @param userId 用户ID
   * @returns 订单详情
   */
  async getOrderDetail(orderId: number, userId: number) {
    // 1. 查询订单基本信息
    const order = await this.orderRepo.findOne({
      where: { id: orderId, userId },
    });

    if (!order) {
      return null;
    }

    // 2. 查询订单商品明细
    const goods = await this.orderItemRepo.find({
      where: { orderId },
    });

    const store = await this.storeRepo.findOne({ where: { id: order.storeId } });

    // 商家账号ID（用于「联系商家」IM会话）：与订单列表口径一致，按门店所属商家查商家用户
    let merchantUserId: number | null = null;
    if (store && store.business_id) {
      const merchantUser = await this.connection
        .getRepository(UserEntity)
        .createQueryBuilder('u')
        .where('u.business_id = :businessId', { businessId: store.business_id })
        .andWhere('u.user_type = :userType', { userType: UserTypeEnum.BUSINESSUSER })
        .orderBy('u.id', 'ASC')
        .getOne();
      merchantUserId = merchantUser ? merchantUser.id : null;
    }

    // 3. 格式化返回数据
    return {
      id: order.id,
      orderNo: order.orderNo,
      orderStatus: order.orderStatus,
      orderStatusText: this.getStatusText(order.orderStatus),
      createTime: order.createdAt,
      payMethod: order.payMethod,
      payStatus: order.payStatus,
      payTime: order.payTime,
      deliveryTime: order.deliveryTime || '尽快送达',
      storeId: order.storeId,
      storeName: order.storeName,
      storePhone: store ? store.contactInfo : '',
      storeLogo: store ? store.avatarImg : null,
      merchantId: store ? store.business_id : null,
      merchantUserId,
      goodsTotal: order.goodsTotal,
      deliveryFee: order.deliveryFee,
      discount: order.discount || 0,
      couponDiscount: order.couponDiscount || 0,
      finalTotal: order.finalTotal,
      remark: order.remark || '',
      addressName: order.addressName,
      addressPhone: order.addressPhone,
      addressDetail: order.addressDetail,
      riderId: order.riderId,
      riderName: order.riderName,
      riderPhone: order.riderPhone,
      cancelReason: order.cancelReason,
      cancelTime: order.cancelTime,
      acceptTime: order.acceptTime,
      prepareTime: order.prepareTime,
      deliveryStartTime: order.deliveryStartTime,
      deliveryEndTime: order.deliveryEndTime,
      userId: order.userId,
      goods: goods.map((item) => ({
        id: item.id,
        productId: item.productId,
        productName: item.productName,
        specName: item.specName,
        price: item.price,
        count: item.count,
        img: item.imageUrl || null,
      })),
    };
  }
 
  /**
   * 用户取消订单（仅限待支付、待接单状态）
   */
  async cancel(orderId: number, userId: number, cancelReason?: string) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId, userId },
    });

    if (!order) {
      return { success: false, message: '订单不存在' };
    }

    // 只有待支付和待接单状态的订单可以取消
    if (
      order.orderStatus !== OrderStatus.UNPAID &&
      order.orderStatus !== OrderStatus.PENDING_ACCEPT
    ) {
      return { success: false, message: '订单状态不允许取消' };
    }

    const queryRunner = this.connection.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      await queryRunner.manager.update(OrderEntity, orderId, {
        orderStatus: OrderStatus.CANCELED_MANUAL,
        cancelReason: cancelReason || '用户主动取消',
        cancelTime: new Date(),
      });
      // 归还库存，避免取消后库存被占用
      await restoreOrderStock(queryRunner, orderId);
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }

    // 通知商家（room 按商家用户ID：store -> business_id -> t_user）
    await this.emitToMerchant(order.storeId, 'order_canceled_by_user', {
      orderId,
      orderNo: order.orderNo,
      cancelReason: cancelReason || '用户主动取消',
      timestamp: new Date(),
    });

    return { success: true, message: '订单已取消' };
  }

  /**
   * 用户确认收货
   */
  async confirmReceipt(orderId: number, userId: number) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId, userId },
    });

    if (!order) {
      return { success: false, message: '订单不存在' };
    }

    if (order.orderStatus !== OrderStatus.PEISONGZHONG) {
      return { success: false, message: '订单状态不正确' };
    }

    await this.orderRepo.update(orderId, {
      orderStatus: OrderStatus.YIWANCHENG,
      deliveryEndTime: new Date(),
    });

    // 通知商家（room 按商家用户ID：store -> business_id -> t_user）
    await this.emitToMerchant(order.storeId, 'order_completed', {
      orderId,
      orderNo: order.orderNo,
      status: OrderStatus.YIWANCHENG,
      timestamp: new Date(),
    });
    // 用户确认收货即订单送达，推送商家端订单送达提醒
    await this.emitToMerchant(order.storeId, 'order_delivered', {
      orderId,
      orderNo: order.orderNo,
      status: OrderStatus.YIWANCHENG,
      statusText: '订单已送达',
      timestamp: new Date(),
    });

    return { success: true, message: '确认收货成功' };
  }

  /**
   * 向商家用户房间推送事件（store -> business_id -> t_user，与新订单推送口径一致）
   */
  private async emitToMerchant(storeId: number, event: string, payload: any) {
    try {
      const store = await this.storeRepo.findOne({
        where: { id: storeId },
        select: ['business_id'],
      });
      if (!store || !store.business_id) return;
      const merchantUser = await this.connection
        .getRepository(UserEntity)
        .findOne({ where: { business_id: store.business_id }, select: ['id'] });
      if (merchantUser) {
        this.chatGateway.server.to(`user_${merchantUser.id}`).emit(event, payload);
      }
    } catch (error) {
      // 推送失败不影响主流程
    }
  }

  /**
   * 用户申请退款
   */
  async applyRefund(
    orderId: number,
    userId: number,
    refundData: { reason: string; refundAmount?: number },
  ) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId, userId },
    });

    if (!order) {
      return { success: false, message: '订单不存在' };
    }

    // 只有已支付且未完成的订单可以申请退款
    const allowRefundStatuses = [
      OrderStatus.PENDING_ACCEPT,
      OrderStatus.ACCEPTED_PREPARE,
      OrderStatus.DAIPEISONG,
      OrderStatus.PEISONGZHONG,
      OrderStatus.YIWANCHENG,
    ];

    if (!allowRefundStatuses.includes(order.orderStatus)) {
      return { success: false, message: '当前订单状态不允许退款' };
    }

    // TODO: 这里应该创建退款记录到 refund 表
    // 简化版：直接标记为退款状态

    await this.orderRepo.update(orderId, {
      orderStatus: OrderStatus.REFUND_ALL_PART,
      cancelReason: refundData.reason,
    });

    // 通知商家：房间按商家用户ID（store -> business_id -> t_user），与新订单推送口径一致
    const store = await this.storeRepo.findOne({
      where: { id: order.storeId },
      select: ['business_id'],
    });
    if (store && store.business_id) {
      const merchantUser = await this.connection
        .getRepository(UserEntity)
        .findOne({ where: { business_id: store.business_id }, select: ['id'] });
      if (merchantUser) {
        this.chatGateway.server
          .to(`user_${merchantUser.id}`)
          .emit('refund_applied', {
            orderId,
            orderNo: order.orderNo,
            reason: refundData.reason,
            refundAmount: refundData.refundAmount || order.finalTotal,
            timestamp: new Date(),
          });
      }
    }

    return { success: true, message: '退款申请已提交' };
  }

  /**
   * 获取订单物流/配送信息
   */
  async getDeliveryInfo(orderId: number, userId: number) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId, userId },
      select: [
        'id',
        'orderNo',
        'orderStatus',
        'riderId',
        'riderName',
        'riderPhone',
        'deliveryStartTime',
        'deliveryEndTime',
        'addressDetail',
      ],
    });

    if (!order) {
      return { success: false, message: '订单不存在' };
    }

    return {
      success: true,
      data: {
        orderId: order.id,
        orderNo: order.orderNo,
        status: order.orderStatus,
        statusText: this.getStatusText(order.orderStatus),
        riderInfo:
          order.orderStatus >= OrderStatus.PEISONGZHONG
            ? {
                riderId: order.riderId,
                riderName: order.riderName,
                riderPhone: order.riderPhone,
              }
            : null,
        deliveryStartTime: order.deliveryStartTime,
        estimatedDeliveryTime: this.calculateEstimatedDelivery(
          order.deliveryStartTime,
        ),
      },
    };
  }

  /**
   * 获取状态文本
   */
  private getStatusText(status: OrderStatus): string {
    const statusMap = {
      [OrderStatus.UNPAID]: '待支付',
      [OrderStatus.PENDING_ACCEPT]: '待接单',
      [OrderStatus.ACCEPTED_PREPARE]: '备货中',
      [OrderStatus.DAIPEISONG]: '待配送',
      [OrderStatus.PEISONGZHONG]: '配送中',
      [OrderStatus.YIWANCHENG]: '已完成',
      [OrderStatus.CANCELED_MANUAL]: '已取消',
      [OrderStatus.CANCELED_TIMEOUT]: '超时关闭',
      [OrderStatus.REFUND_ALL_PART]: '已退款',
    };
    return statusMap[status] || '未知状态';
  }

  /**
   * 计算预计送达时间
   */
  private calculateEstimatedDelivery(startTime: Date): Date {
    if (!startTime) return null;
    const estimated = new Date(startTime);
    estimated.setMinutes(estimated.getMinutes() + 30); // 默认30分钟送达
    return estimated;
  }

  /**
   * 获取订单统计数量
   * @param userId 用户ID
   * @returns 各状态订单数量
   */
  async getOrderCount(userId: number) {
    const counts = await this.orderRepo
      .createQueryBuilder('order')
      .select('order.order_status as status, COUNT(*) as count')
      .where('order.user_id = :userId', { userId })
      .groupBy('order.order_status')
      .getRawMany();

    const result: any = {
      pending: 0,      // 待付款
      pendingAccept: 0, // 待接单
      preparing: 0,    // 备货中
      waitingDelivery: 0, // 待配送
      delivering: 0,   // 配送中
      completed: 0,    // 已完成
      canceled: 0,     // 已取消
      total: 0,        // 全部订单
    };

    counts.forEach((item: any) => {
      const status = Number(item.status);
      const count = parseInt(item.count);

      switch (status) {
        case OrderStatus.UNPAID:
          result.pending = count;
          break;
        case OrderStatus.PENDING_ACCEPT:
          result.pendingAccept = count;
          break;
        case OrderStatus.ACCEPTED_PREPARE:
          result.preparing = count;
          break;
        case OrderStatus.DAIPEISONG:
          result.waitingDelivery = count;
          break;
        case OrderStatus.PEISONGZHONG:
          result.delivering = count;
          break;
        case OrderStatus.YIWANCHENG:
          result.completed = count;
          break;
        case OrderStatus.CANCELED_MANUAL:
        case OrderStatus.CANCELED_TIMEOUT:
        case OrderStatus.REFUND_ALL_PART:
          result.canceled += count;
          break;
      }

      result.total += count;
    });

    return result;
  }
}
