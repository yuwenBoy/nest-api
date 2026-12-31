import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import { PageListVo } from '../../../common/page/pageList';
import { StoreDeliveryAreaEntity } from '../../../../entities/store/store_deliveryarea.entity';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { UserInfoDto } from '../../system/dto/user/userInfo.dto';
import { isPlatformUser, toPositiveInt } from '../../../../utils/store-access';

@Injectable()
export class DeliveryAreaService {
  constructor(
    @InjectRepository(StoreDeliveryAreaEntity)
    private readonly deliveryAreaRepository: Repository<StoreDeliveryAreaEntity>,
    @InjectRepository(StoreEntity)
    private readonly storeRepository: Repository<StoreEntity>,
  ) {}

  /**
   * 校验门店归属：平台按 ID 校验存在性；商家必须属于其 business_id（fail-closed）
   */
  private async validateStoreOwner(
    storeId: number,
    businessId: number,
    isPlatform = false,
  ): Promise<StoreEntity> {
    const target = toPositiveInt(storeId);
    if (!target) {
      throw new ForbiddenException('门店ID无效');
    }
    const where: any = { id: target };
    if (!isPlatform) {
      const bid = toPositiveInt(businessId);
      if (!bid) {
        throw new ForbiddenException('用户商家身份无效');
      }
      where.business_id = bid;
    }
    const store = await this.storeRepository.findOne({ where });
    if (!store) {
      throw new ForbiddenException('门店不存在或无权操作');
    }
    return store;
  }

  /**
   * 分页查询配送区域列表
   * @param parameter { storeId, areaName, status, page, size }
   * storeId 为空时查询当前商家的全部门店（管理员可查全部）
   */
  async pageQuery(
    parameter: any,
    userInfo: UserInfoDto,
  ): Promise<PageListVo> {
    const isPlatform = isPlatformUser(userInfo);
    const businessId = isPlatform ? null : toPositiveInt(userInfo?.business_id);
    if (!isPlatform && !businessId) {
      throw new ForbiddenException('用户商家身份无效');
    }
    // 商家按 storeId 查询前必须先校验归属，防止越权读取其它商户配送范围
    let requestedStoreId: number | null = null;
    if (parameter.storeId !== undefined && parameter.storeId !== null && parameter.storeId !== '') {
      requestedStoreId = toPositiveInt(parameter.storeId);
      if (!requestedStoreId) {
        throw new ForbiddenException('门店ID无效');
      }
      if (!isPlatform) {
        await this.validateStoreOwner(requestedStoreId, businessId, false);
      }
    }
    try {
      const [pageIndex, pageSize] = [parameter.page || 1, parameter.size || 10];

      // 查询门店列表（管理员查所有门店，商家查自己的门店）
      const storeMap = new Map<number, string>();
      let storeIds: number[] = [];
      if (!isPlatform) {
        // 商家：查自己的门店
        const stores = await this.storeRepository.find({
          where: { business_id: businessId },
          select: ['id', 'storeName'],
        });
        storeIds = stores.map((s) => s.id);
        stores.forEach((s) => storeMap.set(s.id, s.storeName));
      } else {
        // 管理员：查所有门店
        const stores = await this.storeRepository.find({
          select: ['id', 'storeName'],
        });
        stores.forEach((s) => storeMap.set(s.id, s.storeName));
      }

      const qb = this.deliveryAreaRepository
        .createQueryBuilder('da')
        .where(
          new Brackets((qb) => {
            if (requestedStoreId) {
              qb.andWhere('da.store_id = :storeId', {
                storeId: requestedStoreId,
              });
            } else if (!isPlatform) {
              // 商家不传 storeId 时，只查自己的门店
              if (storeIds.length > 0) {
                qb.andWhere('da.store_id IN (:...storeIds)', { storeIds });
              } else {
                qb.andWhere('1 = 0');
              }
            }
            // 管理员不传 storeId 时，查所有（不加门店过滤条件）
            if (parameter.areaName) {
              qb.andWhere('da.area_name LIKE :areaName', {
                areaName: `%${parameter.areaName}%`,
              });
            }
            if (
              parameter.status !== undefined &&
              parameter.status !== null &&
              parameter.status !== ''
            ) {
              qb.andWhere('da.status = :status', { status: parameter.status });
            }
          }),
        )
        .orderBy('da.id', 'DESC')
        .skip((pageIndex - 1) * Number(pageSize))
        .take(pageSize);

      const [data, count] = await qb.getManyAndCount();

      const list = data.map((item) => ({
        ...item,
        storeName: storeMap.get(item.storeId) || '',
      }));

      return {
        content: list,
        page: pageIndex,
        size: pageSize,
        totalElements: count,
        totalPage: Math.ceil(count / pageSize),
      };
    } catch (error) {
      Logger.error(`查询配送区域列表失败，原因：${JSON.stringify(error)}`);
      if (error instanceof HttpException) throw error;
      throw new HttpException(
        '查询配送区域列表失败',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 新增配送区域
   */
  async create(data: any, userInfo: UserInfoDto): Promise<any> {
    try {
      await this.validateStoreOwner(data.storeId, userInfo.business_id, isPlatformUser(userInfo));

      this.validateAreaData(data);

      const entity = this.deliveryAreaRepository.create({
        storeId: data.storeId,
        areaName: data.areaName,
        shape: data.shape || 1,
        radius: data.shape === 1 ? data.radius : null,
        centerLng: data.centerLng,
        centerLat: data.centerLat,
        polygonPath: data.shape === 2 ? data.polygonPath : null,
        deliveryFee: data.deliveryFee || 0,
        minOrderAmount: data.minOrderAmount || 0,
        estimatedTime: data.estimatedTime || null,
        status: data.status !== undefined ? data.status : 1,
        remark: data.remark || null,
      });
      return await this.deliveryAreaRepository.save(entity);
    } catch (error) {
      Logger.error(`新增配送区域失败，原因：${JSON.stringify(error)}`);
      if (error instanceof HttpException) throw error;
      throw new HttpException('新增失败', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * 编辑配送区域
   */
  async update(data: any, userInfo: UserInfoDto): Promise<any> {
    try {
      if (!data.id) {
        throw new HttpException('ID不能为空', HttpStatus.BAD_REQUEST);
      }
      const exist = await this.deliveryAreaRepository.findOne({
        where: { id: data.id },
      });
      if (!exist) {
        throw new HttpException('记录不存在', HttpStatus.NOT_FOUND);
      }
      await this.validateStoreOwner(exist.storeId, userInfo.business_id, isPlatformUser(userInfo));

      this.validateAreaData(data);

      exist.areaName = data.areaName || exist.areaName;
      exist.shape = data.shape !== undefined ? data.shape : exist.shape;
      exist.radius = data.shape === 1 ? (data.radius !== undefined ? data.radius : exist.radius) : null;
      exist.centerLng = data.centerLng !== undefined ? data.centerLng : exist.centerLng;
      exist.centerLat = data.centerLat !== undefined ? data.centerLat : exist.centerLat;
      exist.polygonPath = data.shape === 2 ? (data.polygonPath !== undefined ? data.polygonPath : exist.polygonPath) : null;
      exist.deliveryFee = data.deliveryFee !== undefined ? data.deliveryFee : exist.deliveryFee;
      exist.minOrderAmount = data.minOrderAmount !== undefined ? data.minOrderAmount : exist.minOrderAmount;
      exist.estimatedTime = data.estimatedTime !== undefined ? data.estimatedTime : exist.estimatedTime;
      exist.status = data.status !== undefined ? data.status : exist.status;
      exist.remark = data.remark !== undefined ? data.remark : exist.remark;

      return await this.deliveryAreaRepository.save(exist);
    } catch (error) {
      Logger.error(`编辑配送区域失败，原因：${JSON.stringify(error)}`);
      if (error instanceof HttpException) throw error;
      throw new HttpException('编辑失败', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * 删除（支持批量）
   */
  async delete(ids: any, userInfo: UserInfoDto): Promise<any> {
    try {
      const idList = Array.isArray(ids) ? ids : [ids];
      if (idList.length === 0) {
        throw new HttpException('请选择要删除的数据', HttpStatus.BAD_REQUEST);
      }

      for (const id of idList) {
        const record = await this.deliveryAreaRepository.findOne({
          where: { id },
        });
        if (!record) continue;
        await this.validateStoreOwner(record.storeId, userInfo.business_id, isPlatformUser(userInfo));
      }

      const result = await this.deliveryAreaRepository.delete(idList);
      return result.affected > 0;
    } catch (error) {
      Logger.error(`删除配送区域失败，原因：${JSON.stringify(error)}`);
      if (error instanceof HttpException) throw error;
      throw new HttpException('删除失败', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * 切换启用/禁用状态
   * @param data { id, status }
   */
  async toggleStatus(data: any, userInfo: UserInfoDto): Promise<any> {
    try {
      if (!data.id) {
        throw new HttpException('ID不能为空', HttpStatus.BAD_REQUEST);
      }
      const exist = await this.deliveryAreaRepository.findOne({
        where: { id: data.id },
      });
      if (!exist) {
        throw new HttpException('记录不存在', HttpStatus.NOT_FOUND);
      }
      await this.validateStoreOwner(exist.storeId, userInfo.business_id, isPlatformUser(userInfo));

      exist.status = data.status !== undefined ? data.status : (exist.status === 1 ? 0 : 1);
      return await this.deliveryAreaRepository.save(exist);
    } catch (error) {
      Logger.error(`切换配送区域状态失败，原因：${JSON.stringify(error)}`);
      if (error instanceof HttpException) throw error;
      throw new HttpException('操作失败', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * 数据校验：圆形必须有中心和半径，多边形必须有顶点
   */
  private validateAreaData(data: any): void {
    if (!data.areaName) {
      throw new HttpException('区域名称不能为空', HttpStatus.BAD_REQUEST);
    }
    if (data.shape === 1) {
      if (!data.centerLng || !data.centerLat) {
        throw new HttpException('圆形范围必须填写中心点', HttpStatus.BAD_REQUEST);
      }
      if (!data.radius || data.radius < 100) {
        throw new HttpException('配送半径不能小于100米', HttpStatus.BAD_REQUEST);
      }
    } else if (data.shape === 2) {
      let points = data.polygonPath;
      if (typeof points === 'string') {
        try {
          points = JSON.parse(points);
        } catch (e) {
          throw new HttpException('多边形顶点数据格式错误', HttpStatus.BAD_REQUEST);
        }
      }
      if (!Array.isArray(points) || points.length < 3) {
        throw new HttpException('多边形至少需要3个顶点', HttpStatus.BAD_REQUEST);
      }
    } else {
      throw new HttpException('范围类型非法', HttpStatus.BAD_REQUEST);
    }
  }
}
