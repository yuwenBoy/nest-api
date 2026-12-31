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
import { StoreSpecialHoursEntity } from '../../../../entities/store/store_special_hours.entity';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { UserInfoDto } from '../../system/dto/user/userInfo.dto';
import { isPlatformUser, toPositiveInt } from '../../../../utils/store-access';

@Injectable()
export class SpecialHoursService {
  constructor(
    @InjectRepository(StoreSpecialHoursEntity)
    private readonly specialHoursRepository: Repository<StoreSpecialHoursEntity>,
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
   * 分页查询特殊营业时间列表
   * @param parameter { storeId, specialDate, type, page, size }
   * @param businessId 当前登录商家ID（用于权限校验）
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
    // 商家按 storeId 查询前必须先校验归属，防止越权读取其它商户特殊营业时间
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

      const qb = this.specialHoursRepository
        .createQueryBuilder('sh')
        .where(
          new Brackets((qb) => {
            if (requestedStoreId) {
              qb.andWhere('sh.store_id = :storeId', {
                storeId: requestedStoreId,
              });
            } else if (!isPlatform) {
              // 商家不传 storeId 时，只查自己的门店
              if (storeIds.length > 0) {
                qb.andWhere('sh.store_id IN (:...storeIds)', { storeIds });
              } else {
                qb.andWhere('1 = 0');
              }
            }
            // 管理员不传 storeId 时，查所有（不加门店过滤条件）
            if (parameter.specialDate) {
              qb.andWhere('sh.special_date = :specialDate', {
                specialDate: parameter.specialDate,
              });
            }
            if (parameter.type !== undefined && parameter.type !== null && parameter.type !== '') {
              qb.andWhere('sh.type = :type', { type: parameter.type });
            }
          }),
        )
        .orderBy('sh.special_date', 'ASC')
        .skip((pageIndex - 1) * Number(pageSize))
        .take(pageSize);

      const [data, count] = await qb.getManyAndCount();

      // businessHours 字段 JSON 字符串转数组，并补充门店名称
      const list = data.map((item) => {
        return {
          ...item,
          storeName: storeMap.get(item.storeId) || '',
          businessHours: this.parseBusinessHours(item.businessHours),
        };
      });

      return {
        content: list,
        page: pageIndex,
        size: pageSize,
        totalElements: count,
        totalPage: Math.ceil(count / pageSize),
      };
    } catch (error) {
      Logger.error(`查询特殊营业时间列表失败，原因：${JSON.stringify(error)}`);
      if (error instanceof HttpException) throw error;
      throw new HttpException(
        '查询特殊营业时间列表失败',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 新增特殊营业时间
   */
  async create(data: any, userInfo: UserInfoDto): Promise<any> {
    try {
      await this.validateStoreOwner(data.storeId, userInfo.business_id, isPlatformUser(userInfo));

      // 同一门店同一日期只能有一条记录
      const exist = await this.specialHoursRepository.findOne({
        where: { storeId: data.storeId, specialDate: data.specialDate },
      });
      if (exist) {
        throw new HttpException(
          `日期 ${data.specialDate} 已存在特殊营业时间设置`,
          HttpStatus.BAD_REQUEST,
        );
      }

      const entity = this.specialHoursRepository.create({
        storeId: data.storeId,
        specialDate: data.specialDate,
        type: data.type || 2,
        businessHours: this.stringifyBusinessHours(data.businessHours),
        remark: data.remark || null,
      });
      return await this.specialHoursRepository.save(entity);
    } catch (error) {
      Logger.error(`新增特殊营业时间失败，原因：${JSON.stringify(error)}`);
      if (error instanceof HttpException) throw error;
      throw new HttpException('新增失败', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * 编辑特殊营业时间
   */
  async update(data: any, userInfo: UserInfoDto): Promise<any> {
    try {
      if (!data.id) {
        throw new HttpException('ID不能为空', HttpStatus.BAD_REQUEST);
      }
      const exist = await this.specialHoursRepository.findOne({
        where: { id: data.id },
      });
      if (!exist) {
        throw new HttpException('记录不存在', HttpStatus.NOT_FOUND);
      }
      await this.validateStoreOwner(exist.storeId, userInfo.business_id, isPlatformUser(userInfo));

      // 日期变更时校验唯一性
      if (data.specialDate && data.specialDate !== exist.specialDate) {
        const dup = await this.specialHoursRepository.findOne({
          where: { storeId: exist.storeId, specialDate: data.specialDate },
        });
        if (dup && dup.id !== data.id) {
          throw new HttpException(
            `日期 ${data.specialDate} 已存在特殊营业时间设置`,
            HttpStatus.BAD_REQUEST,
          );
        }
      }

      exist.specialDate = data.specialDate || exist.specialDate;
      exist.type = data.type !== undefined ? data.type : exist.type;
      exist.businessHours = this.stringifyBusinessHours(
        data.businessHours,
        exist.type === 2 ? exist.businessHours : null,
      );
      exist.remark = data.remark !== undefined ? data.remark : exist.remark;

      return await this.specialHoursRepository.save(exist);
    } catch (error) {
      Logger.error(`编辑特殊营业时间失败，原因：${JSON.stringify(error)}`);
      if (error instanceof HttpException) throw error;
      throw new HttpException('编辑失败', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * 删除（支持批量，ids 为数组）
   */
  async delete(ids: any, userInfo: UserInfoDto): Promise<any> {
    try {
      const idList = Array.isArray(ids) ? ids : [ids];
      if (idList.length === 0) {
        throw new HttpException('请选择要删除的数据', HttpStatus.BAD_REQUEST);
      }

      // 权限校验：所有待删除记录必须属于当前商家的门店
      for (const id of idList) {
        const record = await this.specialHoursRepository.findOne({
          where: { id },
        });
        if (!record) continue;
        await this.validateStoreOwner(record.storeId, userInfo.business_id, isPlatformUser(userInfo));
      }

      const result = await this.specialHoursRepository.delete(idList);
      return result.affected > 0;
    } catch (error) {
      Logger.error(`删除特殊营业时间失败，原因：${JSON.stringify(error)}`);
      if (error instanceof HttpException) throw error;
      throw new HttpException('删除失败', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * businessHours 序列化：数组 → JSON 字符串
   * type=1（全天休息）时清空时段
   */
  private stringifyBusinessHours(
    businessHours: any,
    fallback?: string,
  ): string | null {
    if (Array.isArray(businessHours)) {
      return JSON.stringify(businessHours);
    }
    if (typeof businessHours === 'string' && businessHours) {
      return businessHours;
    }
    return fallback || null;
  }

  /**
   * businessHours 反序列化：JSON 字符串 → 数组
   */
  private parseBusinessHours(businessHours: string): any[] {
    if (!businessHours) return [];
    try {
      const parsed = JSON.parse(businessHours);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }
}
