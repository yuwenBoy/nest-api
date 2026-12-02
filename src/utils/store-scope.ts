export interface StoreScope {
  isPlatform: boolean;
  storeId: number | null;
}

function normalizeId(value: any): number | null {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/**
 * 门店数据范围：平台端(userType=1)不绑定门店，商家端只能取请求头上的门店。
 * 请求参数里的 storeId 只对平台端生效，商家传入的一律忽略。
 */
export function resolveStoreScope(req: any): StoreScope {
  const isPlatform = Number(req?.user?.userType) === 1;
  if (isPlatform) {
    return { isPlatform: true, storeId: null };
  }
  return { isPlatform: false, storeId: normalizeId(req?.currentStoreId) };
}

export function toId(value: any): number | null {
  return normalizeId(value);
}
