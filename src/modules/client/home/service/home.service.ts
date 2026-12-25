import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import axios from 'axios';
import { InjectRepository } from '@nestjs/typeorm';
import { ProductEntity } from '../../../../entities/product/product.entity';
import { ProductGroupEntity } from '../../../../entities/product/product_group.entity';
import { ProductGroupRelationEntity } from '../../../../entities/product/product_group_relation.entity';
import { ProductSpecEntity } from '../../../../entities/product/product_spec.entity';
import { ProductSpecAttrRelationEntity } from '../../../../entities/product/product_spec_attr_relation.entity';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { OrderEntity, OrderStatus } from '../../../../entities/business/order.entity';
import { StoreDeliveryAreaEntity } from '../../../../entities/store/store_deliveryarea.entity';
import { StoreSpecialHoursEntity } from '../../../../entities/store/store_special_hours.entity';
import { BusinessCategoryEntity } from '../../../../entities/business/category.entity';
import { BusinessCategoryRelationEntity } from '../../../../entities/business/business_category_relation.entity';
import {
  ProductAuditStatusEnum,
  ProductSaleStatusEnum,
  StoreStatusEnum,
} from '../../../../enum/business_enum';
import { PageListVo } from '../../../common/page/pageList';
import { In, MoreThan, Repository } from 'typeorm';
import { DataSource } from 'typeorm';

@Injectable()
export class HomeService {
  constructor(
    @InjectRepository(StoreEntity)
    private readonly storeRepository: Repository<StoreEntity>,
    @InjectRepository(ProductEntity)
    private readonly productRepo: Repository<ProductEntity>,
    @InjectRepository(ProductSpecEntity)
    private readonly productSpecRepo: Repository<ProductSpecEntity>,
    @InjectRepository(ProductGroupEntity)
    private readonly productGroupRepo: Repository<ProductGroupEntity>,
    @InjectRepository(ProductGroupRelationEntity)
    private readonly productGroupRelationRepo: Repository<ProductGroupRelationEntity>,
    @InjectRepository(ProductSpecAttrRelationEntity)
    private readonly productSpecAttrRelationRepo: Repository<ProductSpecAttrRelationEntity>,
    @InjectRepository(StoreDeliveryAreaEntity)
    private readonly deliveryAreaRepo: Repository<StoreDeliveryAreaEntity>,
    @InjectRepository(StoreSpecialHoursEntity)
    private readonly specialHoursRepo: Repository<StoreSpecialHoursEntity>,
    @InjectRepository(OrderEntity)
    private readonly orderRepo: Repository<OrderEntity>,
    @InjectRepository(BusinessCategoryEntity)
    private readonly categoryRepo: Repository<BusinessCategoryEntity>,
    @InjectRepository(BusinessCategoryRelationEntity)
    private readonly categoryRelationRepo: Repository<BusinessCategoryRelationEntity>,
    private dataSource: DataSource,
  ) {}

  /**
   * 查询分页列表
   * @param parameter 查询条件
   * @returns list
   */
  /**
   * 查询分页列表
   * @param parameter 查询条件
   * @returns list
   */
  async pageQuery(parameter: any): Promise<PageListVo> {
    try {
      const [pageIndex, pageSize] = [parameter.page, parameter.size];

      const userLat = Number(parameter.lat); // 用户纬度
      const userLng = Number(parameter.lng); // 用户经度

      // 1. 查询门店列表
      let qb = this.storeRepository
        .createQueryBuilder('store')
        .skip((pageIndex - 1) * Number(pageSize))
        .take(pageSize);

      // 添加筛选条件
      if (parameter.name) {
        qb.andWhere('store.storeName LIKE :name', {
          name: `%${parameter.name}%`,
        });
      }

      // 按经营范围分类筛选（含该分类的所有下级分类）
      if (parameter.categoryId) {
        const categoryIds = await this.getCategorySubTreeIds(
          Number(parameter.categoryId),
        );
        const relations = await this.categoryRelationRepo.find({
          where: { categoryId: In(categoryIds) },
          select: ['businessId'],
        });
        const businessIds = [
          ...new Set(relations.map((r) => Number(r.businessId))),
        ];
        if (businessIds.length === 0) {
          return {
            content: [],
            page: pageIndex,
            size: pageSize,
            totalElements: 0,
            totalPage: 0,
          };
        }
        qb.andWhere('store.business_id IN (:...businessIds)', { businessIds });
      }

      // 仅展示营业中/暂停营业的门店，与详情接口口径一致
      qb.andWhere('store.status IN (:...visibleStatus)', {
        visibleStatus: [StoreStatusEnum.ONLINE, StoreStatusEnum.PAUSE],
      });

      const [stores, count] = await qb.getManyAndCount();

      if (stores.length === 0) {
        return {
          content: [],
          page: pageIndex,
          size: pageSize,
          totalElements: 0,
          totalPage: 0,
        };
      }

      // 2. 查询营业时间
      const storeIds = stores.map((s) => s.id);
      const hoursList = await this.dataSource
        .createQueryBuilder()
        .select('h')
        .from('store_hours', 'h')
        .where('h.store_id IN (:...storeIds)', { storeIds })
        .getRawMany();

      console.log('hoursList', hoursList);

      // 2.1 查询配送区域配置
      const deliveryAreasList = await this.deliveryAreaRepo
        .createQueryBuilder('da')
        .where('da.storeId IN (:...storeIds)', { storeIds })
        .andWhere('da.status = :status', { status: 1 })
        .orderBy('da.storeId', 'ASC')
        .addOrderBy('da.deliveryFee', 'ASC')
        .getMany();

      // 构建配送区域映射（storeId -> 最低配送费/起送价）
      const deliveryAreaMap = new Map();
      for (const da of deliveryAreasList) {
        if (!deliveryAreaMap.has(da.storeId)) {
          deliveryAreaMap.set(da.storeId, {
            delivery_fee: da.deliveryFee,
            min_order_amount: da.minOrderAmount,
            delivery_time: da.estimatedTime || 30,
            area_count: 1,
          });
        }
      }

      // 2.2 统计各门店近30天已完成订单数（月售）
      const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const monthlySalesList = await this.orderRepo
        .createQueryBuilder('o')
        .select('o.storeId', 'storeId')
        .addSelect('COUNT(o.id)', 'sales')
        .where('o.storeId IN (:...storeIds)', { storeIds })
        .andWhere('o.orderStatus = :status', {
          status: OrderStatus.YIWANCHENG,
        })
        .andWhere('o.createdAt >= :monthAgo', { monthAgo })
        .groupBy('o.storeId')
        .getRawMany();

      const monthlySalesMap = new Map<number, number>();
      monthlySalesList.forEach((item) => {
        monthlySalesMap.set(Number(item.storeId), Number(item.sales));
      });

      // 3. 构建 hoursMap（兼容 h_ 前缀 + 类型转换）
      const hoursMap = new Map();
      hoursList.forEach((h) => {
        const storeId = h.store_id ?? h.h_store_id;
        const rawDay = Number(h.day_of_week ?? h.h_day_of_week);
        // 管理端保存时 0 表示周日，统一规范为 7 以便与 currentDay 匹配
        const dayOfWeek = rawDay === 0 ? 7 : rawDay;
        const startTime = h.start_time ?? h.h_start_time;
        const endTime = h.end_time ?? h.h_end_time;

        if (!hoursMap.has(storeId)) {
          hoursMap.set(storeId, []);
        }
        hoursMap.get(storeId).push({
          dayOfWeek,
          startTime,
          endTime,
        });
      });

      console.log('hoursMap', hoursMap);

      // 4. 计算营业状态
      const now = new Date();
      const jsDay = now.getDay();
      const currentDay = jsDay === 0 ? 7 : jsDay;
      const currentTime = now.getHours() * 60 + now.getMinutes();

      const enrichedData = stores.map((store) => {
        const storeHours = hoursMap.get(store.id) || [];
        const todayHours = storeHours.find((h) => h.dayOfWeek === currentDay);

        // 未配置营业时间的门店（如刚审核上线的新门店）默认营业，与详情接口 getTodayStatus 口径保持一致
        let status = '营业中';
        let nextOpenTime = null;
        let todayHoursStr = null;

        if (storeHours.length > 0 && todayHours) {
          const startMinutes = this.timeToMinutes(todayHours.startTime);
          const endMinutes = this.timeToMinutes(todayHours.endTime);
          todayHoursStr = `${todayHours.startTime.slice(
            0,
            5,
          )}-${todayHours.endTime.slice(0, 5)}`;

          if (endMinutes < startMinutes) {
            if (currentTime >= startMinutes || currentTime <= endMinutes) {
              status = '营业中';
            } else if (currentTime < startMinutes) {
              status = '休息中';
              nextOpenTime = todayHours.startTime.slice(0, 5);
            } else {
              status = '已打烊';
              nextOpenTime = this.getNextOpenTime(storeHours, currentDay);
            }
          } else {
            if (currentTime >= startMinutes && currentTime <= endMinutes) {
              status = '营业中';
            } else if (currentTime < startMinutes) {
              status = '休息中';
              nextOpenTime = todayHours.startTime.slice(0, 5);
            } else {
              status = '已打烊';
              nextOpenTime = this.getNextOpenTime(storeHours, currentDay);
            }
          }
        } else if (storeHours.length > 0) {
          status = '今日休息';
          nextOpenTime = this.getNextOpenTime(storeHours, currentDay);
        }

        // 暂停营业的门店，无论营业时间一律按休息中展示
        if (Number(store.status) === StoreStatusEnum.PAUSE) {
          status = '休息中';
        }

        // ====================== 距离计算 ======================
        let distance = 0;
        let distanceText = '未知距离';
        if (userLat && userLng && store.latitude && store.longitude) {
          distance = this.calculateDistance(
            userLat,
            userLng,
            store.latitude,
            store.longitude,
          );
          // 距离显示格式：<100m、344m、1.5km
          if (distance < 100) {
            distanceText = '<100m';
          } else if (distance < 1000) {
            distanceText = `${Math.round(distance)}m`;
          } else {
            distanceText = `${(distance / 1000).toFixed(1)}km`;
          }
        }
        // ======================================================

        // 获取配送区域信息
        const deliveryInfo = deliveryAreaMap.get(store.id) || {
          delivery_fee: 0,
          min_order_amount: 0,
          delivery_time: 30,
        };

        return {
          ...store,
          business_status: status,
          next_open_time: nextOpenTime,
          today_hours: todayHoursStr,
          dayWeek: currentDay,
          distance: Math.round(distance),
          distanceText,
          delivery_fee: deliveryInfo.delivery_fee,
          min_order_amount: deliveryInfo.min_order_amount,
          delivery_time: deliveryInfo.delivery_time,
          monthly_sales: monthlySalesMap.get(store.id) || 0,
        };
      });

      return {
        content: enrichedData,
        page: pageIndex,
        size: pageSize,
        totalElements: count,
        totalPage: Math.ceil(count / pageSize),
      };
    } catch (error) {
      console.error('查询失败:', error);
      throw new HttpException(
        '查询分页列表失败',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 获取门店经营范围分类（二级分类，用于首页 tab 筛选）
   * 返回顶级分类下的次级分类，按父级排序值、自身排序值排序
   */
  async getStoreCategories(): Promise<any[]> {
    const categories = await this.categoryRepo.find({
      order: { sort: 'ASC', id: 'ASC' },
    });
    const topIds = categories
      .filter((c) => Number(c.parent_id) === 0)
      .map((c) => Number(c.id));
    // 二级分类：父级为顶级分类
    return categories
      .filter((c) => topIds.includes(Number(c.parent_id)))
      .map((c) => ({
        id: Number(c.id),
        name: c.name,
        parentId: Number(c.parent_id),
        sort: c.sort,
      }));
  }

  /**
   * 获取分类及其所有下级分类 ID（筛选门店时需包含子分类）
   */
  private async getCategorySubTreeIds(categoryId: number): Promise<number[]> {
    const categories = await this.categoryRepo.find({
      select: ['id', 'parent_id'],
    });
    const ids = [categoryId];
    const queue = [categoryId];
    while (queue.length > 0) {
      const pid = queue.shift();
      for (const c of categories) {
        const cid = Number(c.id);
        if (Number(c.parent_id) === pid && !ids.includes(cid)) {
          ids.push(cid);
          queue.push(cid);
        }
      }
    }
    return ids;
  }

  private calculateDistance(
    lat1: number,
    lng1: number,
    lat2: any,
    lng2: any,
  ): number {
    const rad = (d: number) => (d * Math.PI) / 180;
    const R = 6371; // 地球半径 km
    const dLat = rad(lat2 - lat1);
    const dLng = rad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(lat1)) *
        Math.cos(rad(lat2)) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    const s = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return s * R * 1000; // 返回 米
  }

  private timeToMinutes(timeStr: string): number {
    if (!timeStr) return 0;
    const [hours, minutes] = timeStr.split(':').map(Number);
    return hours * 60 + minutes;
  }

  private getNextOpenTime(hours: any[], currentDay: number): string {
    for (let i = 1; i <= 7; i++) {
      const nextDay = currentDay + i > 7 ? currentDay + i - 7 : currentDay + i;
      const nextHours = hours.find((h) => h.dayOfWeek === nextDay);
      if (nextHours) {
        const dayNames = {
          1: '周一',
          2: '周二',
          3: '周三',
          4: '周四',
          5: '周五',
          6: '周六',
          7: '周日',
        };
        return `${dayNames[nextDay]} ${nextHours.startTime.slice(0, 5)}`;
      }
    }
    return '暂无排班';
  }
  /**
   * 查询门店详情
   */
  async getStoreDetail(storeId: any): Promise<any> {
    // 1. 查询门店
    const store = await this.storeRepository.findOne({
      where: {
        id: storeId,
        status: In([StoreStatusEnum.ONLINE, StoreStatusEnum.PAUSE]),
      },
    });
    if (!store) throw new BadRequestException('门店不存在或已下线');

    // 2. 查询分组
    const groups = await this.productGroupRepo.find({
      where: { storeId },
      order: { sort: 'ASC' },
      select: ['id', 'name','description', 'sort'],
    });

    if (!groups.length) {
      return await this.formatResult(store, [], [], storeId);
    }

    const groupIds = groups.map((g) => g.id);

    // 3. 查询商品关联关系
    const groupRelations = await this.productGroupRelationRepo.find({
      where: { groupId: In(groupIds) },
      select: ['productId', 'groupId'],
    });

    if (!groupRelations.length) {
      return await this.formatResult(
        store,
        groups.map((g) => ({ ...g, goods: [] })),
        groups,
        storeId,
      );
    }

    const productIdToGroupId = new Map<number, number>();
    groupRelations.forEach((r) => {
      productIdToGroupId.set(r.productId, r.groupId);
    });

    const productIds = Array.from(productIdToGroupId.keys());

    // 4. 查询商品
    const products = await this.productRepo.find({
      where: {
        id: In(productIds),
        storeId,
        isActive: ProductSaleStatusEnum.UPSALE,
        status: ProductAuditStatusEnum.SUCCESS,
      },
    });

    if (!products.length) {
      return await this.formatResult(
        store,
        groups.map((g) => ({ ...g, goods: [] })),
        groups,
        storeId,
      );
    }

    // 5. 查询规格
    const specs = await this.productSpecRepo.find({
      where: {
        productId: In(productIds),
        stock: MoreThan(0),
      },
      select: ['id', 'productId', 'name', 'price', 'stock'],
    });

    if (!specs.length) {
      return await this.formatResult(
        store,
        groups.map((g) => ({ ...g, goods: [] })),
        groups,
        storeId,
      );
    }

    const specIds = specs.map((s) => s.id);

    // 6. 查询规格属性关联（带去重）
    const relations = await this.productSpecAttrRelationRepo.find({
      where: { productSpecId: In(specIds) },
    });

    // 按 productSpecId 收集属性，使用 Map 去重
    const specAttrMap = new Map<number, Map<string, any>>();

    for (const r of relations) {
      let attrList = r.attributeOptionJson;

      if (typeof attrList === 'string') {
        try {
          attrList = JSON.parse(attrList);
        } catch (e) {
          attrList = [];
        }
      }

      if (!Array.isArray(attrList)) {
        attrList = attrList ? [attrList] : [];
      }

      if (!specAttrMap.has(r.productSpecId)) {
        specAttrMap.set(r.productSpecId, new Map());
      }
      const attrDedupMap = specAttrMap.get(r.productSpecId);

      for (const attr of attrList) {
        const attrId = attr.productSpecAttrId || attr.attrId;
        const optionId = attr.id || attr.optionId;
        const dedupKey = `${attrId}_${optionId}`;

        if (!attrDedupMap.has(dedupKey)) {
          attrDedupMap.set(dedupKey, {
            attrId: attrId,
            attrName: attr.name || attr.attrName || '',
            optionId: optionId,
            optionName: attr.name || attr.optionName || '',
            saleStatus: attr.saleStatus,
          });
        }
      }
    }

    // 转换回数组
    const finalSpecAttrMap = new Map<number, any[]>();
    specAttrMap.forEach((dedupMap, specId) => {
      finalSpecAttrMap.set(specId, Array.from(dedupMap.values()));
    });

    // 7. 组装商品数据
    const productWithProducts = products
      .map((product) => {
        const productSpecs = specs.filter((s) => s.productId === product.id);
        if (!productSpecs.length) return null;

        const specList = productSpecs.map((spec) => {
          const attrs = finalSpecAttrMap.get(spec.id) || [];

          return {
            specId: spec.id,
            specName: spec.name,
            price: spec.price,
            stock: spec.stock,
            attrs: attrs,
          };
        });

        return {
          productId: product.id,
          name: product.productName,
          img: product.imageUrl,
          desc: product.description,
          sales: 9999,
          original: specList[0]?.price || 0,
          groupId: productIdToGroupId.get(product.id),
          specList: specList,
          defaultSpec: specList[0] || null,
          hasManySpec: specList.length > 1,
        };
      })
      .filter(Boolean);

    // 8. 按分组组装
    const groupWithProducts = groups.map((group) => ({
      groupId: group.id,
      name: group.name,
      description: group.description,
      sort: group.sort,
      goods: productWithProducts.filter((p) => p.groupId === group.id),
    }));

    return this.formatResult(store, groupWithProducts, groups, storeId);
  }

  /**
   * 格式化返回结果（前端友好）
   */
  private async formatResult(store, groupWithProducts, groups, storeId: number) {
    // 查询配送区域配置
    const deliveryAreas = await this.deliveryAreaRepo.find({
      where: { storeId, status: 1 },
      order: { deliveryFee: 'ASC' },
    });

    // 获取最低配送费和最低起送价
    let minDeliveryFee = 0;
    let minMinOrderAmount = 0;
    let estimatedTime = 30;

    if (deliveryAreas.length > 0) {
      minDeliveryFee = Math.min(...deliveryAreas.map((a) => a.deliveryFee));
      minMinOrderAmount = Math.min(...deliveryAreas.map((a) => a.minOrderAmount));
      estimatedTime = deliveryAreas[0].estimatedTime || 30;
    }

    // 查询今日营业时间状态
    const todayStatus = await this.getTodayStatus(storeId);
    // 查询一周常规营业时间，合并为「周一至周五 09:00-22:00」这类简短文案
    const weeklyHoursSummary = await this.getWeeklyHoursSummary(storeId);
    const isPaused = Number(store.status) === StoreStatusEnum.PAUSE;
    // 真实可下单状态：营业中 且 在营业时间内
    const isOpen =
      Number(store.status) === StoreStatusEnum.ONLINE && todayStatus.isOpen;

    return {
      storeInfo: {
        id: store.id,
        name: store.storeName,
        logo: store.avatarImg,
        phone: store.contactInfo,
        address: store.detail_address,
        notice: store.notice || store.remark,
        remark: store.remark || '',
        doorPhotos: store.doorPhoto
          ? String(store.doorPhoto)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        envPhotos: store.envPhoto
          ? String(store.envPhoto)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        kitchenPhotos: store.kitchenPhoto
          ? String(store.kitchenPhoto)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        otherPhotos: store.otherPhoto
          ? String(store.otherPhoto)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        latitude: store.latitude || '',
        longitude: store.longitude || '',
        status: store.status,
        monthly_sales: 9999,
        delivery_time: estimatedTime,
        delivery_fee: minDeliveryFee,
        min_order_amount: minMinOrderAmount,
        business_hours: todayStatus.businessHours
          ? todayStatus.businessHours
              .map(
                (h) =>
                  `${String(h.startTime).slice(0, 5)}-${String(h.endTime).slice(0, 5)}`,
              )
              .join(',')
          : '09:00-22:00',
        business_hours_weekly: weeklyHoursSummary.weekly,
        business_hours_text: weeklyHoursSummary.text,
        business_status: isPaused ? '休息中' : todayStatus.status,
        is_open: isOpen,
        delivery_areas: deliveryAreas.map((a) => ({
          id: a.id,
          areaName: a.areaName,
          deliveryFee: a.deliveryFee,
          minOrderAmount: a.minOrderAmount,
          estimatedTime: a.estimatedTime,
        })),
      },
      categories: groupWithProducts,
      isOpen,
      emptyTip: groupWithProducts.every((g) => g.goods.length === 0) ? '该门店暂无在售商品' : '',
    };
  }

  /**
   * 检查配送范围，返回是否可配送、配送费、起送价等信息
   * @param storeId 门店ID
   * @param userLng 用户经度
   * @param userLat 用户纬度
   */
  async checkDeliveryArea(storeId: number, userLng: number, userLat: number): Promise<any> {
    // 1. 查询门店的启用中的配送区域
    const areas = await this.deliveryAreaRepo.find({
      where: { storeId, status: 1 },
    });

    if (!areas || areas.length === 0) {
      // 无配送区域配置，默认不可配送
      return {
        canDeliver: false,
        reason: '该门店暂无配送区域配置',
        deliveryFee: 0,
        minOrderAmount: 0,
        estimatedTime: 0,
      };
    }

    // 2. 检查用户地址是否在任一配送区域内
    for (const area of areas) {
      const inArea = this.isPointInArea(userLng, userLat, area);
      if (inArea.inShape) {
        return {
          canDeliver: true,
          areaName: area.areaName,
          deliveryFee: area.deliveryFee,
          minOrderAmount: area.minOrderAmount,
          estimatedTime: area.estimatedTime,
          distance: inArea.distance,
        };
      }
    }

    return {
      canDeliver: false,
      reason: '收货地址不在配送范围内',
      deliveryFee: 0,
      minOrderAmount: 0,
      estimatedTime: 0,
    };
  }

  /**
   * 检查点是否在配送区域内
   */
  private isPointInArea(lng: number, lat: number, area: StoreDeliveryAreaEntity): { inShape: boolean; distance: number } {
    if (area.shape === 1) {
      // 圆形区域
      if (area.centerLng && area.centerLat && area.radius) {
        const distance = this.calculateDistance(
          lat,
          lng,
          area.centerLat,
          area.centerLng,
        );
        return {
          inShape: distance <= area.radius,
          distance,
        };
      }
      return { inShape: false, distance: 0 };
    } else if (area.shape === 2) {
      // 多边形区域
      if (area.polygonPath) {
        let polygonPath: number[][];
        try {
          polygonPath =
            typeof area.polygonPath === 'string'
              ? JSON.parse(area.polygonPath)
              : area.polygonPath;
        } catch {
          return { inShape: false, distance: 0 };
        }
        const inPolygon = this.isPointInPolygon(lng, lat, polygonPath);
        return { inShape: inPolygon, distance: 0 };
      }
      return { inShape: false, distance: 0 };
    }
    return { inShape: false, distance: 0 };
  }

  /**
   * 判断点是否在多边形内（射线法）
   */
  private isPointInPolygon(lng: number, lat: number, polygon: number[][]): boolean {
    if (!polygon || polygon.length < 3) return false;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const xi = polygon[i][0], yi = polygon[i][1];
      const xj = polygon[j][0], yj = polygon[j][1];
      const intersect =
        yi > lat !== yj > lat &&
        lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  /**
   * 获取今日营业时间状态
   * @param storeId 门店ID
   */
  async getTodayStatus(storeId: number): Promise<any> {
    const today = new Date();
    const dateStr = this.formatDate(today);

    // 1. 查询今日是否有特殊营业时间
    const specialHours = await this.specialHoursRepo.findOne({
      where: {
        storeId,
        specialDate: dateStr,
      },
    });

    // 2. 如果有特殊营业时间，优先使用
    if (specialHours) {
      if (specialHours.type === 1) {
        // 全天休息
        return {
          isOpen: false,
          status: '今日休息',
          type: 'special',
          businessHours: null,
          specialHours: specialHours.businessHours
            ? JSON.parse(specialHours.businessHours)
            : null,
        };
      } else if (specialHours.type === 2) {
        // 特殊营业时段
        let businessHours = [];
        if (specialHours.businessHours) {
          try {
            businessHours =
              typeof specialHours.businessHours === 'string'
                ? JSON.parse(specialHours.businessHours)
                : specialHours.businessHours;
          } catch {
            businessHours = [];
          }
        }
        const nowMinutes = today.getHours() * 60 + today.getMinutes();
        const isOpenNow = businessHours.some(
          (h) =>
            nowMinutes >= this.timeToMinutes(h.startTime) &&
            nowMinutes <= this.timeToMinutes(h.endTime),
        );
        return {
          isOpen: isOpenNow,
          status: isOpenNow ? '营业中' : '休息中',
          type: 'special',
          businessHours,
        };
      }
    }

    // 3. 没有特殊营业时间，查询常规营业时间
    const jsDay = today.getDay();
    const dayOfWeek = jsDay === 0 ? 7 : jsDay;

    const regularHours = await this.dataSource
      .createQueryBuilder()
      .select('h')
      .from('store_hours', 'h')
      .where('h.store_id = :storeId', { storeId })
      .andWhere('h.day_of_week IN (:...days)', {
        days: dayOfWeek === 7 ? [0, 7] : [dayOfWeek],
      })
      .getRawMany();

    if (regularHours && regularHours.length > 0) {
      const h = regularHours[0];
      const startTime = h.start_time ?? h.h_start_time;
      const endTime = h.end_time ?? h.h_end_time;
      const nowMinutes = today.getHours() * 60 + today.getMinutes();
      const startMinutes = this.timeToMinutes(startTime);
      const endMinutes = this.timeToMinutes(endTime);

      let isOpen = false;
      if (endMinutes < startMinutes) {
        isOpen = nowMinutes >= startMinutes || nowMinutes <= endMinutes;
      } else {
        isOpen = nowMinutes >= startMinutes && nowMinutes <= endMinutes;
      }

      return {
        isOpen,
        status: isOpen ? '营业中' : '已打烊',
        type: 'regular',
        businessHours: [{ startTime, endTime }],
      };
    }

    // 今天没有常规营业时间：需区分「已配置其他星期但今天休息」与「完全未配置营业时间」
    if (!regularHours || regularHours.length === 0) {
      const totalHours = await this.dataSource
        .createQueryBuilder()
        .select('h')
        .from('store_hours', 'h')
        .where('h.store_id = :storeId', { storeId })
        .getCount();
      if (totalHours > 0) {
        return {
          isOpen: false,
          status: '今日休息',
          type: 'regular',
          businessHours: null,
        };
      }
    }

    // 4. 没有设置任何营业时间
    return {
      isOpen: true,
      status: '营业中',
      type: 'none',
      businessHours: null,
      tip: '未设置营业时间，默认营业',
    };
  }

  /**
   * 汇总一周常规营业时间，按相同时段的连续星期合并（如「周一至周五 09:00-22:00」）
   */
  private async getWeeklyHoursSummary(
    storeId: number,
  ): Promise<{ weekly: string[]; text: string }> {
    try {
      const rows = await this.dataSource
        .createQueryBuilder()
        .select('h')
        .from('store_hours', 'h')
        .where('h.store_id = :storeId', { storeId })
        .getRawMany();

      const dayLabels: Record<number, string> = {
        1: '周一',
        2: '周二',
        3: '周三',
        4: '周四',
        5: '周五',
        6: '周六',
        7: '周日',
      };
      const slotsByDay: Record<number, string[]> = {
        1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [],
      };

      for (const h of rows || []) {
        const rawDay = Number(h.day_of_week ?? h.h_day_of_week);
        const day = rawDay === 0 ? 7 : rawDay;
        if (!day || day < 1 || day > 7) continue;
        const startTime = String(
          h.start_time ?? h.h_start_time ?? '',
        ).slice(0, 5);
        const endTime = String(h.end_time ?? h.h_end_time ?? '').slice(0, 5);
        if (startTime && endTime) {
          slotsByDay[day].push(`${startTime}-${endTime}`);
        }
      }

      const keyByDay: Record<number, string> = {};
      for (let d = 1; d <= 7; d++) {
        const unique = Array.from(new Set(slotsByDay[d])).sort();
        if (unique.length) keyByDay[d] = unique.join('、');
      }

      const weekly: string[] = [];
      let d = 1;
      while (d <= 7) {
        const key = keyByDay[d];
        if (!key) {
          d++;
          continue;
        }
        let end = d;
        while (end + 1 <= 7 && keyByDay[end + 1] === key) {
          end++;
        }
        const rangeText =
          d === end ? dayLabels[d] : `${dayLabels[d]}至${dayLabels[end]}`;
        weekly.push(`${rangeText} ${key}`);
        d = end + 1;
      }

      return { weekly, text: weekly.join('，') };
    } catch (e) {
      return { weekly: [], text: '' };
    }
  }

  private formatDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
}
