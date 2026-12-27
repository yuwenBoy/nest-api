import axios from 'axios';

const GAODE_KEY = '8636947b22d1f182f12d6d364cf250cc';

/**
 * 通过高德地理编码把地址文本解析为经纬度（GCJ-02）
 * 解析失败返回 null，不抛异常，避免影响地址保存主流程
 */
export async function geocodeAddress(
  address: string,
  city?: string,
): Promise<{ lat: number; lng: number } | null> {
  const text = (address || '').trim();
  if (!text) return null;
  try {
    const params: any = {
      key: GAODE_KEY,
      address: text,
      output: 'json',
    };
    if (city) params.city = city;
    const resp = await axios.get('https://restapi.amap.com/v3/geocode/geo', {
      params,
      timeout: 5000,
    });
    const data = resp?.data;
    if (data && data.status === '1' && Array.isArray(data.geocodes) && data.geocodes.length) {
      const parts = String(data.geocodes[0].location || '').split(',');
      const lng = Number(parts[0]);
      const lat = Number(parts[1]);
      if (lng && lat) return { lat, lng };
    }
  } catch (e) {
    console.warn('[geocodeAddress] 地址解析失败:', text, (e as any)?.message || e);
  }
  return null;
}

/** 拼接省市区与详细地址为完整地址文本 */
export function buildAddressText(addr: {
  province?: string;
  city?: string;
  area?: string;
  detailAddress?: string;
}): string {
  return [addr.province, addr.city, addr.area, addr.detailAddress]
    .filter(Boolean)
    .join('');
}
