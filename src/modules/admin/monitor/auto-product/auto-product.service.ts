import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { ProductEntity } from '../../../../entities/product/product.entity';
import { ProductSpecEntity } from '../../../../entities/product/product_spec.entity';
import { ProductCategoryRelationEntity } from '../../../../entities/product/product_category_relation.entity';
import { ProductGroupRelationEntity } from '../../../../entities/product/product_group_relation.entity';
import { ProductSpecAttrRelationEntity } from '../../../../entities/product/product_spec_attr_relation.entity';
import { StoreEntity } from '../../../../entities/store/store.entity';
import {
  ProductAuditStatusEnum,
  ProductSaleStatusEnum,
} from '../../../../enum/business_enum';

export interface PendingProduct {
  key: string;
  storeId: number;
  storeName: string;
  name: string;
  description: string;
  price: string;
  sourceId: number;
  sourceName: string;
  seed: number;
  createdAt: string;
}

export interface AutoProductSettings {
  enabled: boolean;
  runHour: number;
  countPerStore: number;
  storeIds: number[]; // 空数组表示全部门店
  maxProductsPerStore: number;
  lastRunAt: string | null;
  lastResult: string | null;
  lastError: string | null;
  nextRunAt: string | null;
  history: AutoProductHistoryItem[];
  pending: PendingProduct[];
  generatedIds: number[];
}

export interface AutoProductHistoryItem {
  time: string;
  trigger: 'auto' | 'manual' | 'confirm';
  totalCreated: number;
  stores: {
    storeId: number;
    storeName: string;
    created: { id: number; name: string; price: string; sourceId: number }[];
    reason?: string;
  }[];
  error?: string;
}

const DEFAULT_SETTINGS: AutoProductSettings = {
  enabled: false, // 默认关闭定时生成，需手动开启；开启后才会在设定时间执行
  runHour: 4, // 与 03:00 数据库备份错开
  countPerStore: 3,
  storeIds: [],
  maxProductsPerStore: 60,
  lastRunAt: null,
  lastResult: null,
  lastError: null,
  nextRunAt: null,
  history: [],
  pending: [],
  generatedIds: [],
};

/** 微调后缀/前缀，保证复制后的商品名可读且不重复 */
const VARIANT_TAGS = [
  '加量版',
  '超值单人份',
  '招牌升级版',
  '人气热卖',
  '今日特惠',
  '双拼风味',
  '家庭分享装',
  '经典精选',
  '暖心推荐',
  '实惠装',
  '精选加料',
  '招牌双拼',
];

const PRICE_FACTORS = [0.9, 1.0, 1.1, 1.2];

const VARIANT_SUFFIX_RE = new RegExp(
  `（(?:${VARIANT_TAGS.join('|')}|自动新增\\d*)）\\s*$`,
);
const JUNK_NAME_RE = /复制新增|测试|test|自动新增|示例/i;

const MAX_PENDING = 100;
const MAX_GENERATED_IDS = 500;

@Injectable()
export class AutoProductService implements OnModuleInit, OnModuleDestroy {
  private readonly settingsFile: string;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {
    this.settingsFile = join(
      resolve(process.cwd(), 'backup'),
      '.auto-product-settings.json',
    );
  }

  onModuleInit() {
    // 每 30 秒检查一次是否到达自动生成待确认清单的时间
    this.timer = setInterval(() => {
      void this.tick('auto');
    }, 30 * 1000);
    setTimeout(() => void this.tick('auto'), 5000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private assertAdmin(user: any): void {
    if (!user || Number(user.userType) !== 1) {
      throw new ForbiddenException('仅平台管理员可操作商品自动新增');
    }
  }

  private readSettings(): AutoProductSettings {
    let saved: any = {};
    if (existsSync(this.settingsFile)) {
      try {
        saved = JSON.parse(readFileSync(this.settingsFile, 'utf8'));
      } catch {
        saved = {};
      }
    }
    const clamp = (v: any, min: number, max: number, fallback: number) =>
      Number.isFinite(Number(v))
        ? Math.min(max, Math.max(min, Math.floor(Number(v))))
        : fallback;
    return {
      ...DEFAULT_SETTINGS,
      enabled:
        saved.enabled === undefined
          ? DEFAULT_SETTINGS.enabled
          : saved.enabled === true,
      runHour: clamp(saved.runHour, 0, 23, 4),
      countPerStore: clamp(saved.countPerStore, 1, 20, 3),
      maxProductsPerStore: clamp(saved.maxProductsPerStore, 1, 500, 60),
      storeIds: Array.isArray(saved.storeIds)
        ? saved.storeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [],
      lastRunAt: saved.lastRunAt || null,
      lastResult: saved.lastResult || null,
      lastError: saved.lastError || null,
      history: Array.isArray(saved.history) ? saved.history.slice(0, 30) : [],
      pending: Array.isArray(saved.pending)
        ? saved.pending.filter((p: any) => p && p.key && p.storeId)
        : [],
      generatedIds: Array.isArray(saved.generatedIds)
        ? saved.generatedIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [],
    };
  }

  private writeSettings(s: AutoProductSettings): void {
    writeFileSync(this.settingsFile, JSON.stringify(s, null, 2), {
      encoding: 'utf8',
    });
  }

  private computeNextRun(s: AutoProductSettings, now: Date): Date {
    const next = new Date(now);
    next.setHours(s.runHour, 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
    return next;
  }

  private shouldRunAuto(s: AutoProductSettings, now: Date): boolean {
    if (!s.enabled) return false;
    const todayRun = new Date(now);
    todayRun.setHours(s.runHour, 0, 0, 0);
    if (now.getTime() < todayRun.getTime()) return false;
    const last = s.lastRunAt ? new Date(s.lastRunAt) : null;
    return !last || last.getTime() < todayRun.getTime();
  }

  /** 判断是否是自动生成的衍生商品（衍生品不能再作为复制模板） */
  private isGeneratedProduct(
    p: ProductEntity,
    generatedIds: Set<number>,
  ): boolean {
    if (generatedIds.has(Number(p.id))) return true;
    const name = (p.productName || '').trim();
    return JUNK_NAME_RE.test(name) || VARIANT_SUFFIX_RE.test(name);
  }

  private async tick(trigger: 'auto' | 'manual'): Promise<void> {
    if (this.running) return;
    const s = this.readSettings();
    if (trigger === 'auto' && !this.shouldRunAuto(s, new Date())) return;
    this.running = true;
    try {
      const item = await this.generatePendingRound(s, trigger);
      s.lastRunAt = new Date().toISOString();
      s.lastResult = `生成 ${item.totalCreated} 个待确认商品，等待人工确认`;
      s.lastError = null;
      s.history = [item, ...s.history].slice(0, 30);
      this.writeSettings(s);
    } catch (err: any) {
      s.lastRunAt = new Date().toISOString();
      s.lastError = String(err?.message || err).slice(0, 300);
      this.writeSettings(s);
    } finally {
      this.running = false;
    }
  }

  private buildVariantName(
    baseName: string,
    existingNames: Set<string>,
    seed: number,
  ): string {
    const cleanBase = baseName.replace(VARIANT_SUFFIX_RE, '');
    for (let i = 0; i < VARIANT_TAGS.length; i++) {
      const tag = VARIANT_TAGS[(seed + i) % VARIANT_TAGS.length];
      const candidate = `${cleanBase}（${tag}）`;
      if (!existingNames.has(candidate)) return candidate;
    }
    let n = 1;
    while (existingNames.has(`${cleanBase}（自动新增${n}）`)) n++;
    return `${cleanBase}（自动新增${n}）`;
  }

  private adjustPrice(price: any, seed: number): string {
    const base = Number(price);
    if (!Number.isFinite(base) || base <= 0) return '18.80';
    const factor = PRICE_FACTORS[seed % PRICE_FACTORS.length];
    const rounded = Math.round(base * factor * 10) / 10;
    return rounded.toFixed(2);
  }

  /**
   * 生成一批「待确认商品」放入待确认清单（只读商品表，不写入任何商品）
   * 用户确认后才真正创建商品并上架
   */
  private async generatePendingRound(
    s: AutoProductSettings,
    trigger: 'auto' | 'manual',
  ): Promise<AutoProductHistoryItem> {
    const stores = await this.dataSource.getRepository(StoreEntity).find();
    const targetStores = s.storeIds.length
      ? stores.filter((st) => s.storeIds.includes(st.id))
      : stores;
    const daySeed = Math.floor(Date.now() / 86400000);
    const productRepo = this.dataSource.getRepository(ProductEntity);
    const specRepo = this.dataSource.getRepository(ProductSpecEntity);
    const generatedIds = new Set(s.generatedIds.map(Number));
    const result: AutoProductHistoryItem = {
      time: new Date().toISOString(),
      trigger,
      totalCreated: 0,
      stores: [],
    };

    for (const store of targetStores) {
      const storeName = store.storeName || `门店${store.id}`;
      try {
        const existing = await productRepo.find({
          where: { storeId: store.id, status: ProductAuditStatusEnum.SUCCESS },
        });
        const active = existing.filter(
          (p) => Number(p.isActive) === Number(ProductSaleStatusEnum.UPSALE),
        );
        const pendingOfStore = s.pending.filter(
          (p) => Number(p.storeId) === Number(store.id),
        ).length;
        const room = s.maxProductsPerStore - active.length - pendingOfStore;
        if (room <= 0) {
          result.stores.push({
            storeId: store.id,
            storeName,
            created: [],
            reason: `在售 ${active.length} 个 + 待确认 ${pendingOfStore} 个，已达上限 ${s.maxProductsPerStore} 个，跳过`,
          });
          continue;
        }

        // 只从真实原始商品里挑模板，排除所有自动生成的衍生品（避免套娃复制、价格连乘偏移）
        const validSources = active.filter(
          (p) => !this.isGeneratedProduct(p, generatedIds),
        );
        const sources = [...validSources].sort((a, b) => a.id - b.id);
        if (!sources.length) {
          result.stores.push({
            storeId: store.id,
            storeName,
            created: [],
            reason: '门店暂无可作为模板的原始在售商品',
          });
          continue;
        }

        const allNames = new Set<string>(existing.map((p) => p.productName));
        // 待确认清单里的名称也要纳入去重
        s.pending
          .filter((p) => Number(p.storeId) === Number(store.id))
          .forEach((p) => allNames.add(p.name));

        const count = Math.min(s.countPerStore, room, MAX_PENDING - s.pending.length);
        const storeCreated: AutoProductHistoryItem['stores'][0]['created'] = [];

        for (let i = 0; i < count; i++) {
          const source = sources[(daySeed + i) % sources.length];
          const seed = daySeed + source.id + i * 3;
          const name = this.buildVariantName(source.productName, allNames, seed);
          allNames.add(name);

          const sourceSpecs = await specRepo.find({
            where: { productId: source.id },
          });
          const defaultSpec = sourceSpecs[0];
          const price = this.adjustPrice(defaultSpec?.price, seed);
          const tag = name.split('（').pop()?.replace(/）$/, '') || '精选';
          const description = source.description
            ? `${source.description}（${tag}）`
            : '精选原料，现做现卖，欢迎品尝。';

          const pendingItem: PendingProduct = {
            key: `${Date.now()}-${store.id}-${i}-${Math.random().toString(36).slice(2, 7)}`,
            storeId: store.id,
            storeName,
            name,
            description,
            price,
            sourceId: source.id,
            sourceName: source.productName,
            seed,
            createdAt: new Date().toISOString(),
          };
          s.pending.unshift(pendingItem);
          storeCreated.push({
            id: 0,
            name,
            price,
            sourceId: source.id,
          });
        }

        result.totalCreated += storeCreated.length;
        result.stores.push({
          storeId: store.id,
          storeName,
          created: storeCreated,
          reason: storeCreated.length ? undefined : '本次未生成待确认商品',
        });
      } catch (err: any) {
        result.stores.push({
          storeId: store.id,
          storeName,
          created: [],
          reason: String(err?.message || err).slice(0, 200),
        });
      }
    }
    return result;
  }

  /** 将一条待确认商品真正写入商品表（含规格、分类、分组、口味属性） */
  private async insertProductFromPending(
    item: PendingProduct,
  ): Promise<AutoProductHistoryItem['stores'][0]['created'][0]> {
    return await this.dataSource.transaction(async (manager) => {
      const productRepo = manager.getRepository(ProductEntity);
      const specRepo = manager.getRepository(ProductSpecEntity);
      const catRelRepo = manager.getRepository(ProductCategoryRelationEntity);
      const groupRelRepo = manager.getRepository(ProductGroupRelationEntity);
      const attrRelRepo = manager.getRepository(ProductSpecAttrRelationEntity);

      const source = await productRepo.findOne({
        where: { id: item.sourceId },
      });
      if (!source) {
        throw new BadRequestException(`源商品 #${item.sourceId} 已不存在，无法上架`);
      }

      // 上架前再次校验单店上限
      const activeCount = await productRepo.count({
        where: {
          storeId: item.storeId,
          status: ProductAuditStatusEnum.SUCCESS,
          isActive: ProductSaleStatusEnum.UPSALE,
        },
      });
      const settings = this.readSettings();
      if (activeCount >= settings.maxProductsPerStore) {
        throw new BadRequestException(
          `门店「${item.storeName}」在售商品已达上限 ${settings.maxProductsPerStore} 个，无法继续上架`,
        );
      }

      // 同名去重（防止与已上架/手工新建商品重名）
      const sameStore = await productRepo.find({
        where: { storeId: item.storeId },
        select: ['id', 'productName'],
      });
      const names = new Set(sameStore.map((p) => p.productName));
      let finalName = item.name;
      if (names.has(finalName)) {
        const cleanBase = item.name.replace(VARIANT_SUFFIX_RE, '');
        let n = 1;
        while (names.has(`${cleanBase}（自动新增${n}）`)) n++;
        finalName = `${cleanBase}（自动新增${n}）`;
      }

      const newProduct = await productRepo.save(
        productRepo.create({
          productName: finalName,
          description: item.description || '精选原料，现做现卖，欢迎品尝。',
          storeId: item.storeId,
          imageUrl: source.imageUrl || '',
          status: ProductAuditStatusEnum.SUCCESS,
          isActive: ProductSaleStatusEnum.UPSALE,
          categoryId: source.categoryId,
        }),
      );

      const sourceSpecs = await specRepo.find({
        where: { productId: source.id },
      });
      const defaultSpec = sourceSpecs[0];
      const specIdMap = new Map<number, number>();
      for (const sp of sourceSpecs) {
        const newSpec = await specRepo.save(
          specRepo.create({
            productId: newProduct.id,
            barcode: sp.barcode,
            isActive: ProductSaleStatusEnum.UPSALE,
            price:
              sp === defaultSpec
                ? item.price
                : this.adjustPrice(sp.price, item.seed + 1),
            stock: sp.stock > 0 ? sp.stock : 9999,
            weight: sp.weight,
            name: sp.name,
            packingPrice: sp.packingPrice,
            unitInfo: sp.unitInfo,
          }),
        );
        specIdMap.set(sp.id, newSpec.id);
      }

      const catRels = await catRelRepo.find({
        where: { productId: source.id },
      });
      for (const rel of catRels) {
        await catRelRepo.save(
          catRelRepo.create({
            productId: newProduct.id,
            productCategoryId: rel.productCategoryId,
            level: rel.level,
          }),
        );
      }

      const groupRels = await groupRelRepo.find({
        where: { productId: source.id },
      });
      for (const rel of groupRels) {
        await groupRelRepo.save(
          groupRelRepo.create({
            productId: newProduct.id,
            groupId: rel.groupId,
          }),
        );
      }

      const attrRels = await attrRelRepo.find({
        where: { productId: source.id },
      });
      for (const rel of attrRels) {
        await attrRelRepo.save(
          attrRelRepo.create({
            productId: newProduct.id,
            productSpecId: specIdMap.get(rel.productSpecId) || rel.productSpecId,
            attributeOptionJson: rel.attributeOptionJson,
          }),
        );
      }

      return {
        id: newProduct.id,
        name: finalName,
        price: item.price,
        sourceId: source.id,
      };
    });
  }

  /** 获取设置 + 门店列表 + 待确认清单 + 执行记录 */
  async getSettings(user: any) {
    this.assertAdmin(user);
    const s = this.readSettings();
    const stores = await this.dataSource.getRepository(StoreEntity).find();
    const counts = await this.dataSource
      .getRepository(ProductEntity)
      .createQueryBuilder('p')
      .select('p.store_id', 'storeId')
      .addSelect('COUNT(*)', 'count')
      .where('p.status = 1 AND p.is_active = 1')
      .groupBy('p.store_id')
      .getRawMany();
    const countMap = new Map<number, number>(
      counts.map((c) => [Number(c.storeId), Number(c.count)]),
    );
    const sWithNext: AutoProductSettings = {
      ...s,
      nextRunAt: s.enabled ? this.computeNextRun(s, new Date()).toISOString() : null,
    };
    return {
      settings: sWithNext,
      stores: stores.map((st) => ({
        id: st.id,
        storeName: st.storeName,
        productCount: countMap.get(st.id) || 0,
        pendingCount: s.pending.filter((p) => Number(p.storeId) === Number(st.id)).length,
      })),
      pending: s.pending,
      history: s.history,
    };
  }

  /** 保存设置 */
  saveSettings(user: any, body: any) {
    this.assertAdmin(user);
    const s = this.readSettings();
    if (body.enabled !== undefined) s.enabled = body.enabled === true;
    if (body.runHour !== undefined) {
      const h = Number(body.runHour);
      if (!Number.isInteger(h) || h < 0 || h > 23) {
        throw new BadRequestException('执行时间小时需在 0-23 之间');
      }
      s.runHour = h;
    }
    if (body.countPerStore !== undefined) {
      const n = Number(body.countPerStore);
      if (!Number.isInteger(n) || n < 1 || n > 20) {
        throw new BadRequestException('每店每日生成数量需在 1-20 之间');
      }
      s.countPerStore = n;
    }
    if (body.maxProductsPerStore !== undefined) {
      const n = Number(body.maxProductsPerStore);
      if (!Number.isInteger(n) || n < 1 || n > 500) {
        throw new BadRequestException('单店商品上限需在 1-500 之间');
      }
      s.maxProductsPerStore = n;
    }
    if (body.storeIds !== undefined) {
      if (!Array.isArray(body.storeIds)) {
        throw new BadRequestException('门店范围格式不正确');
      }
      s.storeIds = body.storeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    }
    this.writeSettings(s);
    return this.getSettings(user);
  }

  /** 立即生成一批待确认商品（不直接上架） */
  async runOnce(user: any): Promise<AutoProductHistoryItem> {
    this.assertAdmin(user);
    await this.tick('manual');
    const s = this.readSettings();
    return s.history[0] || null;
  }

  /** 修改待确认商品的名称/价格/描述 */
  updatePending(user: any, body: any) {
    this.assertAdmin(user);
    const key = String(body?.key || '');
    if (!key) throw new BadRequestException('缺少待确认商品标识');
    const s = this.readSettings();
    const item = s.pending.find((p) => p.key === key);
    if (!item) throw new NotFoundException('待确认商品不存在或已处理');
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) throw new BadRequestException('商品名称不能为空');
      if (name.length > 100) throw new BadRequestException('商品名称过长');
      item.name = name;
    }
    if (body.price !== undefined) {
      const price = Number(body.price);
      if (!Number.isFinite(price) || price <= 0) {
        throw new BadRequestException('价格需为大于 0 的数字');
      }
      item.price = price.toFixed(2);
    }
    if (body.description !== undefined) {
      item.description = String(body.description).trim();
    }
    this.writeSettings(s);
    return this.getSettings(user);
  }

  /** 确认上架：将指定（或全部）待确认商品写入商品表 */
  async confirmPending(user: any, body: any) {
    this.assertAdmin(user);
    const s = this.readSettings();
    const keys: string[] = Array.isArray(body?.keys)
      ? body.keys.map(String)
      : [];
    const confirmAll = body?.all === true;
    if (body?.key) keys.push(String(body.key));
    const targets = confirmAll
      ? [...s.pending]
      : s.pending.filter((p) => keys.includes(p.key));
    if (!targets.length) {
      throw new BadRequestException('没有可确认的待确认商品');
    }

    // 按创建时间正序处理，保持与生成顺序一致
    targets.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

    const historyItem: AutoProductHistoryItem = {
      time: new Date().toISOString(),
      trigger: 'confirm',
      totalCreated: 0,
      stores: [],
    };
    const storeMap = new Map<number, AutoProductHistoryItem['stores'][0]>();
    const doneKeys = new Set<string>();
    const failedKeys = new Set<string>();

    for (const item of targets) {
      try {
        const created = await this.insertProductFromPending(item);
        doneKeys.add(item.key);
        let st = storeMap.get(item.storeId);
        if (!st) {
          st = {
            storeId: item.storeId,
            storeName: item.storeName,
            created: [],
          };
          storeMap.set(item.storeId, st);
        }
        st.created.push(created);
        historyItem.totalCreated += 1;
        s.generatedIds = [created.id, ...s.generatedIds].slice(0, MAX_GENERATED_IDS);
      } catch (err: any) {
        failedKeys.add(item.key);
        let st = storeMap.get(item.storeId);
        if (!st) {
          st = {
            storeId: item.storeId,
            storeName: item.storeName,
            created: [],
          };
          storeMap.set(item.storeId, st);
        }
        st.reason = `${item.name} 上架失败：${String(err?.message || err).slice(0, 150)}`;
      }
    }

    s.pending = s.pending.filter((p) => !doneKeys.has(p.key));
    if (doneKeys.size) {
      historyItem.stores = Array.from(storeMap.values());
      s.history = [historyItem, ...s.history].slice(0, 30);
      s.lastResult = `确认上架 ${historyItem.totalCreated} 个商品`;
    }
    this.writeSettings(s);
    const result = await this.getSettings(user);
    return {
      ...result,
      confirmed: doneKeys.size,
      failed: failedKeys.size,
    };
  }

  /** 丢弃待确认商品（不写入商品表） */
  async discardPending(user: any, body: any) {
    this.assertAdmin(user);
    const s = this.readSettings();
    const keys: string[] = Array.isArray(body?.keys)
      ? body.keys.map(String)
      : [];
    if (body?.key) keys.push(String(body.key));
    const discardAll = body?.all === true;
    const before = s.pending.length;
    if (discardAll) {
      s.pending = [];
    } else if (keys.length) {
      s.pending = s.pending.filter((p) => !keys.includes(p.key));
    } else {
      throw new BadRequestException('没有可丢弃的待确认商品');
    }
    const removed = before - s.pending.length;
    if (removed > 0) this.writeSettings(s);
    return { ...(await this.getSettings(user)), discarded: removed };
  }
}
