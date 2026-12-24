import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Request,
} from '@nestjs/common';
import { InjectEntityManager, InjectRepository } from '@nestjs/typeorm';
import { Brackets, EntityManager, In, Not, Repository } from 'typeorm';
import { ProductEntity } from '../../../../entities/product/product.entity';
import { SaveProductDto } from '../dto/CreateProductDto';
import {
  ProductAuditStatusEnum,
  ProductSaleStatusEnum,
} from '../../../../enum/business_enum';
import { ProductGroupRelationEntity } from '../../../../entities/product/product_group_relation.entity';
import { ProductGroupEntity } from '../../../../entities/product/product_group.entity';
import { ProductCategoryRelationEntity } from '../../../../entities/product/product_category_relation.entity';
import { ProductCategoryEntity } from '../../../../entities/product/product_category.entity';
import { ProductDynamicAttributeEntity } from '../../../../entities/product/product_dynamic_attribute.entity';
import { ProductSpecAttrEntity } from '../../../../entities/product/product_spec_attr.entity';
import { ProductSpecEntity } from '../../../../entities/product/product_spec.entity';
import { ProductSpecAttrOptionEntity } from '../../../../entities/product/product_spec_attrOption.entity';
import { ProductSpecAttrRelationEntity } from '../../../../entities/product/product_spec_attr_relation.entity';
import { DynamicAttributeValueEntity } from '../../../../entities/admin/dynamic_attribute_value.entity';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { BusinessEntity } from '../../../../entities/business/business.entity';
import { AuditLogEntity } from '../../../../entities/business/audit_log.entity';
import { AuditStatusEnum, AuditTargetType } from '../../../../enum/audit_enum';
import { UserTypeEnum } from '../../../../enum/admin_enum';
import { resolveStoreScope, toId } from '../../../../utils/store-scope';

/** 商品自动审核异常规则：命中任意一条则不自动通过，转人工审核 */
const PRODUCT_AUDIT_RULES = {
  maxNameLength: 60,
  maxDescriptionLength: 500,
  maxPrice: 99999,
  sensitiveWords: [
    '香烟', '电子烟', '烟草', '枪支', '弹药', '毒品', '色情', '赌博', '代开发票', '违禁品',
  ],
};

@Injectable()
export class ProductService {
  constructor(
    @InjectRepository(ProductEntity)
    private readonly productRepository: Repository<ProductEntity>,

    @InjectRepository(ProductSpecEntity)
    private readonly productSpecRepository: Repository<ProductSpecEntity>,

    @InjectRepository(ProductCategoryRelationEntity)
    private readonly productCategoryRepository: Repository<ProductCategoryRelationEntity>,

    @InjectRepository(ProductDynamicAttributeEntity)
    private readonly productDynamicAttributeRepository: Repository<ProductDynamicAttributeEntity>,

    @InjectRepository(DynamicAttributeValueEntity)
    private readonly productDynamicAttributeValueRepository: Repository<DynamicAttributeValueEntity>,

    @InjectRepository(ProductSpecAttrRelationEntity)
    private readonly productSpecAttrRelationRepository: Repository<ProductSpecAttrRelationEntity>,

    @InjectRepository(ProductSpecAttrEntity)
    private readonly productSpecAttrRepository: Repository<ProductSpecAttrEntity>,

    @InjectRepository(ProductSpecAttrOptionEntity)
    private readonly productSpecAttrOptionRepository: Repository<ProductSpecAttrOptionEntity>,
  ) {}

  /**
   * 根据产品ID查询关联属性集合
   * @param productId 产品ID
   * @returns
   */
  async getPropertyInfo(productId: number): Promise<any> {
    const productProperties = await this.productSpecAttrRelationRepository.find(
      { where: { productId } },
    );
    // 提取所有唯一的属性值 ID
    const uniqueAttrValueIds = new Set<number>();
    productProperties.forEach((spec) => {
      try {
        let propertyOptionList;
        try {
          if (
            spec.attributeOptionJson &&
            typeof spec.attributeOptionJson === 'string'
          ) {
            propertyOptionList = JSON.parse(spec.attributeOptionJson);
          } else {
            propertyOptionList = spec.attributeOptionJson;
          }
          if (propertyOptionList && propertyOptionList.length > 0) {
            propertyOptionList.forEach((item) => {
              // 确保 id 是有效的数字字符串
              const parsedId = parseInt(item.id, 10);
              if (!isNaN(parsedId)) {
                uniqueAttrValueIds.add(parsedId);
              }
            });
          }
        } catch (error) {
          Logger.error('Invalid JSON format', spec.attributeOptionJson);
        }
      } catch (error) {
        Logger.error(error);
      }
    });

    // 根据选项ID查询选项实体
    const attrOptionEntity = await this.productSpecAttrOptionRepository.find({
      where: { id: In(Array.from(uniqueAttrValueIds)) },
    });
    // 查询所有相关的属性
    const specAttrs = await this.productSpecAttrRepository.find({
      where: { id: In(attrOptionEntity.map((t) => t.productSpecAttrId)) },
    });

    // 查询所有相关的属性详情
    const specAttrDetails = await this.productSpecAttrOptionRepository.find({
      where: { id: In(Array.from(uniqueAttrValueIds)) },
    });

    // 构建属性映射表
    const propertyMap: { [key: number]: any } = {};
    specAttrs.forEach((attr) => {
      propertyMap[attr.id] = {
        id: attr.id,
        name: attr.name,
        sort: attr.sort,
        details: [],
        createdAt: attr.createdAt.toISOString(),
        updatedAt: attr.updatedAt.toISOString(),
        businessId: attr.businessId,
      };
    });

    // 构建属性详情
    specAttrDetails.forEach((detail) => {
      if (propertyMap[detail.productSpecAttrId]) {
        propertyMap[detail.productSpecAttrId].details.push({
          id: detail.id,
          name: detail.name,
          saleStatus: detail.saleStatus,
        });
      }
    });

    // 构建最终的 properties 数组
    const properties = Object.values(propertyMap);
    return properties;
  }

  /**
   * 根据产品id获取产品信息
   * @returns
   */
  async detail(productId: number): Promise<any> {
    try {
      const productEntity = await this.productRepository.findOne({
        where: { id: productId },
      });
      const product_spea = await this.productSpecRepository.find({
        where: { productId },
      });

      const categories = (
        await this.productCategoryRepository.find({ where: { productId } })
      ).map((y) => y.productCategoryId);
      const productDynamicEntity =
        await this.productDynamicAttributeRepository.find({
          where: { productId },
        });

      // 查询每个attributeValueId对应的parentId
      const productDynamicWithParentIds = await Promise.all(
        productDynamicEntity.map(async (item) => {
          if (Number(item.attributeValueId)) {
            const attributeValue =
              await this.productDynamicAttributeValueRepository.findOne({
                where: { id: Number(item.attributeValueId) },
              });
            return {
              ...item, // 保留原始对象的其他属性
              parentId: attributeValue.parent_id, // 添加parentId
              attributeValueId: item.attributeValueId, // 确保attributeValueId仍然存在
            };
          }
          return item; // 如果attributeValueId无效，保留原始对象
        }),
      );

      // 根据attributeId分组，并在每个分组内根据parentId是否为0调整顺序
      const groupedByAttributeId = productDynamicWithParentIds.reduce(
        (acc, item) => {
          if (!acc[item.attributeId]) {
            acc[item.attributeId] = [];
          }
          acc[item.attributeId].push(item);
          return acc;
        },
        {},
      );

      // 在每个分组内根据parentId是否为0调整顺序
      const sortedGroups = Object.values(groupedByAttributeId).map(
        (
          group: {
            parentId: number;
            attributeValueId: number;
            attributeId: string;
          }[],
        ) => {
          return group.sort((a, b) => {
            if (a.parentId === 0) return -1; // 如果a的parentId为0，a排在前面
            if (b.parentId === 0) return 1; // 如果b的parentId为0，b排在前面
            return 0; // 否则保持原顺序
          });
        },
      );

      // 将所有分组重新合并为一个数组
      const newProductDynamic = sortedGroups.flat();
      return {
        ...productEntity,
        product_spea,
        properties: await this.getPropertyInfo(productId),
        categories,
        newProductDynamic,
      };
    } catch (e) {}
  }

  /**
   * 根据商家ID查询属性信息
   * @param businessId 商家ID
   */
  async fetchProperties(storeId): Promise<any> {
    try {
      if (storeId>0) {
        const properties = await this.productSpecAttrRepository.find({
          where: storeId>0?{ businessId :storeId}:{},
        });
        interface ProductSpecAttrEntityWithDetails
          extends ProductSpecAttrEntity {
          details: ProductSpecAttrOptionEntity[];
        }
        const promises = properties.map((item) =>
          this.productSpecAttrOptionRepository.find({
            where: { productSpecAttrId: item.id },
          }),
        );

        const results = await Promise.all(promises);

        properties.forEach((item, index) => {
          const extendedItem = item as ProductSpecAttrEntityWithDetails;
          extendedItem.details = results[index];
        });
        return properties;
      }
      return [];
    } catch (error) {
      Logger.log('根据商家ID查询属性信息失败，原因：' + error);
      return {
        success: false,
        message: '根据商家ID查询属性信息失败，原因：' + error,
      };
    }
  }

  /**
   * 批量改分组、描述
   * @param params
   * @param any
   */
  async batchUpdateInfo(params: any): Promise<any> {
    try {
      return this.productRepository.manager.transaction(
        async (transactionalEntityManager) => {
          let productIds = params.productIds;
          if (params.type == 1) {
            // 批量改分组
            await transactionalEntityManager.delete(
              ProductGroupRelationEntity,
              { productId: In(productIds) },
            );
            for (const productId of productIds) {
              const productGroupRelation = transactionalEntityManager.create(
                ProductGroupRelationEntity,
                {
                  productId,
                  groupId: params.groupId,
                },
              );

              await transactionalEntityManager.save(productGroupRelation);
            }
            return { success: true, message: '操作成功。' };
          } else if (params.type == 2) {
            if (params.description) {
              // 批量改描述
              for (const productId of productIds) {
                const product = transactionalEntityManager.create(
                  ProductEntity,
                  {
                    description: params.description,
                    id: productId,
                  },
                );
                await transactionalEntityManager.save(product);
              }
            }

            return { success: true, message: '操作成功。' };
          }
          // 批量改打包费
          else if (params.type == 3) {
            const productSpec = await this.productSpecRepository.find({
              where: {
                productId: In(productIds),
              },
            });
            for (const spec of productSpec) {
              const specEntity = transactionalEntityManager.create(
                ProductSpecEntity,
                {
                  packingPrice: params.packingPrice,
                  unitInfo: params.unitInfo,
                  id: spec.id,
                },
              );
              await transactionalEntityManager.save(specEntity);
            }
            return { success: true, message: '操作成功。' };
          }
          // 批量改份量规格
          else if (params.type == 4) {
            await transactionalEntityManager.delete(ProductSpecEntity, {
              productId: In(productIds),
            });
            if (params.product_spea.length > 0) {
              for (const productId of productIds) {
                const productSpecEntities = params.product_spea.map((spea) =>
                  transactionalEntityManager.create(ProductSpecEntity, {
                    productId: productId,
                    price: spea.price,
                    weight: spea.weight,
                    name: spea.name,
                    unitInfo: spea.unitInfo,
                  }),
                );
                await transactionalEntityManager.save(productSpecEntities);
              }
              return { success: true, message: '操作成功。' };
            }
          }

          // 批量改属性规格
          else if (params.type == 5) {
            const products = await transactionalEntityManager.find(
              ProductEntity,
              {
                where: { id: In(productIds) },
              },
            );

            const savedProductSpecs = await transactionalEntityManager.find(
              ProductSpecEntity,
              {
                where: { productId: In(productIds) },
              },
            );

            Logger.log('savedProductSpecs', savedProductSpecs);

            if (params.properties.length > 0) {
              const { savedProperties, savedPropertyValues } =
                await this.savePropertyAndPropertieOption(
                  transactionalEntityManager,
                  params.properties,
                  products[0].storeId,
                );

              // 确保 savedProductSpecs 和 savedProperties 有数据
              if (!savedProductSpecs || savedProductSpecs.length === 0) {
                console.error('没有产品规格数据');
                return;
              }
              if (!savedProperties || savedProperties.length === 0) {
                console.error('没有属性数据');
                return;
              }

              // 通用的笛卡尔积函数
              function cartesianProduct(arrays) {
                return arrays.reduce(
                  (a, b) => a.flatMap((x) => b.map((y) => [...x, y])),
                  [[]],
                );
              }

              // 构建需要插入的新关联记录
              const newRelationEntities = [];
              for (const product of products) {
                const productSpecForProduct = savedProductSpecs.filter(
                  (t) => t.productId == product.id,
                );

                // 将属性和属性选项转换为笛卡尔积需要的格式
                const propertyOptions = savedProperties.map((item) => {
                  const propertyValues = savedPropertyValues.filter(
                    (pv) => pv.productSpecAttrId === item.id,
                  );
                  return propertyValues;
                });

                // 计算属性选项的笛卡尔积
                const propertyCombinations = cartesianProduct(propertyOptions);

                // 将每个规格与每个属性组合结合
                const allCombinations = cartesianProduct([
                  productSpecForProduct,
                  propertyCombinations,
                ]);

                Logger.log(
                  '=================allCombinations=================',
                  allCombinations,
                );
                // 遍历所有组合，生成关联记录
                propertyCombinations.forEach((propertyCombination) => {
                  // const propertyDetails = propertyCombination.map(p => ({
                  //     id: p.id,
                  //     name: p.name
                  // }));

                  productSpecForProduct.forEach((item) => {
                    // 创建新的关联记录
                    const newRelation = transactionalEntityManager.create(
                      ProductSpecAttrRelationEntity,
                      {
                        productId: product.id,
                        productSpecId: item.id,
                        attributeOptionJson:
                          JSON.stringify(propertyCombination),
                      },
                    );
                    newRelationEntities.push(newRelation);
                  });
                  // console.log(`规格: ${productSpec.name} (id: ${productSpec.id}), 属性组合: ${propertyDetails.map(p => `${p.name} (id: ${p.id})`).join(', ')}`);
                });
              }

              // 删除旧的关联记录
              await transactionalEntityManager.delete(
                ProductSpecAttrRelationEntity,
                { productId: In(productIds) },
              );

              Logger.log('newRelationEntities', newRelationEntities);
              // 插入新的关联记录
              if (newRelationEntities.length > 0) {
                await transactionalEntityManager.save(newRelationEntities);
              }
            }
          }
        },
      );
    } catch (error) {
      Logger.log('批量更新失败，原因：' + error);
      return { success: false, message: '批量上下架失败，原因：' + error };
    }
  }

  /***
   *
   * 批量上下架产品信息
   */
  async updateProductInfo(params: any): Promise<any> {
    try {
      const products = await this.productRepository.find({
        where: { id: In(params.ids) },
      });

      products.forEach((product) => {
        product.isActive = params.isActive;
      });
      await this.productRepository.save(products);
      return { success: true, message: '操作成功。' };
    } catch (error) {
      Logger.log('批量更新失败，原因：' + error);
      return { success: false, message: '批量上下架失败，原因：' + error };
    }
  }

  /**
   * 快捷修改商品名称（列表页内联编辑，不动规格与其它关联数据）
   */
  async updateProductName(params: any, userInfo?: any): Promise<any> {
    try {
      const id = Number(params && params.id);
      const name = String((params && params.productName) || '').trim();
      if (
        !id ||
        !name ||
        name.length > PRODUCT_AUDIT_RULES.maxNameLength ||
        /[\r\n\t]/.test(name)
      ) {
        return {
          success: false,
          message: `商品名称不能为空、超过 ${PRODUCT_AUDIT_RULES.maxNameLength} 字或包含换行符`,
        };
      }
      const product = await this.productRepository.findOne({ where: { id } });
      if (!product) {
        return { success: false, message: '商品不存在或已删除' };
      }
      const hitWord = PRODUCT_AUDIT_RULES.sensitiveWords.find((w) =>
        name.includes(w),
      );
      if (hitWord) {
        return { success: false, message: `商品名称包含敏感词：${hitWord}` };
      }
      if (product.storeId) {
        const duplicate = await this.productRepository.findOne({
          where: { productName: name, storeId: product.storeId, id: Not(id) },
        });
        if (duplicate) {
          return { success: false, message: `同门店下已存在同名商品「${name}」` };
        }
      }
      product.productName = name;
      await this.productRepository.save(product);
      return { success: true, message: '修改成功', productName: name };
    } catch (error) {
      Logger.log('快捷修改商品名称失败：' + error);
      return { success: false, message: '修改失败，请稍后重试' };
    }
  }

  /**
   * 计算本次查询生效的门店范围
   * @returns storeIds 为 null 表示不限定门店（平台端未筛选时看全平台）
   */
  private async resolveStoreIds(
    req: any,
    parameter: any,
  ): Promise<{ isPlatform: boolean; storeIds: number[] | null }> {
    const scope = resolveStoreScope(req);
    if (!scope.isPlatform) {
      return { isPlatform: false, storeIds: scope.storeId ? [scope.storeId] : [] };
    }
    const storeId = toId(parameter && parameter.storeId);
    if (storeId) {
      return { isPlatform: true, storeIds: [storeId] };
    }
    const businessId = toId(parameter && parameter.businessId);
    if (businessId) {
      const stores = await this.productRepository.manager.find(StoreEntity, {
        where: { business_id: businessId },
      });
      return { isPlatform: true, storeIds: stores.map((item) => item.id) };
    }
    return { isPlatform: true, storeIds: null };
  }

  /**
   * 查询全部产品数量、已下架、已售罄数量
   * @returns
   */
  async getStatistics(@Request() req, parameter: any = {}) {
    const { storeIds } = await this.resolveStoreIds(req, parameter);
    if (storeIds && storeIds.length === 0) {
      return { productCount: 0, downActiveCount: 0, soldOutCount: 0 };
    }
    const scopeFilter: any = storeIds ? { storeId: In(storeIds) } : {};
    const productCount = await this.productRepository.count({ where: scopeFilter });
    const downActiveCount = await this.productRepository.count({
      where: { ...scopeFilter, isActive: 2 },
    });
    let soldOutQuery = this.productSpecRepository
      .createQueryBuilder('pspec')
      .innerJoin(ProductEntity, 'product', 'product.id = pspec.product_id')
      .where('pspec.stock = 0');
    if (storeIds) {
      soldOutQuery = soldOutQuery.andWhere('product.store_id IN (:...storeIds)', {
        storeIds,
      });
    }
    const soldOutCount = await soldOutQuery.getCount();
    return {
      productCount,
      downActiveCount,
      soldOutCount,
    };
  }

  /***
   * 平台端列表补充商家、门店名称
   */
  private async loadStoreMap(products: ProductEntity[]): Promise<Map<number, any>> {
    const storeIds = [
      ...new Set(products.map((item) => item.storeId).filter((id) => !!id)),
    ];
    const storeMap = new Map<number, any>();
    if (storeIds.length === 0) {
      return storeMap;
    }
    const stores = await this.productRepository.manager.find(StoreEntity, {
      where: { id: In(storeIds) },
    });
    const businessIds = [
      ...new Set(stores.map((item) => item.business_id).filter((id) => !!id)),
    ];
    const businesses = businessIds.length
      ? await this.productRepository.manager.find(BusinessEntity, {
          where: { id: In(businessIds) },
        })
      : [];
    const businessMap = new Map(businesses.map((item) => [item.id, item]));
    stores.forEach((store) => {
      storeMap.set(store.id, {
        storeName: store.storeName,
        businessName: businessMap.get(store.business_id)?.title || '',
      });
    });
    return storeMap;
  }

  /**
   * 查询产品列表
   * @param parameter 查询条件
   * @param req 请求上下文，用于区分平台端与商家端的数据范围
   * @returns list
   */
  async pageQuery(parameter: any, req?: any): Promise<any> {
    try {
      const pageIndex = Number(parameter.page) || 1;
      const pageSize = Number(parameter.size) || 10;
      const { isPlatform, storeIds } = await this.resolveStoreIds(req, parameter);
      const emptyPage = {
        ...{ content: [] },
        page: pageIndex,
        size: pageSize,
        totalElements: 0,
        totalPage: 0,
      };
      if (storeIds && storeIds.length === 0) {
        return emptyPage;
      }

      const conditions: string[] = [];
      const params: any = {};
      if (storeIds) {
        conditions.push('product.store_id IN (:...storeIds)');
        params.storeIds = storeIds;
      }
      const productName = String(parameter.productName || parameter.name || '').trim();
      if (productName) {
        conditions.push('product.product_name LIKE :productName');
        params.productName = `%${productName}%`;
      }
      const groupId = toId(parameter.groupId);
      if (groupId) {
        const groupSubSql = this.productRepository.manager
          .createQueryBuilder()
          .select('1')
          .from(ProductGroupRelationEntity, 'pgr')
          .where('pgr.product_id = product.id AND pgr.group_id = :groupId')
          .getQuery();
        conditions.push(`EXISTS (${groupSubSql})`);
        params.groupId = groupId;
      }
      const activeStatus = Number(parameter.isActive);
      if (activeStatus === 2) {
        conditions.push('product.is_active = :activeStatus');
        params.activeStatus = activeStatus;
      } else if (activeStatus === 3) {
        const soldOutSubSql = this.productRepository.manager
          .createQueryBuilder()
          .select('1')
          .from(ProductSpecEntity, 'pspec')
          .where('pspec.product_id = product.id AND pspec.stock = 0')
          .getQuery();
        conditions.push(`EXISTS (${soldOutSubSql})`);
      }

      const filterQuery = this.productRepository.createQueryBuilder('product');
      if (conditions.length > 0) {
        filterQuery.where(conditions.join(' AND '), params);
      }
      const totalElements = await filterQuery.clone().getCount();
      const idRows = await filterQuery
        .select('product.id', 'id')
        .orderBy('product.id', 'DESC')
        .offset((pageIndex - 1) * pageSize)
        .limit(pageSize)
        .getRawMany();
      const ids = idRows
        .map((row) => Number(row.id))
        .filter((id) => Number.isFinite(id) && id > 0);
      if (ids.length === 0) {
        return {
          ...emptyPage,
          totalElements,
          totalPage: Math.ceil(totalElements / pageSize),
        };
      }

      const products = await this.productRepository.find({ where: { id: In(ids) } });
      const specs = await this.productSpecRepository.find({
        where: { productId: In(ids) },
      });
      const groupRelations = await this.productRepository.manager.find(
        ProductGroupRelationEntity,
        { where: { productId: In(ids) } },
      );
      const storeMap = isPlatform ? await this.loadStoreMap(products) : null;

      const productMap = new Map(products.map((item) => [item.id, item]));
      const specMap = new Map<number, any[]>();
      specs.forEach((item) => {
        const list = specMap.get(item.productId) || [];
        list.push(item);
        specMap.set(item.productId, list);
      });
      const groupMap = new Map<number, any[]>();
      groupRelations.forEach((item) => {
        const list = groupMap.get(item.productId) || [];
        list.push(item);
        groupMap.set(item.productId, list);
      });

      const groupIds = [
        ...new Set(groupRelations.map((item) => item.groupId).filter((id) => !!id)),
      ];
      const groups = groupIds.length
        ? await this.productRepository.manager.find(ProductGroupEntity, {
            where: { id: In(groupIds) },
          })
        : [];
      const groupNameMap = new Map(
        groups.map((item) => [item.id, String(item.name || '')]),
      );

      const content = ids
        .map((id) => {
          const product = productMap.get(id);
          if (!product) {
            return null;
          }
          const item: any = product;
          item.specs = specMap.get(id) || [];
          item.group = groupMap.get(id) || [];
          item.groupNames = item.group
            .map((rel: any) => groupNameMap.get(rel.groupId))
            .filter((name: string) => !!name)
            .join('、');
          if (storeMap) {
            const store = storeMap.get(product.storeId);
            item.storeName = store ? store.storeName : '';
            item.businessName = store ? store.businessName : '';
          }
          return item;
        })
        .filter((item) => !!item);

      return {
        ...{ content },
        page: pageIndex,
        size: pageSize,
        totalElements,
        totalPage: Math.ceil(totalElements / pageSize),
      };
    } catch (error) {
      Logger.error(`查询分页列表失败，原因：${JSON.stringify(error)}`);
      throw new HttpException(
        '查询分页列表失败',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /***
   * 保存产品规格属性关联关系
   */
  async saveProductSpecPropertyRelation(
    transactionalEntityManager,
    savedProductSpecs,
    savedProperties,
    savedPropertyValues,
    productId,
  ): Promise<any> {
    // 构建需要插入的新关联记录
    const newRelationEntities = [];

    if (!savedProperties || savedProperties.length === 0) {
      console.error('没有属性数据');
      return;
    }

    // 通用的笛卡尔积函数
    function cartesianProduct(arrays) {
      return arrays.reduce(
        (a, b) => a.flatMap((x) => b.map((y) => [...x, y])),
        [[]],
      );
    }

    // 将属性和属性选项转换为笛卡尔积需要的格式
    const propertyOptions = [];

    savedProperties.forEach((item) => {
      const propertyValues = savedPropertyValues.filter(
        (pv) => pv.productSpecAttrId === item.id,
      );
      propertyOptions.push(propertyValues);
    });

    // 计算属性选项的笛卡尔积
    const propertyCombinations = cartesianProduct(propertyOptions);

    // 将每个规格与每个属性组合结合
    const allCombinations = cartesianProduct([
      savedProductSpecs,
      propertyCombinations,
    ]);

    // 遍历所有组合，生成关联记录
    allCombinations.forEach((combination) => {
      const [productSpec, propertyCombination] = combination;

      // 创建新的关联记录
      const newRelation = transactionalEntityManager.create(
        ProductSpecAttrRelationEntity,
        {
          productId,
          productSpecId: productSpec.id,
          attributeOptionJson: JSON.stringify(propertyCombination), //propertyDetails.map(p => p.id).toString()
        },
      );
      Logger.log('newRelation', JSON.stringify(newRelation));
      newRelationEntities.push(newRelation);
      // console.log(`规格: ${productSpec.name} (id: ${productSpec.id}), 属性组合: ${propertyDetails.map(p => `${p.name} (id: ${p.id})`).join(', ')}`);
    });

    // 删除旧的关联记录
    await transactionalEntityManager.delete(ProductSpecAttrRelationEntity, {
      productId,
    });

    // 插入新的关联记录
    if (newRelationEntities.length > 0) {
      await transactionalEntityManager.save(newRelationEntities);
    }
  }
  /**
   * 新增、编辑产品处理产品规格属性、属性选项并返回
   * 修复版：正确处理新增/编辑属性的选项保存
   */
  async savePropertyAndPropertieOption(
    transactionalEntityManager: EntityManager,
    properties: any[],
    businessId: number,
  ): Promise<{ savedProperties: any[]; savedPropertyValues: any[] }> {
    const savedProperties: any[] = [];
    const savedPropertyValues: any[] = [];

    // 第一步：处理属性（保存/更新）
    for (let i = 0; i < properties.length; i++) {
      const attr = properties[i];
      let savedProperty;

      if (attr.id) {
        // 编辑现有属性
        const existingProperty = await transactionalEntityManager.findOne(
          ProductSpecAttrEntity,
          { where: { id: attr.id } },
        );

        if (existingProperty) {
          if (existingProperty.name !== attr.name) {
            // 名称变化：创建新属性
            const newProperty = transactionalEntityManager.create(
              ProductSpecAttrEntity,
              {
                name: attr.name,
                sort: i + 1,
                businessId,
              },
            );
            savedProperty = await transactionalEntityManager.save(newProperty);
            Logger.log('✅ 创建新属性（名称变化）:', savedProperty.name);
          } else {
            // 名称未变：更新现有属性
            existingProperty.sort = i + 1;
            existingProperty.businessId = businessId;
            savedProperty = await transactionalEntityManager.save(
              existingProperty,
            );
            Logger.log('✅ 更新属性:', savedProperty.name);
          }
        } else {
          throw new Error(`属性 id ${attr.id} 不存在`);
        }
      } else {
        // 新增属性
        const newProperty = transactionalEntityManager.create(
          ProductSpecAttrEntity,
          {
            name: attr.name,
            sort: i + 1,
            businessId,
          },
        );
        savedProperty = await transactionalEntityManager.save(newProperty);
        Logger.log('✅ 新增属性:', savedProperty.name);
      }

      savedProperties.push({
        ...savedProperty,
        originalIndex: i, // 保留原始索引用于后续匹配
      });
    }

    // 第二步：处理属性选项
    // 查询所有相关选项（包括旧属性和新属性的）
    const allPropertyIds = savedProperties.map((p) => p.id);
    const existingPropertyValues = await transactionalEntityManager.find(
      ProductSpecAttrOptionEntity,
      {
        where: { productSpecAttrId: In(allPropertyIds) },
      },
    );

    // 建立选项 ID 到实体的映射
    const existingValueMap = new Map();
    existingPropertyValues.forEach((pv) => {
      existingValueMap.set(pv.id, pv);
    });

    // 处理每个属性的选项
    for (const savedProp of savedProperties) {
      const originalAttr = properties[savedProp.originalIndex];

      if (!originalAttr.details || originalAttr.details.length === 0) {
        continue;
      }

      for (const detail of originalAttr.details) {
        let savedValue;

        if (detail.id) {
          // 编辑现有选项
          const existingValue = existingValueMap.get(detail.id);

          if (existingValue) {
            // 检查是否属于当前属性
            if (existingValue.productSpecAttrId !== savedProp.id) {
              // 属性变化了，创建新选项
              const newValue = transactionalEntityManager.create(
                ProductSpecAttrOptionEntity,
                {
                  name: detail.name,
                  productSpecAttrId: savedProp.id,
                  saleStatus: detail.saleStatus,
                },
              );
              savedValue = await transactionalEntityManager.save(newValue);
              Logger.log('✅ 创建新选项（属性变化）:', savedValue.name);
            } else {
              // 更新现有选项
              existingValue.name = detail.name;
              existingValue.saleStatus = detail.saleStatus;
              savedValue = await transactionalEntityManager.save(existingValue);
              Logger.log('✅ 更新选项:', savedValue.name);
            }
          } else {
            throw new Error(`选项 id ${detail.id} 不存在`);
          }
        } else {
          // 新增选项
          const newValue = transactionalEntityManager.create(
            ProductSpecAttrOptionEntity,
            {
              name: detail.name,
              productSpecAttrId: savedProp.id,
              saleStatus: detail.saleStatus,
            },
          );
          savedValue = await transactionalEntityManager.save(newValue);
          Logger.log('✅ 新增选项:', savedValue.name);
        }

        savedPropertyValues.push(savedValue);
      }
    }

    // 清理：删除不再需要的旧选项（可选）
    await this.cleanupOrphanedValues(
      transactionalEntityManager,
      allPropertyIds,
      savedPropertyValues.map((v) => v.id),
    );

    return {
      savedProperties: savedProperties.map((p) => {
        const { originalIndex, ...rest } = p;
        return rest;
      }),
      savedPropertyValues,
    };
  }

  /**
   * 清理孤立的属性选项
   */
  private async cleanupOrphanedValues(
    transactionalEntityManager: EntityManager,
    propertyIds: number[],
    keptValueIds: number[],
  ): Promise<void> {
    const orphanedValues = await transactionalEntityManager.find(
      ProductSpecAttrOptionEntity,
      {
        where: {
          productSpecAttrId: In(propertyIds),
          id: Not(In(keptValueIds.length > 0 ? keptValueIds : [0])),
        },
      },
    );

    if (orphanedValues.length > 0) {
      Logger.log(`🗑️ 清理 ${orphanedValues.length} 个孤立选项`);
      await transactionalEntityManager.remove(orphanedValues);
    }
  }
  /**
   * 检测商品数据是否异常：命中任意规则则转人工审核，否则自动通过
   */
  private async checkProductAbnormal(
    dto: SaveProductDto,
    excludeProductId?: number,
  ): Promise<string[]> {
    const reasons: string[] = [];
    const name = String(dto.productName || '').trim();
    const description = String(dto.description || '').trim();

    if (!name || name.length > PRODUCT_AUDIT_RULES.maxNameLength || /[\r\n\t]/.test(name)) {
      reasons.push('商品名称为空、过长或包含非法字符');
    }
    if (description.length > PRODUCT_AUDIT_RULES.maxDescriptionLength) {
      reasons.push(`商品描述超过 ${PRODUCT_AUDIT_RULES.maxDescriptionLength} 字`);
    }

    const hitWords = PRODUCT_AUDIT_RULES.sensitiveWords.filter(
      (word) => name.includes(word) || description.includes(word),
    );
    if (hitWords.length > 0) {
      reasons.push(`商品名称或描述包含敏感词：${hitWords.join('、')}`);
    }

    const images = Array.isArray(dto.imageUrl) ? dto.imageUrl.filter(Boolean) : [];
    if (images.length === 0) {
      reasons.push('缺少商品图片');
    } else if (images.some((url) => !/^https?:\/\//i.test(url))) {
      reasons.push('商品图片地址格式异常');
    }

    const specs = Array.isArray(dto.product_spea) ? dto.product_spea : [];
    if (specs.length === 0) {
      reasons.push('缺少商品规格');
    } else {
      for (const spec of specs) {
        const price = Number(spec && spec.price);
        const packingPrice = Number(spec && spec.packingPrice);
        if (!Number.isFinite(price) || price <= 0 || price > PRODUCT_AUDIT_RULES.maxPrice) {
          reasons.push(`规格价格异常：${spec && spec.price}`);
          break;
        }
        if (
          spec &&
          spec.packingPrice !== undefined &&
          spec.packingPrice !== null &&
          spec.packingPrice !== '' &&
          (!Number.isFinite(packingPrice) || packingPrice < 0)
        ) {
          reasons.push(`规格打包费异常：${spec.packingPrice}`);
          break;
        }
      }
    }

    if (dto.storeId) {
      const duplicate = await this.productRepository.findOne({
        where: {
          productName: name,
          storeId: dto.storeId,
          ...(excludeProductId ? { id: Not(excludeProductId) } : {}),
        },
      });
      if (duplicate) {
        reasons.push(`门店下已存在同名商品：${name}`);
      }
    }

    return reasons;
  }

  /**
   * 编辑产品
   * @param dto
   * @returns
   */
  async update(dto: SaveProductDto, userInfo?: any): Promise<any> {
    return this.productRepository.manager.transaction(
      async (transactionalEntityManager) => {
        try {
          // 获取产品实体
          const product = await transactionalEntityManager.findOneOrFail(
            ProductEntity,
            {
              where: { id: dto.id },
            },
          );

          // 更新产品实体
          product.productName = dto.productName;
          product.description = dto.description;
          // 平台端请求不会经 axios 拦截器注入门店，缺省时保留商品原门店，避免把商品从门店上摘掉
          if (dto.storeId) {
            product.storeId = dto.storeId;
          }
          product.imageUrl = dto.imageUrl.map((t) => t).toString();
          product.categoryId = dto.categories[dto.categories.length - 1];
          // 审核状态处理：平台用户编辑直接生效；商家编辑仅异常商品转人工审核，正常自动通过
          // 售卖状态保持原值，编辑不再强制上架
          const isPlatformUser =
            Number(userInfo && userInfo.userType) === UserTypeEnum.SYSTEMUSER;
          const abnormalReasons = isPlatformUser
            ? []
            : await this.checkProductAbnormal(dto, product.id);
          const needManualAudit = abnormalReasons.length > 0;

          product.status = needManualAudit
            ? ProductAuditStatusEnum.APPLYIN
            : ProductAuditStatusEnum.SUCCESS;

          // 保存产品表数据
          const savedProduct = await transactionalEntityManager.save(product);

          // 商家编辑：异常商品写入/更新待审核日志；修正后正常则自动关闭原待审核记录
          if (!isPlatformUser) {
            const existingPendingLog = await transactionalEntityManager.findOne(
              AuditLogEntity,
              {
                where: {
                  targetId: savedProduct.id,
                  targetType: AuditTargetType.PRODUCT,
                  status: AuditStatusEnum.PENDING,
                },
              },
            );
            const afterData = {
              productName: dto.productName,
              description: dto.description,
              imageUrl: dto.imageUrl,
              storeId: product.storeId,
              groupId: dto.groupId,
              categories: dto.categories,
            };

            if (needManualAudit) {
              const auditReason = JSON.stringify({
                '系统检测': abnormalReasons.map((reason) => ({ reason })),
              });
              if (existingPendingLog) {
                existingPendingLog.afterData = afterData;
                existingPendingLog.reason = auditReason;
                await transactionalEntityManager.save(existingPendingLog);
              } else {
                const auditLog = transactionalEntityManager.create(AuditLogEntity, {
                  targetId: savedProduct.id,
                  targetType: AuditTargetType.PRODUCT,
                  status: AuditStatusEnum.PENDING,
                  beforeData: null,
                  afterData,
                  reason: auditReason,
                  applicantId: (userInfo && userInfo.id) || null,
                });
                await transactionalEntityManager.save(auditLog);
              }
            } else if (existingPendingLog) {
              existingPendingLog.status = AuditStatusEnum.APPROVED;
              existingPendingLog.auditAt = new Date();
              existingPendingLog.reason = '系统自动审核通过';
              await transactionalEntityManager.save(existingPendingLog);
            }
          }

          // 更新产品分组关联表
          await transactionalEntityManager.delete(ProductGroupRelationEntity, {
            productId: savedProduct.id,
          });
          if (dto.groupId) {
            const productGroupRelation = transactionalEntityManager.create(
              ProductGroupRelationEntity,
              {
                productId: savedProduct.id,
                groupId: dto.groupId,
              },
            );
            await transactionalEntityManager.save(productGroupRelation);
          }

          // 更新产品分类关联表
          await transactionalEntityManager.delete(
            ProductCategoryRelationEntity,
            { productId: savedProduct.id },
          );
          if (dto.categories.length > 0) {
            const categoryIds = dto.categories.map((id) => Number(id));
            const categories = await transactionalEntityManager.find(
              ProductCategoryEntity,
              {
                where: { id: In(categoryIds) },
              },
            );

            const productCategoryRelations = categories.map((item, index) =>
              transactionalEntityManager.create(ProductCategoryRelationEntity, {
                productId: savedProduct.id,
                productCategoryId: item.id,
                level: index + 1,
              }),
            );
            await transactionalEntityManager.save(productCategoryRelations);
          }

          // 更新产品动态属性关联表
          await transactionalEntityManager.delete(
            ProductDynamicAttributeEntity,
            { productId: savedProduct.id },
          );
          const dynamicAttributeList = dto.dynamicAttributeList.filter(
            (attr) =>
              attr.attributeValue !== null &&
              attr.attributeValue !== undefined &&
              (Array.isArray(attr.attributeValue)
                ? attr.attributeValue.length > 0
                : attr.attributeValue !== ''),
          );
          for (const attr of dynamicAttributeList) {
            if (Array.isArray(attr.attributeValue)) {
              for (const value of attr.attributeValue) {
                const productDynamicAttributeRelation =
                  transactionalEntityManager.create(
                    ProductDynamicAttributeEntity,
                    {
                      productId: savedProduct.id,
                      attributeValueId: value,
                      attributeId: attr.id,
                    },
                  );
                await transactionalEntityManager.save(
                  productDynamicAttributeRelation,
                );
              }
            } else {
              const productDynamicAttributeRelation =
                transactionalEntityManager.create(
                  ProductDynamicAttributeEntity,
                  {
                    productId: savedProduct.id,
                    attributeValueId: attr.attributeValue,
                    attributeId: attr.id,
                  },
                );
              await transactionalEntityManager.save(
                productDynamicAttributeRelation,
              );
            }
          }
          if (dto.product_spea.length > 0) {
            Logger.log('====dto.product_spea====', dto.product_spea);

            // 查询数据库 中已存在的产品规格记录
            const existingProductSpecs = await transactionalEntityManager.find(
              ProductSpecEntity,
              {
                where: { productId: savedProduct.id },
              },
            );

            // 提取已存在的产品规格记录到一个数组中，方便后续对比
            const existingSpecMap = new Map();
            existingProductSpecs.forEach((spec) => {
              existingSpecMap.set(spec.id, spec);
            });

            // 构建需要更新或插入的产品规格记录
            const updatedProductSpecs = [];
            const newProductSpecs = [];

            dto.product_spea.forEach((spea) => {
              const existingSpec = Array.from(existingSpecMap.values()).find(
                (spec) => spec.id === spea.id,
              );
              if (existingSpec) {
                // 如果存在，更新该记录
                existingSpec.name = spea.name;
                existingSpec.price = spea.price;
                existingSpec.stock = spea.stock;
                existingSpec.weight = spea.weight;
                existingSpec.packingPrice = spea.packingPrice;
                existingSpec.unitInfo = spea.unitInfo;
                updatedProductSpecs.push(existingSpec);
              } else {
                // 如果不存在，创建新的记录
                const newSpec = transactionalEntityManager.create(
                  ProductSpecEntity,
                  {
                    productId: savedProduct.id,
                    barcode: spea.barcode,
                    isActive: ProductSaleStatusEnum.UPSALE,
                    price: spea.price,
                    stock: spea.stock,
                    weight: spea.weight,
                    name: spea.name,
                    packingPrice: spea.packingPrice,
                    unitInfo: spea.unitInfo,
                  },
                );
                newProductSpecs.push(newSpec);
              }
            });

            let savedProductSpecs;

            // 更新已存在的产品规格记录
            if (updatedProductSpecs.length > 0) {
              savedProductSpecs = await transactionalEntityManager.save(
                updatedProductSpecs,
              );
            }

            // 插入新的产品规格记录
            if (newProductSpecs.length > 0) {
              savedProductSpecs = await transactionalEntityManager.save(
                newProductSpecs,
              );
            }

            // 合并更新和插入的产品规格记录
            savedProductSpecs = [
              ...(savedProductSpecs || []),
              ...updatedProductSpecs,
              ...newProductSpecs,
            ];

            // 确保 savedProductSpecs 中的数据是唯一的
            savedProductSpecs = Array.from(
              new Set(savedProductSpecs.map((spec) => spec.id)),
            ).map((id) => savedProductSpecs.find((spec) => spec.id === id));
            // 删除数据库中不再需要的产品规格记录
            const specIdsToKeep = [
              ...updatedProductSpecs,
              ...newProductSpecs,
            ].map((spec) => spec.id);
            const specsToDelete = Array.from(existingSpecMap.values()).filter(
              (spec) => !specIdsToKeep.includes(spec.id),
            );
            if (specsToDelete.length > 0) {
              await transactionalEntityManager.remove(specsToDelete);
            }
            if (dto.properties.length > 0) {
              if (!savedProductSpecs || savedProductSpecs.length === 0) {
                console.error('没有产品规格数据');
                return;
              }

              // 处理属性、属性选项保存操作
              const { savedProperties, savedPropertyValues } =
                await this.savePropertyAndPropertieOption(
                  transactionalEntityManager,
                  dto.properties,
                  dto.storeId,
                );

              Logger.log('// 处理属性、属性选项保存操作');
              Logger.log(savedProperties, savedPropertyValues);
              // 保存产品规格属性关联关联关系
              await this.saveProductSpecPropertyRelation(
                transactionalEntityManager,
                savedProductSpecs,
                savedProperties,
                savedPropertyValues,
                savedProduct.id,
              );
            } else {
              // 如果没有属性，删除所有关联记录
              await transactionalEntityManager.delete(
                ProductSpecAttrRelationEntity,
                { productId: savedProduct.id },
              );
            }
          }
        } catch (error) {
          console.error('修改产品失败', error);
          throw new Error('修改产品失败');
        }
      },
    );
  }

  /**
   * 新建产品
   * @param dto
   * @returns
   */
  async create(dto: SaveProductDto, userInfo?: any): Promise<ProductEntity> {
    return this.productRepository.manager.transaction(
      async (transactionalEntityManager) => {
        try {
          // 平台用户创建的商品直接审核通过；商家创建的商品仅异常时转人工审核，正常自动通过
          const isPlatformUser =
            Number(userInfo && userInfo.userType) === UserTypeEnum.SYSTEMUSER;
          const abnormalReasons = isPlatformUser
            ? []
            : await this.checkProductAbnormal(dto);
          const needManualAudit = abnormalReasons.length > 0;

          // 创建产品实体
          const product = transactionalEntityManager.create(ProductEntity, {
            productName: dto.productName,
            description: dto.description,
            storeId: dto.storeId,
            imageUrl: dto.imageUrl.map((t) => t).toString(),
            categoryId: dto.categories[dto.categories.length - 1],
            status: needManualAudit
              ? ProductAuditStatusEnum.APPLYIN // 异常商品进入人工审核
              : ProductAuditStatusEnum.SUCCESS, // 正常商品自动审核通过
            isActive: ProductSaleStatusEnum.UPSALE,
          });

          // 保存产品表数据
          const savedProduct = await transactionalEntityManager.save(product);

          // 仅异常商品写入待审核日志，等待平台人工审核
          if (needManualAudit) {
            const auditLog = transactionalEntityManager.create(AuditLogEntity, {
              targetId: savedProduct.id,
              targetType: AuditTargetType.PRODUCT,
              status: AuditStatusEnum.PENDING,
              beforeData: null,
              afterData: {
                productName: dto.productName,
                description: dto.description,
                imageUrl: dto.imageUrl,
                storeId: dto.storeId,
                groupId: dto.groupId,
                categories: dto.categories,
              },
              reason: JSON.stringify({
                '系统检测': abnormalReasons.map((reason) => ({ reason })),
              }),
              applicantId: (userInfo && userInfo.id) || null,
            });
            await transactionalEntityManager.save(auditLog);
          }

          // 创建产品分组关联表实体
          const productGroupRelation = transactionalEntityManager.create(
            ProductGroupRelationEntity,
            {
              productId: product.id, // 明确设置外键字段
              groupId: dto.groupId,
            },
          );

          // 保存产品分组关联表
          await transactionalEntityManager.save(productGroupRelation);

          // 创建产品分类关联表实体
          if (dto.categories.length > 0) {
            const categoryIds = dto.categories.map((id) => Number(id));
            const categories = await transactionalEntityManager.find(
              ProductCategoryEntity,
              {
                where: { id: In(categoryIds) },
              },
            );

            categories.forEach(async (item, index) => {
              const productCategoryRelation = transactionalEntityManager.create(
                ProductCategoryRelationEntity,
                {
                  productId: savedProduct.id,
                  productCategoryId: item.id,
                  level: ++index,
                },
              );
              await transactionalEntityManager.save(productCategoryRelation);
            });
          }

          if (dto.product_spea.length > 0) {
            // 批量创建产品规格实体
            const productSpecEntities = dto.product_spea.map((spea) =>
              transactionalEntityManager.create(ProductSpecEntity, {
                productId: savedProduct.id,
                barcode: spea.barcode,
                isActive: ProductSaleStatusEnum.UPSALE,
                price: spea.price,
                stock: spea.stock,
                weight: spea.weight,
                name: spea.name,
                packingPrice: spea.packingPrice,
                unitInfo: spea.unitInfo,
              }),
            );
            const savedProductSpecs = await transactionalEntityManager.save(
              productSpecEntities,
            );

            if (dto.properties.length > 0) {
              const { savedProperties, savedPropertyValues } =
                await this.savePropertyAndPropertieOption(
                  transactionalEntityManager,
                  dto.properties,
                  dto.storeId,
                );

              await this.saveProductSpecPropertyRelation(
                transactionalEntityManager,
                savedProductSpecs,
                savedProperties,
                savedPropertyValues,
                savedProduct.id,
              );
              // // 构建需要插入的新关联记录
              // const newRelationEntities = [];

              // if (!savedProperties || savedProperties.length === 0) {
              //     console.error('没有属性数据');
              //     return;
              // }

              // // 确保 savedProductSpecs 和 savedProperties 有数据
              // if (!savedProductSpecs || savedProductSpecs.length === 0) {
              //     console.error('没有产品规格数据');
              //     return;
              // }

              // // 通用的笛卡尔积函数
              // function cartesianProduct(arrays) {
              //     return arrays.reduce((a, b) => a.flatMap(x => b.map(y => [...x, y])), [[]]);
              // }

              // // 将属性和属性选项转换为笛卡尔积需要的格式
              // const propertyOptions =  []

              // savedProperties.forEach(item=>{
              //     const propertyValues = savedPropertyValues.filter(pv => pv.productSpecAttrId === item.id);
              //     propertyOptions.push(propertyValues)
              // })

              // // 计算属性选项的笛卡尔积
              // const propertyCombinations = cartesianProduct(propertyOptions);

              // // 将每个规格与每个属性组合结合
              // const allCombinations = cartesianProduct([savedProductSpecs, propertyCombinations]);

              // // 遍历所有组合，生成关联记录
              // allCombinations.forEach(combination => {
              //     const [productSpec, propertyCombination] = combination;
              //     // const propertyDetails = propertyCombination.map(p => ({
              //     //     id: p.id,
              //     //     name: p.name
              //     // }));

              //     // 创建新的关联记录
              //     const newRelation = transactionalEntityManager.create(ProductSpecAttrRelationEntity, {
              //         productId: savedProduct.id,
              //         productSpecId: productSpec.id,
              //         attributeOptionJson:JSON.stringify(propertyCombination),// propertyDetails.map(p => p.id).toString()
              //     });
              //     newRelationEntities.push(newRelation);
              //     // console.log(`规格: ${productSpec.name} (id: ${productSpec.id}), 属性组合: ${propertyDetails.map(p => `${p.name} (id: ${p.id})`).join(', ')}`);
              // });

              // // 删除旧的关联记录
              // await transactionalEntityManager.delete(ProductSpecAttrRelationEntity, { productId: savedProduct.id });

              // // 插入新的关联记录
              // if (newRelationEntities.length > 0) {
              //     await transactionalEntityManager.save(newRelationEntities);
              // }
            }
          }

          // 过滤有值的属性
          const dynamicAttributeList = dto.dynamicAttributeList.filter(
            (attr) =>
              attr.attributeValue !== null &&
              attr.attributeValue !== undefined &&
              (Array.isArray(attr.attributeValue)
                ? attr.attributeValue.length > 0
                : attr.attributeValue !== ''),
          );

          // 遍历过滤后的属性列表
          for (const attr of dynamicAttributeList) {
            // 检查是否已存在相同的记录
            const existingRecord = await transactionalEntityManager.findOne(
              ProductDynamicAttributeEntity,
              {
                where: {
                  productId: savedProduct.id,
                  attributeId: attr.id,
                  attributeValueId: Array.isArray(attr.attributeValue)
                    ? In(attr.attributeValue)
                    : attr.attributeValue,
                },
              },
            );

            if (!existingRecord) {
              // 如果 attributeValue 是数组，逐个插入
              if (Array.isArray(attr.attributeValue)) {
                for (const value of attr.attributeValue) {
                  console.log(
                    `Inserting value: ${value} for attributeId: ${attr.id}`,
                  );
                  const productDynamicAttributeRelation =
                    transactionalEntityManager.create(
                      ProductDynamicAttributeEntity,
                      {
                        productId: savedProduct.id,
                        attributeValueId: value,
                        attributeId: attr.id,
                      },
                    );
                  await transactionalEntityManager.save(
                    productDynamicAttributeRelation,
                  );
                }
              } else {
                // 如果 attributeValue 是单个值，直接插入
                console.log(
                  `Inserting single value: ${attr.attributeValue} for attributeId: ${attr.id}`,
                );
                const productDynamicAttributeRelation =
                  transactionalEntityManager.create(
                    ProductDynamicAttributeEntity,
                    {
                      productId: savedProduct.id,
                      attributeValueId: attr.attributeValue,
                      attributeId: attr.id,
                    },
                  );
                await transactionalEntityManager.save(
                  productDynamicAttributeRelation,
                );
              }
            } else {
              console.warn(
                `Skipping duplicate record for attributeId: ${attr.id}`,
              );
            }
          }
          return savedProduct;
        } catch (error) {
          console.error('新建产品失败', error);
          throw new Error('新建产品失败');
        }
      },
    );
  }

  /**
   * 查询全部产品
   */
  async getProductGroupAll(businessId: number): Promise<any> {
    try {
      const queryBuilder = this.productRepository
        .createQueryBuilder('group')
        .select(['id', 'name']);

      if (businessId !== undefined && businessId !== null) {
        queryBuilder.where('group.business_id = :businessId', { businessId });
      }

      const groups = await queryBuilder.getRawMany();
      return groups;
    } catch (error) {
      Logger.error('查询品类失败，原因：' + error);
    }
  }

  /**
   * 批量删除
   * @param ids id
   * @returns
   */
  async delete(ids: any): Promise<any> {
    Logger.log(`【批量删除产品】请求参数：${JSON.stringify(ids)}`);
    const idList = (Array.isArray(ids) ? ids : [ids])
      .map((id) => Number(id))
      .filter((id) => !isNaN(id));
    if (idList.length === 0) {
      return false;
    }
    try {
      return await this.productRepository.manager.transaction(
        async (transactionalEntityManager) => {
          // 清理商品关联数据
          await transactionalEntityManager.delete(ProductSpecAttrRelationEntity, {
            productId: In(idList),
          });
          await transactionalEntityManager.delete(ProductSpecEntity, {
            productId: In(idList),
          });
          await transactionalEntityManager.delete(ProductGroupRelationEntity, {
            productId: In(idList),
          });
          await transactionalEntityManager.delete(ProductCategoryRelationEntity, {
            productId: In(idList),
          });
          await transactionalEntityManager.delete(ProductDynamicAttributeEntity, {
            productId: In(idList),
          });

          const a = await transactionalEntityManager.delete(ProductEntity, idList);
          Logger.log(`【批量删除产品】删除返回数据：${JSON.stringify(a)}`);
          return a.affected != 0;
        },
      );
    } catch (error) {
      Logger.log(`【批量删除产品】请求失败：${JSON.stringify(error)}`);
      return false;
    }
  }
}
