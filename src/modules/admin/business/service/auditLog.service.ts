import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  InjectConnection,
  InjectEntityManager,
  InjectRepository,
} from '@nestjs/typeorm';
import { BusinessEntity } from '../../../../entities/business/business.entity';
import { Brackets, Connection, Repository } from 'typeorm';
import {
  BusinessStatusEnum,
  ProductAuditStatusEnum,
  StoreStatusEnum,
} from '../../../../enum/business_enum';
import { AuditStatusEnum, AuditTargetType } from '../../../../enum/audit_enum';
import { BusinessCategoryRelationEntity } from '../../../../entities/business/business_category_relation.entity';
import { PageListVo } from '../../../common/page/pageList';
import { UserEntity } from '../../../../entities/admin/t_user.entity';
import { OfflineType, StoreEntity } from '../../../../entities/store/store.entity';
import { AuditLogEntity } from '../../../../entities/business/audit_log.entity';
import { AuditRejectDto } from '../dto/AuditRejectDto';
import { StoreQualificationEntity } from '../../../../entities/store/store_qualification.entity';
import { ProductEntity } from '../../../../entities/product/product.entity';
import { BusinessService } from './business.service';

@Injectable()
export class AuditLogService {
  constructor(
    @InjectRepository(AuditLogEntity)
    private readonly auditLogRepository: Repository<AuditLogEntity>,
    @InjectConnection() // 核心：添加这个装饰器
    private readonly connection: Connection,
    private readonly businessService: BusinessService,
  ) {}

  /**
   * 审核管理列表
   * @param parameter
   * @returns
   */
  async pageAuditLogQuery(parameter: any): Promise<PageListVo> {
    try {
      const pageIndex = Math.max(1, Number(parameter.page) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(parameter.size) || 10));
      const targetTypeNum = Number(parameter.targetType);
      let qb = this.auditLogRepository
        .createQueryBuilder('audit')
        .leftJoinAndMapOne(
          'audit.applicant',
          UserEntity,
          'user',
          'audit.applicantId = user.id',
        )
        .leftJoinAndMapOne(
          'audit.operator',
          UserEntity,
          'user1',
          'audit.operatorId = user1.id',
        )
        // 2. 根据目标类型（1=商家/2、3=门店/4=商品/5=骑手）动态关联目标表
        .leftJoin(
          // 动态判断关联的实体表
          targetTypeNum === 1
            ? BusinessEntity
            : targetTypeNum === 2 || targetTypeNum === 3 || targetTypeNum === 6
            ? StoreEntity
            : targetTypeNum === 4
            ? ProductEntity
            : UserEntity, // 替换为你的骑手实体类路径
          'target', // 统一别名：target
          'audit.targetId = target.id', // 目标ID关联：audit.target_id = 目标表.id
        )
        // 3. 映射目标数据到audit对象（区分类型）
        .leftJoinAndMapOne(
          'audit.business', // 商家数据映射到audit.business
          BusinessEntity,
          'business',
          'audit.targetType = 1 AND audit.targetId = business.id',
        )
        .leftJoinAndMapOne(
          'audit.store', // 门店数据映射到audit.store
          StoreEntity,
          'store',
          '(audit.targetType = 2 or audit.targetType = 3 or audit.targetType = 6) AND audit.targetId = store.id',
        )
        .leftJoinAndMapOne(
          'audit.product', // 商品数据映射到audit.product
          ProductEntity,
          'product',
          'audit.targetType = 4 AND audit.targetId = product.id',
        )
        .leftJoinAndMapOne(
          'audit.rider', // 骑手数据映射到audit.rider
          UserEntity,
          'rider',
          'audit.targetType = 5 AND audit.targetId = rider.id',
        )
        // 原有商家分类关联（仅商家类型生效）
        .leftJoinAndMapMany(
          'audit.businessCategoryRelation',
          BusinessCategoryRelationEntity,
          'bc',
          'audit.targetType = 1 AND audit.targetId = bc.business_id',
        )
        .where(
          parameter.status !== undefined &&
            parameter.status !== null &&
            parameter.status !== ''
            ? 'audit.status = :status'
            : '1=1',
          { status: parameter.status },
        )
        // 新增：目标类型筛选
        .andWhere(
          parameter.targetType ? 'audit.targetType = :targetType' : '1=1',
          {
            targetType: parameter.targetType,
          },
        )
        // 新增：申请人ID筛选
        .andWhere(
          parameter.applicantId ? 'audit.applicantId = :applicantId' : '1=1',
          {
            applicantId: parameter.applicantId,
          },
        )
        // 审核人ID筛选
        .andWhere(
          parameter.operatorId ? 'audit.operatorId = :operatorId' : '1=1',
          { operatorId: parameter.operatorId },
        )
        // 提交时间范围筛选
        .andWhere(
          parameter.createdAtStart
            ? 'audit.createdAt >= :createdAtStart'
            : '1=1',
          { createdAtStart: parameter.createdAtStart ? `${parameter.createdAtStart} 00:00:00` : undefined },
        )
        .andWhere(
          parameter.createdAtEnd ? 'audit.createdAt <= :createdAtEnd' : '1=1',
          { createdAtEnd: parameter.createdAtEnd ? `${parameter.createdAtEnd} 23:59:59` : undefined },
        )
        // 审核时间范围筛选
        .andWhere(
          parameter.auditAtStart ? 'audit.auditAt >= :auditAtStart' : '1=1',
          { auditAtStart: parameter.auditAtStart ? `${parameter.auditAtStart} 00:00:00` : undefined },
        )
        .andWhere(
          parameter.auditAtEnd ? 'audit.auditAt <= :auditAtEnd' : '1=1',
          { auditAtEnd: parameter.auditAtEnd ? `${parameter.auditAtEnd} 23:59:59` : undefined },
        )
        // 关键词模糊查询：审核ID / 商家名称 / 门店名称 / 商品名称 / 申请人 / 审核人
        .andWhere(
          parameter.keyword
            ? new Brackets((qb) => {
                const kw = String(parameter.keyword).trim();
                if (/^\d+$/.test(kw)) {
                  qb.orWhere('audit.id = :idKeyword', { idKeyword: Number(kw) });
                }
                qb.orWhere('business.title LIKE :keyword', { keyword: `%${kw}%` })
                  .orWhere('store.storeName LIKE :keyword', { keyword: `%${kw}%` })
                  .orWhere('product.productName LIKE :keyword', { keyword: `%${kw}%` })
                  .orWhere('user.cname LIKE :keyword', { keyword: `%${kw}%` })
                  .orWhere('user1.cname LIKE :keyword', { keyword: `%${kw}%` });
              })
            : '1=1',
        )
        // 原有商家名称模糊查询（适配目标类型）
        // .andWhere(
        //   new Brackets((qb) => {
        //     if (parameter.title) {
        //       // 商家/门店名称分别匹配
        //       return qb
        //         .orWhere('audit.target_type = 1 AND business.title LIKE :title', { title: `%${parameter.title}%` })
        //         .orWhere('audit.target_type = 2 AND store.name LIKE :title', { title: `%${parameter.title}%` });
        //     } else {
        //       return qb;
        //     }
        //   }),
        // )
        .skip((pageIndex - 1) * Number(pageSize))
        .take(pageSize);

      const [data, count] = await qb.getManyAndCount();
      await this.attachBranchBusinesses(data);
      return {
        ...{ content: data },
        page: pageIndex,
        size: pageSize,
        totalElements: count,
        totalPage: Math.ceil(count / pageSize),
      };
    } catch (error) {
      Logger.error(`查询分页列表失败，原因：${JSON.stringify(error)}`);
      throw new HttpException(
        '查询分页列表失败',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // 获取审核记录详情
  async auditLogDetail(id: number) {
    try {
      // 1. 查询审核主记录
      const audit = await this.auditLogRepository
        .createQueryBuilder('audit')
        // 关联申请人（用户表）
        .leftJoinAndMapOne(
          'audit.applicant',
          UserEntity,
          'user',
          'audit.applicantId = user.id',
        )
        // 关联审核人（操作人）
        .leftJoinAndMapOne(
          'audit.operator',
          UserEntity,
          'operator',
          'audit.operatorId = operator.id',
        )
        // 根据目标类型关联商家/门店
        .leftJoinAndMapOne(
          'audit.business',
          BusinessEntity,
          'business',
          'audit.targetType = 1 AND audit.targetId = business.id',
        )
        .leftJoinAndMapOne(
          'audit.store',
          StoreEntity,
          'store',
          '(audit.targetType = 2 OR audit.targetType = 3 OR audit.targetType = 6) AND audit.targetId = store.id',
        )
        .leftJoinAndMapOne(
          'audit.product',
          ProductEntity,
          'product',
          'audit.targetType = 4 AND audit.targetId = product.id',
        )
        .where('audit.id = :id', { id })
        .getOne();

      if (!audit) {
        throw new HttpException('审核记录不存在', HttpStatus.NOT_FOUND);
      }
      await this.attachBranchBusinesses([audit]);

      // 2. 格式化数据（如时间、状态文本）
      return {
        ...audit,
        // 状态文本
        statusText:
          audit.status === 0
            ? '待审核'
            : audit.status === 1
            ? '审核通过'
            : '审核驳回',
        // 格式化时间
        createdAt: audit.createdAt ? this.formatDate(audit.createdAt) : '-',
        auditAt: audit.auditAt ? this.formatDate(audit.auditAt) : '-',
        // // 申请人/审核人名称（兜底）
        // applicantName: audit.applicant?.name || '-',
        // operatorName: audit.operator?.name || '-',
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      Logger.error(`查询审核详情失败：${error.message}`);
      throw new HttpException(
        '查询审核详情失败',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 新增门店申请（type=6）的门店关联的是分公司门店，公司信息从 afterData.businessId 补充挂载到 business 字段
   */
  private async attachBranchBusinesses(rows: AuditLogEntity[]): Promise<void> {
    const ids = new Set<number>();
    for (const row of rows) {
      if (Number(row.targetType) !== AuditTargetType.STORE_CREATE) continue;
      const bid = Number(
        row.afterData?.businessId || (row as any).store?.business_id,
      );
      if (bid > 0) ids.add(bid);
    }
    if (!ids.size) return;
    const businesses = await this.auditLogRepository.manager
      .getRepository(BusinessEntity)
      .createQueryBuilder('b')
      .whereInIds([...ids])
      .getMany();
    const map = new Map(businesses.map((item) => [Number(item.id), item]));
    for (const row of rows) {
      if (Number(row.targetType) !== AuditTargetType.STORE_CREATE) continue;
      const bid = Number(
        row.afterData?.businessId || (row as any).store?.business_id,
      );
      (row as any).business = map.get(bid) || null;
    }
  }
  // 辅助方法：时间格式化
  private formatDate(date: Date) {
    return new Date(date).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  /**
   * 运营审核通过接口（核心逻辑）
   * @param dto 审核通过参数
   */
  async pass(dto: any) {
    const { auditId, operatorId, operatorName } = dto;

    const queryRunner = this.connection.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      // 1. 查询审核记录是否存在
      const log = await queryRunner.manager.findOne(AuditLogEntity, {
        where: { id: auditId },
      });
      if (!log) {
        throw new NotFoundException('审核记录不存在');
      }

      // 2. 校验审核记录状态（仅待审核可操作）
      if (log.status !== AuditStatusEnum.PENDING) {
        throw new BadRequestException('只能审核【待审核】的记录');
      }

      // 3. 更新审核记录状态
      log.status = AuditStatusEnum.APPROVED; // 改为审核通过
      log.operatorId = operatorId; // 记录操作人ID
      log.auditAt = new Date(); // 审核时间
      log.reason =
        log.targetType === AuditTargetType.BUSINESS
          ? '商家入驻审核通过'
          : log.targetType === AuditTargetType.STORE_CREATE
          ? '新增门店审核通过'
          : log.targetType === AuditTargetType.PRODUCT
          ? '商品审核通过'
          : log.afterData && log.afterData.applyTerminate
          ? '门店注销审核通过'
          : '门店通过审核';
      await queryRunner.manager.save(AuditLogEntity, log);

      if (log.targetType === AuditTargetType.BUSINESS) {
        // 商家入驻审核通过：创建收款账户/登录账号/角色并激活商家
        await this.businessService.approveBusinessForAudit(
          queryRunner.manager,
          log,
          operatorName || 'admin',
        );
      } else if (log.targetType === AuditTargetType.STORE_MODIFY) {
        const store = await queryRunner.manager.findOne(StoreEntity, {
          where: { id: log.targetId },
        });
        if (store) {
          if (log.afterData && log.afterData.applyTerminate) {
            // 门店注销申请审核通过：门店下线（商家主动），不再同步资料
            store.status = StoreStatusEnum.OFFLINE;
            store.offlineType = OfflineType.ACTIVE;
          } else {
            store.status = StoreStatusEnum.AUDIT_APPROVED; // 门店改为审核通过

            if (log.afterData && typeof log.afterData === 'object') {
              // 示例：根据你的afterData结构，同步门店字段（按需调整）
              if (log.afterData.store) {
                store.storeName = log.afterData.store.storeName || store.storeName;
                store.avatarImg = log.afterData.store.avatarUrl || store.avatarImg;
                store.detail_address =
                  log.afterData.store.detail_address || store.detail_address;
                store.district_code =
                  log.afterData.store.district_code || store.district_code;
                if (log.afterData.store.envPhoto !== undefined) {
                  store.envPhoto = log.afterData.store.envPhoto;
                }
                if (log.afterData.store.doorPhoto !== undefined) {
                  store.doorPhoto = log.afterData.store.doorPhoto;
                }
                if (log.afterData.store.kitchenPhoto !== undefined) {
                  store.kitchenPhoto = log.afterData.store.kitchenPhoto;
                }
                if (log.afterData.store.otherPhoto !== undefined) {
                  store.otherPhoto = log.afterData.store.otherPhoto;
                }
                store.latitude = log.afterData.store.latitude || store.latitude;
                store.longitude = log.afterData.store.longitude || store.longitude;
              }
            }
          }
          store.syncOnlineStatus();
          store.updatedAt = new Date();
          await queryRunner.manager.save(StoreEntity, store);
        }

        // 仅资料修改审核写入资质表（注销申请无 licenseInfo/permitInfo，需判空）
        if (
          log.afterData &&
          !log.afterData.applyTerminate &&
          log.afterData.licenseInfo &&
          log.afterData.permitInfo
        ) {
          const storeQualification = new StoreQualificationEntity();
          storeQualification.storeId = log.targetId;
          storeQualification.licenseType = log.afterData.licenseInfo.license_type;
          storeQualification.licenseNo = log.afterData.licenseInfo.license_no;
          storeQualification.companyName = log.afterData.licenseInfo.company_name;
          storeQualification.legalPerson = log.afterData.licenseInfo.legal_person;
          storeQualification.licensePic = log.afterData.licenseInfo.license_pic;
          storeQualification.isLongTerm = log.afterData.licenseInfo.isLongTerm;
          storeQualification.licensePlan = log.afterData.licenseInfo.license_plan;
          storeQualification.licenseValidDate =
            log.afterData.licenseInfo.license_valid_date;
          storeQualification.isRangDate = log.afterData.permitInfo.is_rang_date;
          storeQualification.permitType = log.afterData.permitInfo.permit_type;
          storeQualification.permitNo = log.afterData.permitInfo.permit_no;
          storeQualification.permitName = log.afterData.permitInfo.permit_name;
          storeQualification.permitPic = log.afterData.permitInfo.permit_pic;
          storeQualification.permitExpireDate =
            log.afterData.permitInfo.permit_expireDate;
          storeQualification.permitAddress =
            log.afterData.permitInfo.permit_address;
          storeQualification.permitMainBusiness =
            log.afterData.permitInfo.permit_mainBusiness;
          storeQualification.permitScope = log.afterData.permitInfo.permit_scope;
          storeQualification.permitLegalPerson =
            log.afterData.permitInfo.permit_legalPerson;
          await queryRunner.manager.save(
            StoreQualificationEntity,
            storeQualification,
          );
        }
      } else if (log.targetType === AuditTargetType.STORE_AVATAR) {
        // 修改门店头像
        const store = await queryRunner.manager.findOne(StoreEntity, {
          where: { id: log.targetId },
        });
        if (store) {
          Logger.log('门店头像修改成功');
          store.updatedAt = new Date();
          store.avatarImg = log.afterData.store.avatarUrl || store.avatarImg;
          await queryRunner.manager.save(StoreEntity, store);
        }
      } else if (log.targetType === AuditTargetType.STORE_CREATE) {
        // 新增门店审核通过：回写申请信息，门店置为审核通过待上线（商家可手动上线营业）
        const store = await queryRunner.manager.findOne(StoreEntity, {
          where: { id: log.targetId },
        });
        if (!store) {
          throw new NotFoundException('申请新增的门店不存在或已被删除');
        }
        const businessId = Number(
          log.afterData?.businessId || store.business_id,
        );
        const company = await queryRunner.manager.findOne(BusinessEntity, {
          where: { id: businessId },
        });
        if (!company || Number(company.status) !== Number(BusinessStatusEnum.ACTIVE)) {
          throw new BadRequestException('所属公司主体状态非正常，无法通过分店审核');
        }
        const patch = log.afterData?.store || {};
        if (patch.storeName !== undefined) store.storeName = patch.storeName;
        if (
          patch.detail_address !== undefined ||
          patch.detailAddress !== undefined ||
          patch.address !== undefined
        ) {
          store.detail_address =
            patch.detail_address ?? patch.detailAddress ?? patch.address;
        }
        if (patch.district_code !== undefined) {
          store.district_code = String(patch.district_code || '').slice(0, 6);
        }
        if (patch.contactInfo !== undefined || patch.contactPhone !== undefined) {
          store.contactInfo = patch.contactInfo ?? patch.contactPhone;
        }
        if (patch.avatarImg !== undefined || patch.avatarUrl !== undefined) {
          store.avatarImg = patch.avatarImg ?? patch.avatarUrl;
        }
        if (patch.doorPhoto !== undefined) store.doorPhoto = patch.doorPhoto;
        if (patch.envPhoto !== undefined) store.envPhoto = patch.envPhoto;
        if (patch.kitchenPhoto !== undefined) store.kitchenPhoto = patch.kitchenPhoto;
        if (patch.otherPhoto !== undefined) store.otherPhoto = patch.otherPhoto;
        if (patch.remark !== undefined) store.remark = patch.remark;
        if (patch.notice !== undefined) store.notice = patch.notice;
        if (patch.latitude !== undefined) store.latitude = patch.latitude;
        if (patch.longitude !== undefined) store.longitude = patch.longitude;
        store.status = StoreStatusEnum.AUDIT_APPROVED;
        store.offlineType = OfflineType.ACTIVE;
        store.syncOnlineStatus();
        store.updatedAt = new Date();
        await queryRunner.manager.save(StoreEntity, store);
      } else if (log.targetType === AuditTargetType.PRODUCT) {
        // 商品审核通过：商品可上架售卖
        const product = await queryRunner.manager.findOne(ProductEntity, {
          where: { id: log.targetId },
        });
        if (product) {
          product.status = ProductAuditStatusEnum.SUCCESS;
          await queryRunner.manager.save(ProductEntity, product);
        }
      }
      // 提交事务
      await queryRunner.commitTransaction();
      // 5. 返回统一格式结果
      return { code: 0, msg: '审核通过成功' };
    } catch (error) {
      // 回滚事务
      await queryRunner.rollbackTransaction();
      throw error; // 抛出异常让全局过滤器处理
    } finally {
      // 释放连接
      await queryRunner.release();
    }
  }

  /**
   * 统一提取待审核ID列表（兼容单条与批量）
   */
  private normalizeAuditIds(dto: { auditId?: number; auditIds?: number[] }): number[] {
    const rawIds = Array.isArray(dto.auditIds)
      ? dto.auditIds
      : dto.auditId !== undefined && dto.auditId !== null
      ? [dto.auditId]
      : [];
    return [...new Set(rawIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  }

  /**
   * 批量审核通过
   * 逐条复用单条审核通过的事务逻辑，单条失败不影响其他记录
   */
  async batchPass(dto: any) {
    const ids = this.normalizeAuditIds(dto);
    if (ids.length === 0) {
      throw new BadRequestException('请至少选择一条审核记录');
    }

    const failed: Array<{ auditId: number; message: string }> = [];
    let successCount = 0;

    for (const auditId of ids) {
      try {
        await this.pass({
          ...dto,
          auditId,
        });
        successCount++;
      } catch (error) {
        failed.push({ auditId, message: error.message || '审核通过失败' });
      }
    }

    return {
      success: failed.length === 0,
      message:
        failed.length === 0
          ? `批量审核通过成功，共 ${successCount} 条`
          : `审核通过 ${successCount} 条，失败 ${failed.length} 条`,
      data: {
        total: ids.length,
        successCount,
        failCount: failed.length,
        failed,
      },
    };
  }

  /**
   * 批量审核驳回
   * 逐条复用单条驳回的事务逻辑，单条失败不影响其他记录
   */
  async batchReject(dto: { auditIds?: number[]; auditId?: number; rejectReason?: string | Record<string, any> }, operatorId: number) {
    const ids = this.normalizeAuditIds(dto);
    if (ids.length === 0) {
      throw new BadRequestException('请至少选择一条审核记录');
    }

    let rejectReason: Record<string, any>;
    if (typeof dto.rejectReason === 'string') {
      rejectReason = { '批量驳回': [{ reason: dto.rejectReason.trim() || '审核驳回' }] };
    } else if (dto.rejectReason && typeof dto.rejectReason === 'object') {
      rejectReason = dto.rejectReason;
    } else {
      rejectReason = { '批量驳回': [{ reason: '审核驳回' }] };
    }

    const failed: Array<{ auditId: number; message: string }> = [];
    let successCount = 0;

    for (const auditId of ids) {
      try {
        await this.rejectAuditLog({ auditId, rejectReason }, operatorId);
        successCount++;
      } catch (error) {
        failed.push({ auditId, message: error.message || '审核驳回失败' });
      }
    }

    return {
      success: failed.length === 0,
      message:
        failed.length === 0
          ? `批量驳回成功，共 ${successCount} 条`
          : `驳回 ${successCount} 条，失败 ${failed.length} 条`,
      data: {
        total: ids.length,
        successCount,
        failCount: failed.length,
        failed,
      },
    };
  }

  /**
   * 审核驳回接口（匹配前端调用参数）
   * @param dto 前端传入的auditId + rejectReason
   * @param operatorId 操作人ID（可从token解析，这里先作为参数传入）
   */
  async rejectAuditLog(dto: AuditRejectDto, operatorId: number) {
    // 开启事务，确保审核记录和门店状态更新原子性
    const queryRunner = this.connection.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const { auditId, rejectReason } = dto;

      // 1. 查询审核记录，校验状态
      const auditLog = await queryRunner.manager.findOne(AuditLogEntity, {
        where: { id: auditId },
      });

      if (!auditLog) {
        throw new NotFoundException(`审核记录ID: ${auditId} 不存在`);
      }

      // 只能驳回「审核中」的记录
      if (auditLog.status !== 0) {
        // 假设auditLog的status：0=审核中，1=已通过，2=已驳回
        throw new BadRequestException(
          `审核记录ID: ${auditId} 当前状态不是「审核中」，无法驳回`,
        );
      }

      // 2. 更新审核记录（标记驳回 + 存储结构化驳回原因）
      auditLog.status = AuditStatusEnum.REJECTED; // 审核驳回
      auditLog.reason = JSON.stringify(rejectReason); // 存储前端传入的结构化驳回原因
      auditLog.operatorId = operatorId; // 操作人ID
      auditLog.auditAt = new Date(); // 审核时间
      await queryRunner.manager.save(AuditLogEntity, auditLog);

      // 3. 按目标类型回写目标状态
      let targetInfo: Record<string, any> = {};
      if (auditLog.targetType === AuditTargetType.BUSINESS) {
        // 商家入驻驳回：商家置为审核拒绝
        const business = await queryRunner.manager.findOne(BusinessEntity, {
          where: { id: auditLog.targetId },
        });
        if (business) {
          business.status = BusinessStatusEnum.REJECTED;
          await queryRunner.manager.save(BusinessEntity, business);
          // 同步待审首店，避免商家/门店状态长期不一致
          const pendingStores = await queryRunner.manager.find(StoreEntity, {
            where: {
              business_id: business.id,
              status: StoreStatusEnum.PENDING_AUDIT,
            },
          });
          for (const store of pendingStores) {
            store.status = StoreStatusEnum.AUDIT_REJECTED;
            store.syncOnlineStatus();
            await queryRunner.manager.save(StoreEntity, store);
          }
          targetInfo = {
            businessId: business.id,
            businessStatus: business.status,
          };
        }
      } else if (auditLog.targetType === AuditTargetType.STORE_MODIFY) {
        if (auditLog.afterData && auditLog.afterData.applyTerminate) {
          // 门店注销申请驳回：门店保持原状态，仅记录审核结果
          targetInfo = {
            storeId: auditLog.targetId,
            applyTerminate: false,
          };
        } else {
          // 门店信息修改驳回：门店置为审核驳回
          const store = await queryRunner.manager.findOne(StoreEntity, {
            where: { id: auditLog.targetId },
          });
          if (!store) {
            throw new NotFoundException(
              `审核记录关联的门店ID: ${auditLog.targetId} 不存在`,
            );
          }
          store.status = StoreStatusEnum.AUDIT_REJECTED;
          store.syncOnlineStatus();
          await queryRunner.manager.save(StoreEntity, store);
          targetInfo = { storeId: store.id, storeStatus: store.status };
        }
      } else if (auditLog.targetType === AuditTargetType.STORE_CREATE) {
        // 新增门店审核驳回：门店置为审核驳回，商家可在门店列表修改后重新提交
        const store = await queryRunner.manager.findOne(StoreEntity, {
          where: { id: auditLog.targetId },
        });
        if (!store) {
          throw new NotFoundException(
            `审核记录关联的门店ID: ${auditLog.targetId} 不存在`,
          );
        }
        store.status = StoreStatusEnum.AUDIT_REJECTED;
        store.syncOnlineStatus();
        store.updatedAt = new Date();
        await queryRunner.manager.save(StoreEntity, store);
        targetInfo = { storeId: store.id, storeStatus: store.status };
      } else if (auditLog.targetType === AuditTargetType.PRODUCT) {
        // 商品审核驳回：商品置为审核拒绝
        const product = await queryRunner.manager.findOne(ProductEntity, {
          where: { id: auditLog.targetId },
        });
        if (product) {
          product.status = ProductAuditStatusEnum.ERROR;
          await queryRunner.manager.save(ProductEntity, product);
          targetInfo = {
            productId: product.id,
            productStatus: product.status,
          };
        }
      }
      // targetType=3（门店头像修改）驳回仅更新审核记录，不改门店状态

      // 提交事务
      await queryRunner.commitTransaction();

      return {
        success: true,
        message: `审核记录ID: ${auditId} 驳回成功`,
        data: {
          auditId,
          ...targetInfo,
          rejectReason,
        },
      };
    } catch (error) {
      // 回滚事务
      await queryRunner.rollbackTransaction();
      throw error; // 抛出异常让全局过滤器处理
    } finally {
      // 释放连接
      await queryRunner.release();
    }
  }
}
