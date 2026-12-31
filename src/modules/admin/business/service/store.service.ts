import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, EntityManager, In, Not, Repository } from 'typeorm';
import { PageListVo } from '../../../common/page/pageList';
import { OfflineType, PauseReason, StoreEntity } from '../../../../entities/store/store.entity';
import { EmployeeEntity } from '../../../../entities/store/employee.entity';
import { BusinessEntity } from '../../../../entities/business/business.entity';
import { UserInfoDto } from '../../system/dto/user/userInfo.dto';
import { UpdateStoreDTO } from '../dto/UpdateStoreDto';
import {
  BusinessStatusEnum,
  StoreOnlineEnum,
  StoreOperationTypeEnum,
  StoreStatusEnum,
} from '../../../../enum/business_enum';
import { AuditLogEntity } from '../../../../entities/business/audit_log.entity';
import { AuditStatusEnum, AuditTargetType } from '../../../../enum/audit_enum';
import { UserEntity } from '../../../../entities/admin/t_user.entity';
import {
  formatStoreSetupIssues,
  getStoreSetupIssues,
} from '../../../../utils/store-setup';
import {
  formatValidityReasons,
  resolveStoreValidity,
  StoreValidity,
} from '../../../../utils/store-validity';

@Injectable()
export class StoreService {
  constructor(
    @InjectRepository(StoreEntity)
    private storeRepository: Repository<StoreEntity>,
    @InjectRepository(BusinessEntity)
    private businessRepository: Repository<BusinessEntity>,
    @InjectRepository(EmployeeEntity)
    private employeeRepository: Repository<EmployeeEntity>,

    @InjectRepository(AuditLogEntity)
    private auditRepo: Repository<AuditLogEntity>,
  ) {}

  /**
   * 查询分页列表
   * @param parameter 查询条件
   * @returns list
   */
  async pageQuery(parameter: any, userInfo: UserInfoDto): Promise<PageListVo> {
    try {
      const pageIndex = Math.max(1, Number(parameter.page) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(parameter.size) || 10));
      Logger.log('userInfo.id' + userInfo.id);
      const isPlatform = this.isPlatformUser(userInfo);
      // 查询员工记录（员工账号只能看自己所属门店）
      const employee = isPlatform
        ? null
        : await this.employeeRepository.findOne({
            where: { user_id: userInfo.id },
          });
      const storeId = employee ? employee.store_id : null;
      const merchantBusinessId = Number(userInfo.business_id);
      let qb = this.storeRepository
        .createQueryBuilder('store')
        .innerJoinAndMapOne(
          'store.business',
          BusinessEntity,
          'business',
          'store.business_id=business.id',
        )
        .where(
          new Brackets((qb) => {
            if (!isPlatform) {
              qb.andWhere('store.business_id = :currentBusinessId', {
                currentBusinessId: merchantBusinessId || 0,
              });
            } else if (parameter.businessId) {
              qb.andWhere('store.business_id = :filterBusinessId', {
                filterBusinessId: Number(parameter.businessId),
              });
            }
            if (storeId) {
              qb.andWhere('store.id = :storeId', { storeId });
            }
            if (parameter.storeName) {
              qb.andWhere('store.store_name LIKE :storeName', {
                storeName: `%${parameter.storeName}%`,
              });
            }
            if (parameter.contactInfo) {
              qb.andWhere('store.contact_info LIKE :contactInfo', {
                contactInfo: `%${parameter.contactInfo}%`,
              });
            }
            if (
              parameter.status !== undefined &&
              parameter.status !== null &&
              parameter.status !== ''
            ) {
              qb.andWhere('store.status = :status', {
                status: Number(parameter.status),
              });
            }
          }),
        )
        .orderBy('store.isDefault', 'DESC')
        .addOrderBy('store.createdAt', 'DESC')
        .skip((pageIndex - 1) * pageSize)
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
      if (error instanceof HttpException) throw error;
      Logger.error(`查询分页列表失败，原因：${error?.message || error}`);
      throw new HttpException(
        '查询分页列表失败',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private isPlatformUser(userInfo?: UserInfoDto): boolean {
    return Number(userInfo?.userType) === 1;
  }

  /**
   * 查询门店并校验归属：非平台用户只能操作本公司门店
   */
  private async findOwnedStore(
    storeId: any,
    userInfo?: UserInfoDto,
    manager?: EntityManager,
  ): Promise<StoreEntity> {
    const repo = (manager || this.storeRepository.manager).getRepository(
      StoreEntity,
    );
    const store = await repo.findOne({
      where: { id: Number(storeId) },
    });
    if (!store) {
      throw new NotFoundException('门店不存在');
    }
    if (
      userInfo &&
      !this.isPlatformUser(userInfo) &&
      Number(store.business_id) !== Number(userInfo.business_id)
    ) {
      throw new ForbiddenException('无权操作该门店');
    }
    return store;
  }

  private splitPhotoList(value: any): string[] {
    return String(value || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }

  private normalizeImageList(value: any, label: string, maxCount?: number): string {
    const list: any[] = Array.isArray(value)
      ? value
      : String(value ?? '').split(',');
    const unique = Array.from(
      new Set(
        list.map((item) => String(item || '').trim()).filter(Boolean),
      ),
    );
    if (maxCount && unique.length > maxCount) {
      throw new BadRequestException(`${label}最多上传${maxCount}张`);
    }
    const text = unique.join(',');
    if (text.length > 1000) {
      throw new BadRequestException(`${label}图片数量或地址过长，请减少上传数量`);
    }
    return text;
  }

  private buildBranchFields(source: any, fallback?: StoreEntity): Record<string, any> {
    const storeName = String(
      source.storeName !== undefined ? source.storeName : fallback?.storeName || '',
    ).trim();
    if (!storeName) {
      throw new BadRequestException('请输入门店名称');
    }
    if (storeName.length > 50) {
      throw new BadRequestException('门店名称不能超过50个字符');
    }

    const rawContact =
      source.contactInfo !== undefined
        ? source.contactInfo
        : source.contactPhone !== undefined
        ? source.contactPhone
        : fallback?.contactInfo || '';
    const contactInfo = String(rawContact || '').trim();
    if (!contactInfo) {
      throw new BadRequestException('请输入门店联系电话');
    }
    if (contactInfo.length > 50) {
      throw new BadRequestException('门店电话不能超过50个字符');
    }

    // 前端表单字段名为 address，优先取表单值，避免编辑残留的 detail_address 覆盖新填地址
    const rawAddress = [
      source.address,
      source.detail_address,
      source.detailAddress,
      fallback?.detail_address,
    ].find((val) => val !== undefined && val !== null && String(val).trim() !== '');
    const detail_address = String(rawAddress || '').trim();
    if (!detail_address) {
      throw new BadRequestException('请输入门店详细地址');
    }
    if (detail_address.length > 255) {
      throw new BadRequestException('门店详细地址不能超过255个字符');
    }

    const rawDistrict =
      source.district_code !== undefined
        ? source.district_code
        : source.districtCode !== undefined
        ? source.districtCode
        : fallback?.district_code || '';

    const pickNumber = (val: any) => {
      if (val === undefined || val === null || val === '') return undefined;
      const num = Number(val);
      return Number.isFinite(num) ? num : undefined;
    };

    const fields: Record<string, any> = {
      storeName,
      contactInfo,
      detail_address,
      district_code: String(rawDistrict || '').slice(0, 6),
    };
    const latitude = pickNumber(source.latitude !== undefined ? source.latitude : fallback?.latitude);
    const longitude = pickNumber(source.longitude !== undefined ? source.longitude : fallback?.longitude);
    if (latitude !== undefined) fields.latitude = latitude;
    if (longitude !== undefined) fields.longitude = longitude;

    fields.avatarImg = this.normalizeImageList(
      source.avatarImg !== undefined
        ? source.avatarImg
        : source.avatarUrl !== undefined
        ? source.avatarUrl
        : fallback?.avatarImg || '',
      '门店头像',
    );
    fields.doorPhoto = this.normalizeImageList(
      source.doorPhoto !== undefined ? source.doorPhoto : fallback?.doorPhoto || '',
      '门面照片',
      4,
    );
    fields.envPhoto = this.normalizeImageList(
      source.envPhoto !== undefined ? source.envPhoto : fallback?.envPhoto || '',
      '大堂照片',
      4,
    );
    fields.kitchenPhoto = this.normalizeImageList(
      source.kitchenPhoto !== undefined ? source.kitchenPhoto : fallback?.kitchenPhoto || '',
      '后厨照片',
      4,
    );
    fields.otherPhoto = this.normalizeImageList(
      source.otherPhoto !== undefined ? source.otherPhoto : fallback?.otherPhoto || '',
      '其他照片',
      4,
    );
    const remark = String(
      source.remark !== undefined ? source.remark : fallback?.remark || '',
    ).trim();
    const notice = String(
      source.notice !== undefined ? source.notice : fallback?.notice || '',
    ).trim();
    if (remark.length > 200) throw new BadRequestException('门店简介不能超过200字');
    if (notice.length > 200) throw new BadRequestException('门店公告不能超过200字');
    fields.remark = remark;
    fields.notice = notice;
    return fields;
  }

  private buildBranchAfterData(store: StoreEntity, business: BusinessEntity) {
    return {
      businessId: business.id,
      businessTitle: business.title,
      store: {
        storeName: store.storeName,
        detail_address: store.detail_address,
        detailAddress: store.detail_address,
        address: store.detail_address,
        district_code: store.district_code,
        districtCode: store.district_code,
        contactInfo: store.contactInfo,
        contactPhone: store.contactInfo,
        latitude: store.latitude,
        longitude: store.longitude,
        avatarImg: store.avatarImg,
        avatarUrl: store.avatarImg,
        doorPhoto: store.doorPhoto,
        envPhoto: store.envPhoto,
        kitchenPhoto: store.kitchenPhoto,
        otherPhoto: store.otherPhoto,
        remark: store.remark,
        notice: store.notice,
      },
    };
  }

  /**
   * 新增门店：
   * - 商家账号：挂在当前公司下，仅审门店信息（STORE_CREATE），门店状态置为审核中
   * - 平台账号：指定 businessId 直接创建线下门店（不送审）
   */
  async createStore(
    storeData: any,
    userInfo: UserInfoDto,
  ): Promise<any> {
    const isPlatform = this.isPlatformUser(userInfo);
    const businessId = isPlatform
      ? Number(storeData.businessId || storeData.business_id)
      : Number(userInfo.business_id);
    if (!businessId) {
      throw new BadRequestException('请选择所属商家');
    }

    const business = await this.businessRepository.findOne({
      where: { id: businessId },
    });
    if (!business) {
      throw new NotFoundException('所属商家不存在');
    }
    if (!isPlatform && Number(business.status) !== Number(BusinessStatusEnum.ACTIVE)) {
      throw new BadRequestException('当前公司主体状态非正常，暂不能申请新增门店');
    }

    const fields = this.buildBranchFields(storeData);

    if (isPlatform) {
      const isDefault = Number(storeData.isDefault) === 1 ? 1 : 0;
      const store = this.storeRepository.create({
        ...fields,
        business_id: business.id,
        isDefault,
        status: StoreStatusEnum.OFFLINE,
      } as StoreEntity);
      store.syncOnlineStatus();
      return this.storeRepository.save(store);
    }

    // 防止同一公司同地址重复提交待审核门店
    const pendingDuplicates = await this.storeRepository.find({
      where: {
        business_id: business.id,
        status: StoreStatusEnum.PENDING_AUDIT,
      },
    });
    if (pendingDuplicates.some((item) => item.detail_address === fields.detail_address)) {
      throw new BadRequestException('相同地址的门店正在审核中，请勿重复提交');
    }

    return this.storeRepository.manager.transaction(async (manager) => {
      const storeCount = await manager.getRepository(StoreEntity).count({
        where: { business_id: business.id },
      });
      const store = manager.getRepository(StoreEntity).create({
        ...fields,
        business_id: business.id,
        isDefault: storeCount === 0 ? 1 : 0,
        status: StoreStatusEnum.PENDING_AUDIT,
        offlineType: OfflineType.ACTIVE,
      } as StoreEntity);
      store.syncOnlineStatus();
      const savedStore = await manager.getRepository(StoreEntity).save(store);

      const auditLog = manager.getRepository(AuditLogEntity).create({
        targetType: AuditTargetType.STORE_CREATE,
        targetId: savedStore.id,
        status: AuditStatusEnum.PENDING,
        beforeData: null,
        afterData: this.buildBranchAfterData(savedStore, business),
        applicantId: Number(userInfo.id),
      });
      const savedAudit = await manager.getRepository(AuditLogEntity).save(auditLog);
      return {
        code: 0,
        message: '新增门店申请已提交，请等待平台审核',
        storeId: savedStore.id,
        auditId: savedAudit.id,
        store: savedStore,
      };
    });
  }

  /**
   * 驳回后的新增门店修改并重新提交审核
   */
  async reapplyBranch(dto: any, userInfo: UserInfoDto): Promise<any> {
    if (this.isPlatformUser(userInfo)) {
      throw new BadRequestException('请使用商家账号重新提交门店申请');
    }
    const storeId = Number(dto.storeId || dto.id);
    const businessId = Number(userInfo.business_id);
    const business = await this.businessRepository.findOne({
      where: { id: businessId },
    });
    if (!business || Number(business.status) !== Number(BusinessStatusEnum.ACTIVE)) {
      throw new BadRequestException('当前公司主体状态非正常，暂不能提交门店申请');
    }

    return this.storeRepository.manager.transaction(async (manager) => {
      const store = await this.findOwnedStore(storeId, userInfo, manager);
      if (Number(store.status) !== Number(StoreStatusEnum.AUDIT_REJECTED)) {
        throw new BadRequestException('仅审核驳回状态的门店可修改后重新提交审核');
      }
      const branchAuditCount = await manager.getRepository(AuditLogEntity).count({
        where: { targetType: AuditTargetType.STORE_CREATE, targetId: store.id },
      });
      if (!branchAuditCount) {
        throw new BadRequestException('该门店不是新增门店申请，请通过门店信息修改功能提交');
      }
      const pendingAuditCount = await manager.getRepository(AuditLogEntity).count({
        where: {
          targetId: store.id,
          status: AuditStatusEnum.PENDING,
          targetType: In([AuditTargetType.STORE_CREATE, AuditTargetType.STORE_MODIFY]),
        },
      });
      if (pendingAuditCount > 0) {
        throw new BadRequestException('该门店已有待审核申请，请等待审核结果');
      }

      const fields = this.buildBranchFields(dto, store);
      Object.assign(store, fields, {
        status: StoreStatusEnum.PENDING_AUDIT,
        offlineType: OfflineType.ACTIVE,
        updatedAt: new Date(),
      });
      store.syncOnlineStatus();
      await manager.getRepository(StoreEntity).save(store);

      const auditLog = manager.getRepository(AuditLogEntity).create({
        targetType: AuditTargetType.STORE_CREATE,
        targetId: store.id,
        status: AuditStatusEnum.PENDING,
        beforeData: null,
        afterData: this.buildBranchAfterData(store, business),
        applicantId: Number(userInfo.id),
      });
      const savedAudit = await manager.getRepository(AuditLogEntity).save(auditLog);
      return {
        code: 0,
        message: '已修改并重新提交门店审核',
        storeId: store.id,
        auditId: savedAudit.id,
      };
    });
  }

  /**
   * 删除门店：仅允许删除本公司的非默认门店，且审核中/营业中不可删除
   */
  async deleteStores(ids: any, userInfo: UserInfoDto): Promise<boolean> {
    const rawIds = Array.isArray(ids) ? ids : ids && ids.ids ? ids.ids : [ids];
    const idList = [...new Set(rawIds.map((id) => Number(id)).filter((id) => id > 0))];
    if (!idList.length) {
      throw new BadRequestException('请选择要删除的门店');
    }
    const stores = await this.storeRepository.find({
      where: { id: In(idList) },
    });
    for (const store of stores) {
      if (
        !this.isPlatformUser(userInfo) &&
        Number(store.business_id) !== Number(userInfo.business_id)
      ) {
        throw new ForbiddenException('无权删除该门店');
      }
      if (Number(store.isDefault) === 1) {
        throw new BadRequestException(`「${store.storeName}」为默认门店，不可删除`);
      }
      if (
        [
          StoreStatusEnum.PENDING_AUDIT,
          StoreStatusEnum.ONLINE,
          StoreStatusEnum.FORBIDDEN,
        ].map(Number).includes(Number(store.status))
      ) {
        throw new BadRequestException(
          `「${store.storeName}」当前状态（${this.getStatusText(store.status)}）不可删除，请先下线或等待审核完成`,
        );
      }
    }
    if (stores.length) {
      await this.storeRepository.delete(stores.map((item) => item.id));
    }
    return true;
  }

  // 编辑门店（已审核门店仅允许直接改联系电话；名称/地址/坐标需下线后走审核；驳回的新增门店走 reapplyBranch）
  async updateStore(storeData: any, userInfo?: UserInfoDto): Promise<any> {
    const store = await this.findOwnedStore(storeData.id || storeData.storeId, userInfo);

    if (
      [StoreStatusEnum.ONLINE, StoreStatusEnum.AUDIT_APPROVED, StoreStatusEnum.PAUSE].includes(
        Number(store.status),
      )
    ) {
      const sensitiveFields = [
        'storeName', 'address', 'detail_address', 'detailAddress',
        'district_code', 'districtCode', 'latitude', 'longitude',
      ];
      if (sensitiveFields.some((key) => storeData[key] !== undefined)) {
        throw new BadRequestException(
          '当前门店已通过审核，名称/地址/坐标等资料需先下线再提交修改审核',
        );
      }
    }

    const patch: Partial<StoreEntity> = { updatedAt: new Date() };
    if (storeData.storeName !== undefined) {
      const storeName = String(storeData.storeName || '').trim();
      if (!storeName) throw new BadRequestException('门店名称不能为空');
      if (storeName.length > 50) throw new BadRequestException('门店名称不能超过50个字符');
      patch.storeName = storeName;
    }
    if (storeData.contactInfo !== undefined) {
      const contactInfo = String(storeData.contactInfo || '').trim();
      if (contactInfo.length > 50) {
        throw new BadRequestException('门店电话不能超过50个字符');
      }
      patch.contactInfo = contactInfo;
    }
    // 前端表单字段名为 address，优先取表单值，同时兼容 detail_address/detailAddress
    const rawAddress = [
      storeData.address,
      storeData.detail_address,
      storeData.detailAddress,
    ].find((val) => val !== undefined && val !== null && String(val).trim() !== '');
    if (rawAddress !== undefined) {
      const address = String(rawAddress || '').trim();
      if (!address || address.length > 255) {
        throw new BadRequestException('门店详细地址不能为空且不能超过255个字符');
      }
      patch.detail_address = address;
    }
    const rawDistrict = storeData.district_code ?? storeData.districtCode;
    if (rawDistrict !== undefined) {
      patch.district_code = String(rawDistrict || '').trim().slice(0, 6);
    }
    const parseCoordinate = (val: any, label: string): string | undefined => {
      if (val === undefined || val === null) return undefined;
      const text = String(val).trim();
      if (!text) return '';
      if (!Number.isFinite(Number(text))) {
        throw new BadRequestException(`${label}格式不正确`);
      }
      return text;
    };
    const latitude = parseCoordinate(storeData.latitude, '门店纬度');
    if (latitude !== undefined) patch.latitude = latitude;
    const longitude = parseCoordinate(storeData.longitude, '门店经度');
    if (longitude !== undefined) patch.longitude = longitude;

    // 营业状态必须走状态机操作（上线 / 暂停营业 / 恢复营业），禁止通过编辑接口直接改状态
    if (
      storeData.status !== undefined &&
      Number(storeData.status) !== Number(store.status)
    ) {
      throw new BadRequestException(
        '门店营业状态需通过「立即上线 / 恢复营业 / 暂停营业 / 下线」操作变更，不能直接编辑修改',
      );
    }
    await this.storeRepository.update(store.id, patch);
    const updatedStore = await this.storeRepository.findOne({
      where: { id: store.id },
    });
    // 待审核的新增分店申请需同步审核快照，避免审核通过时用旧申请数据覆盖商家刚编辑的内容
    if (updatedStore) {
      const pendingBranchAudit = await this.auditRepo.findOne({
        where: {
          targetType: AuditTargetType.STORE_CREATE,
          targetId: store.id,
          status: AuditStatusEnum.PENDING,
        },
      });
      if (pendingBranchAudit) {
        const business = await this.businessRepository.findOne({
          where: { id: updatedStore.business_id },
        });
        pendingBranchAudit.afterData = this.buildBranchAfterData(
          updatedStore,
          business || ({ id: updatedStore.business_id } as BusinessEntity),
        );
        await this.auditRepo.save(pendingBranchAudit);
      }
    }
    return updatedStore;
  }

  /**
   * 根据商家获取全部门店信息
   * @param businessId 商家ID
   */
  async getStoreList(businessId: number): Promise<any> {
    return await this.storeRepository.find({
      where: { business_id: businessId },
    });
  }

  /**
   * 修改门店信息并提交审核（核心方法）
   * @param storeId 门店ID
   * @param dto 修改内容
   * @param userId 当前登录商家用户ID
   */
  async updateStoreAndSubmitAudit(
    dto: UpdateStoreDTO,
    userId: number,
    userInfo?: UserInfoDto,
  ): Promise<{ auditId: number; message: string }> {
    const storeId = dto.storeId;
    // 1. 权限校验：用户是否属于该门店的商家
    const store = await this.findOwnedStore(storeId, userInfo);

    // 被驳回的新增门店必须走重新提审，不能借「修改审核」绕过新增审核
    if (Number(store.status) === StoreStatusEnum.AUDIT_REJECTED) {
      const rejectedCreate = await this.auditRepo.findOne({
        where: {
          targetType: AuditTargetType.STORE_CREATE,
          targetId: storeId,
          status: AuditStatusEnum.REJECTED,
        },
        order: { id: 'DESC' },
      });
      if (rejectedCreate) {
        throw new BadRequestException('驳回的新增门店请通过「重新提交入驻申请」入口提审');
      }
    }
    // 防止同一门店重复提交待审修改单
    const pendingModify = await this.auditRepo.findOne({
      where: {
        targetType: AuditTargetType.STORE_MODIFY,
        targetId: storeId,
        status: AuditStatusEnum.PENDING,
      },
    });
    if (pendingModify) {
      throw new BadRequestException('该门店已有待审核的修改申请，请勿重复提交');
    }

    const allowModifyStatusList = [
      StoreStatusEnum.OFFLINE, // 已下线
      StoreStatusEnum.PENDING_AUDIT, // 审核中
      StoreStatusEnum.AUDIT_REJECTED, // 审核驳回
    ];

    // 3. 状态校验
    if (!allowModifyStatusList.includes(store.status)) {
      // 针对不同禁止状态，返回精准提示（提升商家体验）
      switch (store.status) {
        case StoreStatusEnum.ONLINE:
          throw new BadRequestException(
            '当前门店为营业中状态，无法直接修改，请先手动下线后再提交修改申请',
          );
        case StoreStatusEnum.AUDIT_APPROVED:
          throw new BadRequestException(
            '当前门店审核已通过（待上线），无需修改，可直接点击上线',
          );
        case StoreStatusEnum.PAUSE:
          throw new BadRequestException(
            '当前门店为暂停营业状态，需先恢复营业后下线，再提交修改申请',
          );
        case StoreStatusEnum.FORBIDDEN:
          throw new BadRequestException('当前门店已被永久封禁，无法修改信息');
        default:
          throw new BadRequestException('当前门店状态不允许修改');
      }
    }

    // 5. 生成修改前后快照（JSON格式，对齐前端参数）
    const beforeData = {
      store: {
        storeName: store.storeName,
        avatarImg: store.avatarImg,
        // businessCategory: store.businessCategory,
        // businessType: store.businessType,
        doorPhoto: store.doorPhoto,
        envPhoto: store.envPhoto,
        kitchenPhoto: store.kitchenPhoto,
        otherPhoto: store.otherPhoto,
        district_code: store.district_code,
        detail_address: store.detail_address,
        latitude: store.latitude,
        longitude: store.longitude,
      },
    };

    const afterData = {
      store: {
        storeName: dto.storeName,
        // businessCategory: dto.businessCategory,
        // businessType: dto.businessType,
        doorPhoto: dto.doorPhoto,
        envPhoto: dto.envPhoto,
        kitchenPhoto: dto.kitchenPhoto,
        otherPhoto: dto.otherPhoto,
        district_code: dto.districtCode,
        detail_address: dto.detailAddress,
        latitude: dto.latitude,
        longitude: dto.longitude,
      },
      licenseInfo: dto.licenseInfo,
      permitInfo: dto.permitInfo,
    };

    // 6. 创建审核记录
    const auditLog = this.auditRepo.create({
      targetType: AuditTargetType.STORE_MODIFY,
      targetId: storeId,
      status: AuditStatusEnum.PENDING,
      beforeData,
      afterData,
      applicantId: userId,
    });
    const savedAudit = await this.auditRepo.save(auditLog);
    store.status = StoreStatusEnum.PENDING_AUDIT;
    store.offlineType = 0;
    store.syncOnlineStatus(); // 联动online=0
    await this.storeRepository.save(store);
    return {
      auditId: savedAudit.id,
      message: '门店信息修改已提交审核，请等待平台审核',
    };
  }

  /**
   * 门店头像修改
   * @param dto 
   * @param userId 
   * @returns 
   */
  async modifyShopAvatar( dto: any,
    userId: number,
    userInfo?: UserInfoDto,):Promise<{ auditId: number; message: string }> {
    const storeId = Number(dto.storeId);
    // 1. 权限校验：用户是否属于该门店的商家
    const store = await this.findOwnedStore(storeId, userInfo);
    // 5. 生成修改前后快照（JSON格式，对齐前端参数）
    const beforeData = {
      store: {
        avatarImg: store.avatarImg,
      },
    };
    const afterData = {
      store: {
        avatarUrl: dto.avatarUrl,
      },
    };

    // 6. 创建审核记录
    const auditLog = this.auditRepo.create({
      targetType: AuditTargetType.STORE_AVATAR,
      targetId: storeId,
      status: AuditStatusEnum.PENDING,
      beforeData,
      afterData,
      applicantId: userId,
    });
    const savedAudit = await this.auditRepo.save(auditLog);
    return {
      auditId: savedAudit.id,
      message: '门店头像修改已提交审核，请等待平台审核',
    };
  }

  /**
   * 获取门店信息
   * @param storeId 门店ID
   */
  async getStoreInfo(storeId: number, userInfo?: UserInfoDto): Promise<any> {
    try {
      const store = await this.findOwnedStore(storeId, userInfo);
      const auditLog = await this.auditRepo.findOne({
      where: { targetType: AuditTargetType.STORE_MODIFY, targetId: Number(storeId) },
      order: { createdAt: 'DESC' },
    });
      // 分类相册：门面 / 大堂 / 后厨 / 其他
      const album = {
        door: this.splitPhotoList(store.doorPhoto),
        hall: this.splitPhotoList(store.envPhoto),
        kitchen: this.splitPhotoList(store.kitchenPhoto),
        other: this.splitPhotoList(store.otherPhoto),
      };
      const photos = album.hall;
      return {
        ...(auditLog || {}),
        store,
        photos,
        album,
        notice: store.notice || '',
        intro: store.remark || '',
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      Logger.error(`获取门店信息失败，原因：${JSON.stringify(error)}`);
      throw new HttpException(
        '获取门店信息失败',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 更新门店公告
   */
  async updateNotice(dto: any, userInfo?: UserInfoDto): Promise<any> {
    const notice = String(dto.notice ?? '').trim();
    if (notice.length > 200) {
      throw new BadRequestException('门店公告不能超过200字');
    }
    const store = await this.findOwnedStore(dto.storeId, userInfo);
    store.notice = notice;
    store.updatedAt = new Date();
    await this.storeRepository.save(store);
    return { message: '公告已更新', notice };
  }

  /**
   * 更新门店简介
   */
  async updateIntro(dto: any, userInfo?: UserInfoDto): Promise<any> {
    const intro = String(dto.intro ?? dto.remark ?? '').trim();
    if (intro.length > 200) {
      throw new BadRequestException('门店简介不能超过200字');
    }
    const store = await this.findOwnedStore(dto.storeId, userInfo);
    store.remark = intro;
    store.updatedAt = new Date();
    await this.storeRepository.save(store);
    return { message: '简介已更新', intro };
  }

  /**
   * 门店相册照片保存
   * - 传入 category（door/hall/kitchen/other）时，整体覆盖该分类照片（最多4张，空数组表示清空）
   * - 未传 category 时兼容旧逻辑：追加到大堂照片（envPhoto）
   */
  async uploadPhotos(dto: any, userInfo?: UserInfoDto): Promise<any> {
    const store = await this.findOwnedStore(dto.storeId, userInfo);
    const rawPhotos: any[] = Array.isArray(dto.photos)
      ? dto.photos
      : String(dto.photos || '').split(',');
    const photos = Array.from(
      new Set(rawPhotos.map((t) => String(t || '').trim()).filter(Boolean)),
    );
    const category = String(dto.category || '').trim();
    const categoryMap: Record<
      string,
      { field: 'doorPhoto' | 'envPhoto' | 'kitchenPhoto' | 'otherPhoto'; label: string }
    > = {
      door: { field: 'doorPhoto', label: '门面照片' },
      hall: { field: 'envPhoto', label: '大堂照片' },
      kitchen: { field: 'kitchenPhoto', label: '后厨照片' },
      other: { field: 'otherPhoto', label: '其他照片' },
    };
    const buildAlbum = () => ({
      door: this.splitPhotoList(store.doorPhoto),
      hall: this.splitPhotoList(store.envPhoto),
      kitchen: this.splitPhotoList(store.kitchenPhoto),
      other: this.splitPhotoList(store.otherPhoto),
    });

    if (category) {
      const conf = categoryMap[category];
      if (!conf) {
        throw new BadRequestException('不支持的相册分类');
      }
      if (photos.length > 4) {
        throw new BadRequestException(`${conf.label}最多上传4张`);
      }
      const text = this.normalizeImageList(photos, conf.label, 4);
      store[conf.field] = text;
      store.updatedAt = new Date();
      await this.storeRepository.save(store);
      return {
        message: text ? '照片保存成功' : '照片已清空',
        photos,
        album: buildAlbum(),
      };
    }

    if (!photos.length) {
      throw new BadRequestException('请选择要上传的照片');
    }
    const exists = this.splitPhotoList(store.envPhoto);
    for (const photo of photos) {
      if (!exists.includes(photo)) {
        exists.push(photo);
      }
    }
    if (exists.length > 4) {
      throw new BadRequestException(
        '大堂照片最多上传4张，请先删除多余照片后再上传',
      );
    }
    store.envPhoto = this.normalizeImageList(exists, '大堂照片', 4);
    store.updatedAt = new Date();
    await this.storeRepository.save(store);
    return {
      message: '照片上传成功',
      photos: exists,
      album: buildAlbum(),
    };
  }

  /**
   * 申请解除合作（提交平台审核，审核通过后门店下线）
   */
  async applyTerminate(dto: any, userId: number, userInfo?: UserInfoDto): Promise<any> {
    const store = await this.findOwnedStore(dto.storeId, userInfo);
    const auditLog = this.auditRepo.create({
      targetType: AuditTargetType.STORE_MODIFY,
      targetId: store.id,
      status: AuditStatusEnum.PENDING,
      beforeData: {
        store: { storeName: store.storeName, status: store.status },
      },
      afterData: {
        applyTerminate: true,
        reason: dto.reason,
        store: {
          storeName: store.storeName,
          detail_address: store.detail_address,
        },
      },
      applicantId: userId,
    });
    await this.auditRepo.save(auditLog);
    return { success: true, message: '申请已提交，请等待平台审核' };
  }

  /**
   * 门店调控记录（来源：门店信息/头像审核记录）
   */
  async getRegulateRecords(storeId: number, userInfo?: UserInfoDto): Promise<any> {
    await this.findOwnedStore(storeId, userInfo);
    const logs = await this.auditRepo.find({
      where: [
        { targetType: AuditTargetType.STORE_MODIFY, targetId: Number(storeId) },
        { targetType: AuditTargetType.STORE_AVATAR, targetId: Number(storeId) },
      ],
      order: { createdAt: 'DESC' },
    });

    const records = [];
    for (const log of logs) {
      const operator = log.operatorId
        ? await this.storeRepository.manager.findOne(UserEntity, {
            where: { id: log.operatorId },
          })
        : null;
      // 类型：4 合作解除 / 3 资质审核（门店信息修改）/ 5 其他
      let type = 5;
      if (log.afterData && log.afterData.applyTerminate) {
        type = 4;
      } else if (log.targetType === AuditTargetType.STORE_MODIFY) {
        type = 3;
      }
      const rawReason = log.reason || (log.afterData && log.afterData.reason);
      const reasonText =
        rawReason === null || rawReason === undefined || rawReason === '门店通过审核'
          ? ''
          : typeof rawReason === 'string'
          ? rawReason
          : JSON.stringify(rawReason);
      records.push({
        id: log.id,
        type,
        createTime: log.createdAt,
        content: reasonText
          ? type === 4
            ? `申请解除合作：${reasonText}`
            : reasonText
          : type === 4
          ? '申请解除合作'
          : '门店信息修改',
        operatorName:
          (operator && (operator.cname || operator.username)) || '-',
      });
    }
    return records;
  }

  /**
   * 统一处理门店营业状态操作
   */
  async handleStoreOperation(operationType: StoreOperationTypeEnum, dto: any, userInfo?: UserInfoDto) {
    const { storeId, delay = 5 } = dto;

    // 1. 查询门店并校验归属（排除永久封禁的门店）
    const ownedStore = await this.findOwnedStore(storeId, userInfo);
    const store = await this.storeRepository.findOne({
      where: { id: ownedStore.id, status: Not(StoreStatusEnum.FORBIDDEN) },
    });
    if (!store) {
      throw new NotFoundException(`门店ID ${storeId} 不存在或已被永久封禁`);
    }

    // 2. 按操作类型处理（核心：适配你的状态）
    switch (operationType) {
      case StoreOperationTypeEnum.ONLINE_NOW:
        return await this.onlineShop(store); // 立即上线
      case StoreOperationTypeEnum.DELAY_PAUSE:
        return await this.closeShopDelay(store, delay); // 5分钟后关店（暂停）
      case StoreOperationTypeEnum.PAUSE_NOW:
        return await this.closeShopImmediate(store); // 立即关店（暂停）
      case StoreOperationTypeEnum.OFFLINE_MANUAL:
        return await this.offlineShop(store); // 手动下线
      default:
        throw new BadRequestException('不支持的操作类型');
    }
  }

  /**
   * case 1：立即上线/恢复营业
   * 状态流转：OFFLINE(0)/PAUSE(4)/AUDIT_APPROVED(2) → ONLINE(3)
   * 限制：审核中(1)/驳回(6)/封禁(5) 不能直接上线
   */
  private async onlineShop(store: StoreEntity) {
    // 统一有效性判定：状态流转 + 平台管控 + 配置完整度 + 商家主体状态
    const validity = await resolveStoreValidity(this.storeRepository, store.id);

    if (
      [
        StoreStatusEnum.PENDING_AUDIT,
        StoreStatusEnum.AUDIT_REJECTED,
        StoreStatusEnum.FORBIDDEN,
      ].includes(Number(store.status))
    ) {
      throw new BadRequestException(
        `当前门店状态为【${this.getStatusText(store.status)}】，无法上线`,
      );
    }

    // 平台强制下线的门店不允许商家自行上线，必须由平台恢复
    if (
      Number(store.status) === StoreStatusEnum.OFFLINE &&
      Number(store.offlineType) === OfflineType.PLATFORM
    ) {
      throw new BadRequestException(
        `门店已被平台强制下线${store.offlineReason ? `（${store.offlineReason}）` : ''}，请联系平台运营恢复`,
      );
    }

    if (!validity.canOnline) {
      const detail = validity.onlineBlockReasons.length
        ? formatValidityReasons(validity.onlineBlockReasons, true)
        : formatStoreSetupIssues(validity.setupIssues);
      throw new BadRequestException(
        `门店暂不满足上线条件，无法上线：${detail}`,
      );
    }

    // 更新状态为营业中，清除平台下线标记
    store.status = StoreStatusEnum.ONLINE;
    store.offlineType = OfflineType.ACTIVE;
    store.offlineReason = null;
    store.pauseReason = null;
    store.syncOnlineStatus(); // 联动online=1
    store.updatedAt = new Date();
    await this.storeRepository.save(store);

    return { code: 0, msg: '门店上线成功' };
  }

  /**
   * case 2：5分钟后关店（转为暂停营业）
   * 状态流转：ONLINE(3) → 记录定时时间，到期后转为PAUSE(4)
   * 限制：仅营业中(3)可设置定时暂停
   */
  private async closeShopDelay(store: StoreEntity, delay: number) {
    if (store.status !== StoreStatusEnum.ONLINE) {
      const statusText = this.getStatusText(store.status);
      throw new BadRequestException(
        `仅营业中的门店可设置定时关店，当前状态为【${statusText}】`,
      );
    }

    // 计算定时暂停时间
    const pauseTime = new Date();
    pauseTime.setMinutes(pauseTime.getMinutes() + delay);

    // 更新门店（仅记录定时时间，状态仍为营业中，到期后定时任务改为暂停）
    await this.storeRepository.update(store.id, {
      //   closeDelayTime: pauseTime,
      updatedAt: new Date(),
      pauseReason: PauseReason.MERCHANT,
    });

    // // 存入Redis供定时任务扫描
    // await this.redisService.set(
    //   `store:delay_pause:${store.id}`,
    //   JSON.stringify({ storeId: store.id, pauseTime: pauseTime.getTime() }),
    //   delay * 60, // 过期时间=延时分钟数（秒）
    // );

    return { code: 0, msg: `已设置${delay}分钟后关店` };
  }

  /**
   * case 3：立即关店（转为暂停营业）
   * 状态流转：ONLINE(3) → PAUSE(4)
   * 限制：仅营业中(3)可立即暂停
   */
  private async closeShopImmediate(store: StoreEntity) {
    if (store.status !== StoreStatusEnum.ONLINE) {
      const statusText = this.getStatusText(store.status);
      throw new BadRequestException(
        `仅营业中的门店可立即关店，当前状态为【${statusText}】`,
      );
    }

    // 更新状态为暂停营业，清空定时时间
    store.status = StoreStatusEnum.PAUSE;
    store.pauseReason = PauseReason.MERCHANT;
    store.syncOnlineStatus();
    store.updatedAt = new Date();
    await this.storeRepository.save(store);
    // await this.redisService.del(`store:delay_pause:${store.id}`);

    return { code: 0, msg: '门店已立即关店' };
  }

  /**
   * case 4：门店下线（转为已下线）
   * 状态流转：ONLINE(3)/PAUSE(4)/AUDIT_APPROVED(2) → OFFLINE(0)
   * 限制：审核中(1)/驳回(6)/封禁(5) 不能手动下线
   */
  private async offlineShop(store: StoreEntity) {
    const allowStatus = [
      StoreStatusEnum.ONLINE,
      StoreStatusEnum.PAUSE,
      StoreStatusEnum.AUDIT_APPROVED,
    ];
    if (!allowStatus.includes(store.status)) {
      const statusText = this.getStatusText(store.status);
      throw new BadRequestException(
        `当前门店状态为【${statusText}】，无法手动下线`,
      );
    }

    // 更新状态为已下线
    store.status = StoreStatusEnum.OFFLINE;
    store.offlineType = OfflineType.ACTIVE;
    store.offlineReason = null;
    store.pauseReason = PauseReason.MERCHANT;
    store.syncOnlineStatus(); // 联动online=0
    store.updatedAt = new Date();
    await this.storeRepository.save(store);
    // await this.redisService.del(`store:delay_pause:${store.id}`);

    return { code: 0, msg: '门店已下线' };
  }

  /**
   * 查询门店有效性（商家端弹窗 / 平台端查看共用）
   */
  async getStoreValidity(dto: any, userInfo?: UserInfoDto): Promise<StoreValidity> {
    const store = await this.findOwnedStore(dto?.storeId ?? dto?.id, userInfo);
    return await resolveStoreValidity(this.storeRepository, store.id);
  }

  /**
   * 平台强制下线门店（商家端将看到「门店已被平台强制下线」并无法自行上线）
   */
  async platformOffline(dto: any, userInfo?: UserInfoDto): Promise<any> {
    if (!this.isPlatformUser(userInfo)) {
      throw new ForbiddenException('仅平台管理员可强制下线门店');
    }
    const reason = String(dto?.reason || '').trim().slice(0, 200);
    if (!reason) {
      throw new BadRequestException('请填写下线原因，商家端会展示该原因');
    }
    const store = await this.findOwnedStore(dto?.storeId ?? dto?.id, userInfo);
    if (
      [StoreStatusEnum.FORBIDDEN, StoreStatusEnum.PENDING_AUDIT, StoreStatusEnum.AUDIT_REJECTED].includes(
        Number(store.status),
      )
    ) {
      throw new BadRequestException('该门店处于审核中/驳回状态，不支持平台强制下线');
    }
    store.status = StoreStatusEnum.OFFLINE;
    store.offlineType = OfflineType.PLATFORM;
    store.offlineReason = reason;
    store.pauseReason = PauseReason.PLATFORM;
    store.syncOnlineStatus();
    store.updatedAt = new Date();
    await this.storeRepository.save(store);
    return { code: 0, msg: '门店已强制下线' };
  }

  /**
   * 平台恢复被强制下线的门店
   * 恢复后回到「待上线」状态，由商家完成配置校验后自行上线（避免配置仍有问题时被直接放出）
   */
  async platformRestore(dto: any, userInfo?: UserInfoDto): Promise<any> {
    if (!this.isPlatformUser(userInfo)) {
      throw new ForbiddenException('仅平台管理员可恢复门店');
    }
    const store = await this.findOwnedStore(dto?.storeId ?? dto?.id, userInfo);
    if (
      Number(store.status) !== StoreStatusEnum.OFFLINE ||
      Number(store.offlineType) !== OfflineType.PLATFORM
    ) {
      throw new BadRequestException('仅「被平台强制下线」的门店支持恢复操作');
    }
    const pendingAudit = await this.auditRepo.findOne({
      where: { targetId: store.id, status: AuditStatusEnum.PENDING },
    });
    if (pendingAudit) {
      throw new BadRequestException('该门店存在待审核申请，请先完成审核再恢复');
    }
    const createAudits = await this.auditRepo.find({
      where: { targetType: AuditTargetType.STORE_CREATE, targetId: store.id },
    });
    if (
      createAudits.length > 0 &&
      !createAudits.some((a) => Number(a.status) === AuditStatusEnum.APPROVED)
    ) {
      throw new BadRequestException('该新增门店尚未审核通过，不能通过平台恢复直接放行');
    }
    store.status = StoreStatusEnum.AUDIT_APPROVED;
    store.offlineType = OfflineType.ACTIVE;
    store.offlineReason = null;
    store.pauseReason = null;
    store.syncOnlineStatus();
    store.updatedAt = new Date();
    await this.storeRepository.save(store);
    return { code: 0, msg: '门店已恢复为「待上线」，商家完成校验后可重新上线' };
  }

  //   /**
  //    * 定时任务：每分钟扫描定时暂停的门店，执行关店
  //    */
  //   @Cron('*/1 * * * *')
  //   async handleDelayPauseShop() {
  //     const now = new Date().getTime();
  //     const keys = await this.redisService.keys('store:delay_pause:*');

  //     for (const key of keys) {
  //       const data = await this.redisService.get(key);
  //       if (!data) continue;

  //       const { storeId, pauseTime } = JSON.parse(data);
  //       if (now >= pauseTime) {
  //         const store = await this.storeRepo.findOne({ where: { id: storeId } });
  //         // 仅营业中门店执行定时暂停
  //         if (store && store.status === StoreStatusEnum.ONLINE) {
  //           await this.closeShopImmediate(store);
  //         }
  //         await this.redisService.del(key);
  //       }
  //     }
  //   }

  /**
   * 辅助方法：状态值转中文描述
   */
  private getStatusText(status: StoreStatusEnum): string {
    const statusMap = {
      [StoreStatusEnum.OFFLINE]: '已下线',
      [StoreStatusEnum.PENDING_AUDIT]: '审核中',
      [StoreStatusEnum.AUDIT_APPROVED]: '审核通过',
      [StoreStatusEnum.ONLINE]: '营业中',
      [StoreStatusEnum.PAUSE]: '暂停营业',
      [StoreStatusEnum.FORBIDDEN]: '永久封禁',
      [StoreStatusEnum.AUDIT_REJECTED]: '审核驳回',
    };
    return statusMap[status] || '未知状态';
  }
}
