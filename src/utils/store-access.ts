import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { StoreEntity } from '../entities/store/store.entity';
import { OrderEntity } from '../entities/business/order.entity';

/** userType=1 为平台管理员，其余为商家侧账号 */
export function isPlatformUser(user: any): boolean {
  return Number(user?.userType) === 1;
}

export function toPositiveInt(value: any): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

/**
 * 校验目标门店是否在当前登录用户的可访问范围内。
 * - 平台用户：放行，返回请求中的 storeId（无则返回 null，表示不按门店限制）
 * - 商家用户：必须指定门店且门店属于其 business_id；verifiedStoreId 为已由
 *   AuthStoreFilterGuard 校验过的 X-Store-Id，命中时无需重复查库
 */
export async function assertStoreAccess(
  dataSource: DataSource,
  user: any,
  requestedStoreId: any,
  verifiedStoreId?: any,
): Promise<number | null> {
  if (isPlatformUser(user)) {
    return toPositiveInt(requestedStoreId);
  }
  const target = toPositiveInt(requestedStoreId);
  const trusted = toPositiveInt(verifiedStoreId);
  if (!target) {
    throw new ForbiddenException('无权访问该门店');
  }
  if (trusted && trusted === target) {
    return target;
  }
  const businessId = toPositiveInt(user?.business_id);
  if (!businessId) {
    throw new ForbiddenException('用户商家身份无效');
  }
  const store = await dataSource.getRepository(StoreEntity).findOne({
    where: { id: target },
    select: ['id', 'business_id'],
  });
  if (!store || toPositiveInt(store.business_id) !== businessId) {
    throw new ForbiddenException('无权访问该门店');
  }
  return store.id;
}

/** 请求同时携带 storeId 与资源所属门店时，要求二者一致 */
export function assertSameStore(requestedStoreId: any, resourceStoreId: any): void {
  const requested = toPositiveInt(requestedStoreId);
  const resource = toPositiveInt(resourceStoreId);
  if (requested !== null && resource !== null && requested !== resource) {
    throw new ForbiddenException('操作目标与所选门店不一致');
  }
}

/** 按订单主键读取订单，并校验订单所属门店在当前用户权限范围内 */
export async function assertOrderStoreAccess(
  dataSource: DataSource,
  user: any,
  orderId: any,
  verifiedStoreId?: any,
): Promise<OrderEntity> {
  const id = toPositiveInt(orderId);
  if (!id) {
    throw new NotFoundException('订单不存在');
  }
  const order = await dataSource.getRepository(OrderEntity).findOne({
    where: { id },
    select: ['id', 'storeId'],
  });
  if (!order) {
    throw new NotFoundException('订单不存在');
  }
  await assertStoreAccess(dataSource, user, order.storeId, verifiedStoreId);
  return order;
}
