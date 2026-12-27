import { Connection, DataSource } from 'typeorm';

/**
 * 门店营业状态统一口径（顾客端列表 / 详情 / 下单校验共用）
 *
 * 规则：
 * 1. 特殊营业时间（store_special_hours）优先级最高；
 * 2. 否则按常规营业时间（store_hours）判断今日时段；
 * 3. 完全未配置营业时间 => 不可下单，状态「未设置营业时间」，提示商家先设置。
 */
export interface StoreOpenStatus {
  isOpen: boolean;
  status: string;
  type: 'special' | 'regular' | 'none';
  businessHours: any[] | null;
  tip?: string;
  specialHours?: any;
}

export function timeToMinutes(value: string | null | undefined): number {
  const parts = String(value || '').split(':').map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) {
    return 0;
  }
  return parts[0] * 60 + parts[1];
}

function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isWithinSlot(nowMinutes: number, start: string, end: string): boolean {
  const startMinutes = timeToMinutes(start);
  const endMinutes = timeToMinutes(end);
  if (endMinutes < startMinutes) {
    return nowMinutes >= startMinutes || nowMinutes <= endMinutes;
  }
  return nowMinutes >= startMinutes && nowMinutes <= endMinutes;
}

export async function resolveStoreOpenStatus(
  dataSource: DataSource | Connection,
  storeId: number,
  now: Date = new Date(),
): Promise<StoreOpenStatus> {
  const dateStr = formatDate(now);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  // 1. 今日特殊营业时间
  const specialRows = await dataSource
    .createQueryBuilder()
    .select('s')
    .from('store_special_hours', 's')
    .where('s.store_id = :storeId', { storeId })
    .andWhere('s.special_date = :dateStr', { dateStr })
    .getRawMany();

  const special = specialRows && specialRows[0];
  if (special) {
    const specialType = Number(special.type ?? special.s_type);
    if (specialType === 1) {
      return {
        isOpen: false,
        status: '今日休息',
        type: 'special',
        businessHours: null,
        specialHours: special.business_hours ?? special.s_business_hours ?? null,
      };
    }
    if (specialType === 2) {
      let businessHours: any[] = [];
      const raw = special.business_hours ?? special.s_business_hours;
      if (raw) {
        try {
          businessHours = typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch {
          businessHours = [];
        }
      }
      if (!Array.isArray(businessHours)) businessHours = [];
      const isOpenNow = businessHours.some((h) =>
        isWithinSlot(nowMinutes, h.startTime, h.endTime),
      );
      return {
        isOpen: isOpenNow,
        status: isOpenNow ? '营业中' : '休息中',
        type: 'special',
        businessHours,
      };
    }
  }

  // 2. 常规周营业时间
  const jsDay = now.getDay();
  const dayOfWeek = jsDay === 0 ? 7 : jsDay;
  const todayRaw = await dataSource
    .createQueryBuilder()
    .select('h')
    .from('store_hours', 'h')
    .where('h.store_id = :storeId', { storeId })
    .andWhere('h.day_of_week IN (:...days)', {
      days: dayOfWeek === 7 ? [0, 7] : [dayOfWeek],
    })
    .getRawMany();

  if (todayRaw && todayRaw.length > 0) {
    const h = todayRaw[0];
    const startTime = String(h.start_time ?? h.h_start_time ?? '').slice(0, 5);
    const endTime = String(h.end_time ?? h.h_end_time ?? '').slice(0, 5);
    const isOpen = isWithinSlot(nowMinutes, startTime, endTime);
    return {
      isOpen,
      status: isOpen ? '营业中' : '已打烊',
      type: 'regular',
      businessHours: [{ startTime, endTime }],
    };
  }

  // 3. 今天没排班：区分「配置了其他星期」与「完全未配置」
  const totalHours = await dataSource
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

  // 4. 未设置任何营业时间：不可下单，提示商家先设置
  return {
    isOpen: false,
    status: '未设置营业时间',
    type: 'none',
    businessHours: null,
    tip: '门店暂未设置营业时间，暂不可下单，请联系商家先设置营业时间',
  };
}
