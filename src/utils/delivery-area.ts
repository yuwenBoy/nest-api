import { StoreDeliveryAreaEntity } from '../entities/store/store_deliveryarea.entity';

/** 计算两点球面距离，返回米 */
export function calculateDistance(
  lat1: number | string,
  lng1: number | string,
  lat2: number | string,
  lng2: number | string,
): number {
  const a1 = Number(lat1), o1 = Number(lng1), a2 = Number(lat2), o2 = Number(lng2);
  const rad = (d: number) => (d * Math.PI) / 180;
  const R = 6371; // 地球半径 km
  const dLat = rad(a2 - a1);
  const dLng = rad(o2 - o1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a1)) *
      Math.cos(rad(a2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const s = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return s * R * 1000;
}

/** 射线法判断点是否在多边形内，polygon 为 [[lng,lat],...] */
export function isPointInPolygon(
  lng: number,
  lat: number,
  polygon: number[][],
): boolean {
  if (!polygon || polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0],
      yi = polygon[i][1];
    const xj = polygon[j][0],
      yj = polygon[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** 判断点是否在配送区域内 */
export function isPointInArea(
  lng: number,
  lat: number,
  area: StoreDeliveryAreaEntity,
): { inShape: boolean; distance: number } {
  if (Number(area.shape) === 1) {
    if (area.centerLng && area.centerLat && area.radius) {
      const distance = calculateDistance(
        lat,
        lng,
        Number(area.centerLat),
        Number(area.centerLng),
      );
      return { inShape: distance <= Number(area.radius), distance };
    }
    return { inShape: false, distance: 0 };
  }
  if (Number(area.shape) === 2) {
    if (area.polygonPath) {
      let polygonPath: number[][];
      try {
        polygonPath =
          typeof area.polygonPath === 'string'
            ? JSON.parse(area.polygonPath)
            : (area.polygonPath as any);
      } catch {
        return { inShape: false, distance: 0 };
      }
      return { inShape: isPointInPolygon(lng, lat, polygonPath), distance: 0 };
    }
    return { inShape: false, distance: 0 };
  }
  return { inShape: false, distance: 0 };
}

/** 从门店启用的配送区域中匹配用户坐标，未命中返回 null */
export function matchDeliveryArea(
  areas: StoreDeliveryAreaEntity[],
  lng: number,
  lat: number,
): { area: StoreDeliveryAreaEntity; distance: number } | null {
  for (const area of areas || []) {
    const result = isPointInArea(lng, lat, area);
    if (result.inShape) {
      return { area, distance: result.distance };
    }
  }
  return null;
}
