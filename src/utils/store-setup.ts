/**
 * 门店配置完整度判定
 *
 * 口径：门店只有在「基础信息 + 营业时间 + 配送区域 + 在售商品」全部具备时才算配置完成，
 * 只有配置完成的门店才会在顾客端展示、才允许商家端上线。
 * 顾客端列表/详情、商家端上线校验、商家端顶部提示统一复用这里的判定。
 */
export type StoreSetupIssueKey = 'baseInfo' | 'hours' | 'deliveryArea' | 'product';

export interface StoreSetupIssue {
  key: StoreSetupIssueKey;
  label: string;
  tip: string;
}

interface Queryable {
  query: (sql: string, params?: any[]) => Promise<any>;
}

export async function getStoreSetupIssues(
  db: Queryable,
  storeId: number,
): Promise<StoreSetupIssue[]> {
  const issues: StoreSetupIssue[] = [];
  if (!storeId) return issues;

  // 1. 基础信息：名称、地址、联系电话、定位坐标
  const storeRows = await db.query(
    'SELECT store_name, detail_address, contact_info, latitude, longitude FROM store WHERE id = ? LIMIT 1',
    [storeId],
  );
  const store = storeRows?.[0] || {};
  if (
    !store.store_name ||
    !store.detail_address ||
    !store.contact_info ||
    !store.latitude ||
    !store.longitude
  ) {
    issues.push({
      key: 'baseInfo',
      label: '门店基础信息不完整',
      tip: '请补全门店名称、地址、联系电话和定位坐标',
    });
  }

  // 2. 营业时间
  const hoursCount = Number(
    (await db.query('SELECT COUNT(*) AS n FROM store_hours WHERE store_id = ?', [storeId]))?.[0]
      ?.n || 0,
  );
  if (hoursCount === 0) {
    issues.push({
      key: 'hours',
      label: '未设置营业时间',
      tip: '未设置营业时间，顾客端不展示且无法下单',
    });
  }

  // 3. 配送区域（至少一个启用中）
  const areaCount = Number(
    (
      await db.query(
        'SELECT COUNT(*) AS n FROM store_deliveryarea WHERE store_id = ? AND status = 1',
        [storeId],
      )
    )?.[0]?.n || 0,
  );
  if (areaCount === 0) {
    issues.push({
      key: 'deliveryArea',
      label: '未设置配送区域',
      tip: '未设置配送区域，顾客无法判断是否可配送',
    });
  }

  // 4. 在售商品
  const productCount = Number(
    (
      await db.query(
        'SELECT COUNT(*) AS n FROM product WHERE store_id = ? AND is_active = 1',
        [storeId],
      )
    )?.[0]?.n || 0,
  );
  if (productCount === 0) {
    issues.push({
      key: 'product',
      label: '没有在售商品',
      tip: '请先创建并上架商品',
    });
  }

  return issues;
}

export function formatStoreSetupIssues(issues: StoreSetupIssue[]): string {
  return issues.map((i) => i.label).join('、');
}
