import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectEntityManager, InjectRepository } from '@nestjs/typeorm';
import { BusinessEntity } from '../../../../entities/business/business.entity';
import {
  Brackets,
  EntityManager,
  getRepository,
  In,
  QueryBuilder,
  Repository,
} from 'typeorm';
import { CreateMerchantApplicationDto } from '../dto/CreateMerchantApplicationDto';
import {
  BusinessStatusEnum,
  StoreOnlineEnum,
  StoreStatusEnum,
} from '../../../../enum/business_enum';
import { BusinessCategoryRelationEntity } from '../../../../entities/business/business_category_relation.entity';
import { BusinessCategoryEntity } from '../../../../entities/business/category.entity';
import { PageListVo } from '../../../common/page/pageList';
import { CreateMerchantAuditApplicationDto } from '../dto/CreateMerchantAuditApplicationDto';
import { UserEntity } from '../../../../entities/admin/t_user.entity';
import { BusinessAccountEntity } from '../../../../entities/business/business_account.entity';
import { ConfigService } from '@nestjs/config';
import { UserRoleEntity } from '../../../../entities/admin/t_user_role.entity';
import { EmailService } from '../../../common/services/email/email.service';
import { compareSync, hashSync } from 'bcryptjs';
import { randomBytes } from 'crypto';
import { UserTypeEnum } from '../../../../enum/admin_enum';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { AuditLogEntity } from '../../../../entities/business/audit_log.entity';
import { AuditStatusEnum, AuditTargetType } from '../../../../enum/audit_enum';

@Injectable()
export class BusinessService {
  constructor(
    @InjectRepository(BusinessEntity)
    private merchantRepository: Repository<BusinessEntity>,
    @InjectRepository(AuditLogEntity)
    private readonly auditLogRepository: Repository<AuditLogEntity>,
    @InjectRepository(BusinessEntity)
    private readonly businessRepository: Repository<BusinessEntity>,
    private readonly config: ConfigService,
    private readonly emailService: EmailService,
  ) {}

  /**
   * 商家信息查询分页列表
   * @param parameter 查询条件
   * @returns list
   */
  async getBusinessList(
    parameter: any,
    business_id: number,
  ): Promise<PageListVo> {
    try {
      const [pageIndex, pageSize] = [parameter.page, parameter.size];
      let qb = await this.businessRepository
        .createQueryBuilder('business')
        .innerJoinAndMapOne(
          'business.businessCategoryRelation',
          BusinessCategoryRelationEntity,
          'bcr',
          'business.id=bcr.business_id',
        )
        .innerJoinAndMapMany(
          'business.businessCategory',
          BusinessCategoryEntity,
          'bc',
          'bcr.category_id=bc.id',
        )
        .where(
          new Brackets((qb) => {
            if (business_id) {
              return qb.andWhere('business.id=:business_id', {
                business_id: business_id,
              });
            } else {
              return qb;
            }
          }),
        )
        .andWhere(
          new Brackets((qb) => {
            if (parameter.title) {
              return qb.where('business.title LIKE :title', {
                title: `%${parameter.title}%`,
              });
            } else {
              return qb;
            }
          }),
        )
        .andWhere(
          new Brackets((qb) => {
            if (parameter.status) {
              return qb.andWhere('business.status=:status', {
                status: parameter.status,
              });
            } else {
              return qb;
            }
          }),
        )
        // .orderBy(`business.created_at`, 'DESC')
        .skip((pageIndex - 1) * Number(pageSize))
        .take(pageSize);

      const [data, count] = await qb.getManyAndCount();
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

  /**
   * 查询分页列表（商家审核）
   * @param parameter 查询条件
   * @returns list
   */
  async pageQuery(parameter: any): Promise<PageListVo> {
    try {
      const [pageIndex, pageSize] = [parameter.page, parameter.size];
      let qb = this.auditLogRepository
        .createQueryBuilder('audit')
        .innerJoinAndMapOne(
          'audit.business',
          BusinessEntity,
          'business',
          'audit.targetId=business.id',
        )
        .innerJoinAndMapMany(
          'audit.businessCategoryRelation',
          BusinessCategoryRelationEntity,
          'bc',
          'audit.targetId=bc.business_id',
        )
        .where('audit.targetType = :targetType', { targetType: AuditTargetType.BUSINESS })
        .andWhere('audit.status = :status', { status: AuditStatusEnum.PENDING })
        .andWhere(
          new Brackets((qb) => {
            if (parameter.title) {
              return qb.andWhere('business.title LIKE :title', {
                title: `%${parameter.title}%`,
              });
            } else {
              return qb;
            }
          }),
        )
        // .orderBy(`business.created_at`, 'DESC')
        .skip((pageIndex - 1) * Number(pageSize))
        .take(pageSize);

      const [data, count] = await qb.getManyAndCount();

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

  /**
   * 审核管理列表（统一查询所有类型的审核记录）
   * @param parameter 
   * @returns 
   */
  async pageAuditLogQuery(parameter: any): Promise<PageListVo> {
    try {
      const [pageIndex, pageSize] = [parameter.page, parameter.size];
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
        // 根据目标类型动态关联目标表
        .leftJoin(
          parameter.targetType === AuditTargetType.BUSINESS
            ? BusinessEntity
            : parameter.targetType === AuditTargetType.STORE_MODIFY || parameter.targetType === AuditTargetType.STORE_AVATAR || parameter.targetType === AuditTargetType.STORE_CREATE || Number(parameter.targetType) === AuditTargetType.STORE_CREATE
            ? StoreEntity
            : UserEntity,
          'target',
          'audit.targetId = target.id',
        )
        // 映射目标数据到audit对象（区分类型）
        .leftJoinAndMapOne(
          'audit.business',
          BusinessEntity,
          'business',
          'audit.targetType = :businessType AND audit.targetId = business.id',
          { businessType: AuditTargetType.BUSINESS },
        )
        .leftJoinAndMapOne(
          'audit.store',
          StoreEntity,
          'store',
          '(audit.targetType = :storeModifyType OR audit.targetType = :storeAvatarType OR audit.targetType = :storeCreateType) AND audit.targetId = store.id',
          { 
            storeModifyType: AuditTargetType.STORE_MODIFY,
            storeAvatarType: AuditTargetType.STORE_AVATAR,
            storeCreateType: AuditTargetType.STORE_CREATE,
          },
        )
        .leftJoinAndMapOne(
          'audit.rider',
          UserEntity,
          'rider',
          'audit.targetType = :riderType AND audit.targetId = rider.id',
          { riderType: AuditTargetType.RIDER },
        )
        // 商家分类关联（仅商家类型生效）
        .leftJoinAndMapMany(
          'audit.businessCategoryRelation',
          BusinessCategoryRelationEntity,
          'bc',
          'audit.targetType = :businessType AND audit.targetId = bc.business_id',
          { businessType: AuditTargetType.BUSINESS },
        )
        // 基础条件：状态筛选
        .where('audit.status = :status', { status: parameter.status || AuditStatusEnum.PENDING })
        // 目标类型筛选
        .andWhere(
          parameter.targetType ? 'audit.targetType = :targetType' : '1=1',
          {
            targetType: parameter.targetType,
          },
        )
        // 申请人ID筛选
        .andWhere(
          parameter.applicantId ? 'audit.applicantId = :applicantId' : '1=1',
          {
            applicantId: parameter.applicantId,
          },
        )
        // 商家/门店名称模糊查询
        .andWhere(
          new Brackets((qb) => {
            if (parameter.title) {
              return qb
                .orWhere('audit.targetType = :businessType AND business.title LIKE :title', { 
                  businessType: AuditTargetType.BUSINESS,
                  title: `%${parameter.title}%` 
                })
                .orWhere('(audit.targetType = :storeModifyType OR audit.targetType = :storeAvatarType OR audit.targetType = :storeCreateType) AND store.storeName LIKE :title', { 
                  storeModifyType: AuditTargetType.STORE_MODIFY,
                  storeAvatarType: AuditTargetType.STORE_AVATAR,
                  storeCreateType: AuditTargetType.STORE_CREATE,
                  title: `%${parameter.title}%` 
                });
            } else {
              return qb;
            }
          }),
        )
        .skip((pageIndex - 1) * Number(pageSize))
        .take(pageSize);

      const [data, count] = await qb.getManyAndCount();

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

  /**
   * 商家入驻申请
   * @param dto
   * @returns
   */
  async create(
    dto: CreateMerchantApplicationDto,
  ): Promise<AuditLogEntity> {
    return this.merchantRepository.manager.transaction(
      async (transactionalEntityManager) => {
        try {
          const businessLicense = String(dto.businessLicense || '').trim();
          const title = String(dto.title || '').trim();
          const storeName = String(dto.storeName || '').trim() || title;

          // 同一营业执照不允许重复入驻；老商家开分店应登录后在门店列表申请
          const existingMerchants = await transactionalEntityManager.find(
            BusinessEntity,
            { where: { businessLicense } },
          );
          if (
            existingMerchants.some(
              (item) => Number(item.status) === Number(BusinessStatusEnum.APPLYIN),
            )
          ) {
            throw new BadRequestException(
              '该营业执照已有入驻申请正在审核中，请勿重复提交',
            );
          }
          if (
            existingMerchants.some((item) =>
              [
                Number(BusinessStatusEnum.ACTIVE),
                Number(BusinessStatusEnum.END),
              ].includes(Number(item.status)),
            )
          ) {
            throw new BadRequestException(
              '该公司已完成入驻，请使用商家账号登录后在「门店列表」申请新增门店',
            );
          }

          // 创建商家实体
          const merchant = transactionalEntityManager.create(BusinessEntity, {
            title,
            contactName: dto.contactName,
            contactPhone: dto.contactPhone,
            email: dto.email,
            address: dto.address,
            businessLicense,
            healthLicense: dto.healthLicense,
            logoUrl: dto.logoUrl,
            coverUrl: dto.coverUrl,
            description: dto.description,
          });

          // 保存商家表
          const savedMerchant = await transactionalEntityManager.save(merchant);

          // 创建审核记录（使用统一的审核日志表）
          const auditLog = transactionalEntityManager.create(AuditLogEntity, {
            targetId: savedMerchant.id,
            targetType: AuditTargetType.BUSINESS,
            status: AuditStatusEnum.PENDING,
            beforeData: null,
            afterData: {
              title,
              storeName,
              contactName: dto.contactName,
              contactPhone: dto.contactPhone,
              email: dto.email,
              address: dto.address,
              businessLicense,
              healthLicense: dto.healthLicense,
              logoUrl: dto.logoUrl,
              coverUrl: dto.coverUrl,
              description: dto.description,
            },
            applicantId: dto.applicantId || null, // 记录申请人ID
          });

          // 保存审核记录
          const savedAuditLog = await transactionalEntityManager.save(auditLog);

          // 创建首个门店（随公司入驻审核一并审核，通过后统一置为可上线状态）
          const firstStore = transactionalEntityManager.create(StoreEntity, {
            storeName,
            business_id: savedMerchant.id,
            detail_address: savedMerchant.address,
            district_code: '',
            status: StoreStatusEnum.PENDING_AUDIT,
            online: StoreOnlineEnum.DOWNLINE,
            contactInfo: savedMerchant.contactPhone,
            doorPhoto: '',
            envPhoto: '',
            kitchenPhoto: '',
            otherPhoto: '',
            remark: dto.description || '',
            notice: '',
            avatarImg: String(savedMerchant.logoUrl || ''),
            isDefault: 1, // 默认门店
          });

          await transactionalEntityManager.save(firstStore);

          Logger.log('保存商家审核', savedAuditLog);

          // 如果提供了分类 ID，则创建关联
          if (dto.categories && dto.categories.length > 0) {
            const categoryIds = dto.categories.map((id) => Number(id));
            const categories = await transactionalEntityManager.find(
              BusinessCategoryEntity,
              {
                where: { id: In(categoryIds) },
              },
            );

            if (categories.length !== categoryIds.length) {
              throw new NotFoundException(`One or more categories not found`);
            }

            for (const category of categories) {
              const merchantCategory = transactionalEntityManager.create(
                BusinessCategoryRelationEntity,
                {
                  businessId: savedMerchant.id,
                  categoryId: category.id,
                },
              );
              Logger.log(
                '看一下关联表',
                merchantCategory,
                savedMerchant.id,
                category.id,
              );
              await transactionalEntityManager.save(merchantCategory);
            }
          }

          return savedAuditLog;
        } catch (error) {
          console.error('商家入驻申请提交失败', error);
          if (error instanceof HttpException) {
            throw error;
          }
          throw new BadRequestException(
            `入驻申请提交失败：${error?.message || '请稍后重试'}`,
          );
        }
      },
    );
  }

  private async sendAuditNotification(
    email: string | null | undefined,
    status: 'success' | 'error',
    account: string,
    reason?: string,
    initialPassword?: string,
  ): Promise<void> {
    if (!email) {
      throw new Error('商家邮箱未定义，无法发送通知');
    }
    const subject = status === 'success' ? '审核通过通知' : '审核失败通知';
    const text =
      status === 'success'
        ? `尊敬的商家，您的入驻申请已通过审核。账号为：${account}，初始密码为：${initialPassword}。请尽快登录系统并及时修改密码。`
        : `尊敬的商家，您的入驻申请未通过审核。原因：${reason}。如有疑问，请联系平台客服。`;
    await this.emailService.sendMail(email, subject, text);
  }

  /**
   * 审核通过商家入驻：创建收款账户、登录账号与角色，激活商家并把门店置为审核通过。
   * 供 /business/apply 与 /auditLog/batchPass(targetType=1) 复用，需在事务内调用。
   */
  async approveBusinessForAudit(
    transactionalEntityManager: EntityManager,
    audit: AuditLogEntity,
    operatorName: string,
  ): Promise<void> {
    const merchant = await transactionalEntityManager.findOneOrFail(
      BusinessEntity,
      { where: { id: audit.targetId } },
    );
    // 幂等保护：同一商家只能生成一次入驻账号
    const existUser = await transactionalEntityManager.findOne(UserEntity, {
      where: { business_id: merchant.id, userType: UserTypeEnum.BUSINESSUSER },
    });
    if (existUser) {
      throw new BadRequestException('该商家已存在登录账号，请勿重复审核通过');
    }
    // 生成一次性随机初始密码，不再使用全平台统一固定口令
    const password = `${randomBytes(4).toString('hex')}Aa1!`;
    const roleId = this.config.get<string>('business.roleId');
    const deptId = this.config.get<string>('business.deptId');
    const positionId = this.config.get<string>('business.positionId');
    // 生成唯一商家账号，避免毫秒截取碰撞
    let transformAccount = '';
    for (let i = 0; i < 5; i++) {
      const candidate = `M${Date.now().toString().slice(-6)}${randomBytes(2).toString('hex').toUpperCase()}`;
      const exists = await transactionalEntityManager.findOne(UserEntity, {
        where: { username: candidate },
      });
      if (!exists) {
        transformAccount = candidate;
        break;
      }
    }
    if (!transformAccount) {
      throw new BadRequestException('生成商家登录账号失败，请重试');
    }
    const transformPass = hashSync(password, 11);

    // 新增商户收款账户信息表
    const merchantAccount = transactionalEntityManager.create(
      BusinessAccountEntity,
      {
        business_id: merchant.id,
        status: 0, // 待完善
      },
    );
    await transactionalEntityManager.save(merchantAccount);

    // 新增登录用户
    const user = transactionalEntityManager.create(UserEntity, {
      business_id: merchant.id,
      dept_id: deptId,
      position_id: positionId,
      username: transformAccount,
      password: transformPass,
      email: merchant.email,
      phone: merchant.contactPhone,
      cname: merchant.contactName,
      address: merchant.address,
      userType: UserTypeEnum.BUSINESSUSER, // 商家用户
    });
    await transactionalEntityManager.save(user);

    // 设置默认角色（饿了么商家端）
    const userRole = transactionalEntityManager.create(UserRoleEntity, {
      userId: user.id,
      roleId: roleId, // 商家
      create_by: operatorName,
      update_by: operatorName,
    });
    await transactionalEntityManager.save(userRole);

    // 更新商家状态为活跃
    merchant.status = BusinessStatusEnum.ACTIVE;
    await transactionalEntityManager.save(merchant);

    // 更新门店状态：仅把待审/驳回门店置为审核通过，保留平台强制下线等状态
    const stores = await transactionalEntityManager.find(StoreEntity, {
      where: { business_id: merchant.id },
    });
    for (const store of stores) {
      if (
        Number(store.status) === StoreStatusEnum.PENDING_AUDIT ||
        Number(store.status) === StoreStatusEnum.AUDIT_REJECTED
      ) {
        store.status = StoreStatusEnum.AUDIT_APPROVED;
        store.syncOnlineStatus();
        await transactionalEntityManager.save(store);
      }
    }

    // 邮件通知尽力而为，失败不阻断审核
    try {
      await this.sendAuditNotification(
        merchant.email,
        'success',
        transformAccount,
        undefined,
        password,
      );
    } catch (error) {
      Logger.warn(`商家入驻审核通过邮件发送失败：${error.message}`);
    }
  }

  /**
   * 平台审核入驻申请
   * @param dto 审核参数
   * @param username 操作人用户名
   * @param operatorId 操作人ID
   * @returns
   */
  async apply(
    dto: CreateMerchantAuditApplicationDto,
    username: string,
    operatorId?: number,
  ): Promise<AuditLogEntity> {
    return this.merchantRepository.manager.transaction(
      async (transactionalEntityManager) => {
        try {
          // 查询审核记录（使用统一的审核日志表），严格校验状态与目标类型
          const auditId = Number(dto?.id);
          if (!Number.isInteger(auditId) || auditId <= 0) {
            throw new BadRequestException('审核记录ID无效');
          }
          const audit = await transactionalEntityManager.findOne(
            AuditLogEntity,
            { where: { id: auditId } },
          );
          if (!audit) {
            throw new NotFoundException('审核记录不存在');
          }
          if (Number(audit.status) !== AuditStatusEnum.PENDING) {
            throw new BadRequestException('只能审核【待审核】的记录');
          }
          if (Number(audit.targetType) !== AuditTargetType.BUSINESS) {
            throw new BadRequestException('该审核记录不是商家入驻申请');
          }

          const approved = parseInt(dto.status, 10) === 1;

          if (approved) {
            // 审核通过：创建账号并激活商家
            await this.approveBusinessForAudit(
              transactionalEntityManager,
              audit,
              username,
            );
          } else {
            // 查询商家信息
            const merchant = await transactionalEntityManager.findOneOrFail(
              BusinessEntity,
              { where: { id: audit.targetId } },
            );
            // 发送邮件通知通知审核失败
            try {
              await this.sendAuditNotification(
                merchant.email,
                'error',
                '',
                dto.reason,
              );
            } catch (error) {
              Logger.warn(`商家入驻审核驳回邮件发送失败：${error.message}`);
            }
            // 审核拒绝时更新商家状态为 REJECTED，并同步待审首店
            merchant.status = BusinessStatusEnum.REJECTED;
            await transactionalEntityManager.save(merchant);
            const pendingStores = await transactionalEntityManager.find(StoreEntity, {
              where: { business_id: merchant.id, status: StoreStatusEnum.PENDING_AUDIT },
            });
            for (const store of pendingStores) {
              store.status = StoreStatusEnum.AUDIT_REJECTED;
              store.syncOnlineStatus();
              await transactionalEntityManager.save(store);
            }
          }

          // 更新审核记录（使用统一的审核日志表）
          const auditLog = transactionalEntityManager.create(AuditLogEntity, {
            id: audit.id, // 使用已存在的审核记录 ID
            status: approved
              ? AuditStatusEnum.APPROVED
              : AuditStatusEnum.REJECTED,
            reason: dto.reason,
            operatorId: operatorId || null, // 记录操作人ID
            auditAt: new Date(),
          });
          return await transactionalEntityManager.save(auditLog);
        } catch (error) {
          Logger.error(`商家入驻审核失败：${error && error.message}`);
          throw error;
        }
      },
    );
  }
}
