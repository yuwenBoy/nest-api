import { Column, Entity } from 'typeorm';
import { BusinessBaseEntity } from '../common/base.entity';

/**
 * 商家配送区域表
 * 支持圆形（中心点+半径）和多边形（顶点列表）两种范围
 * @createTime: 2025-2-21 15:45:22
 * @Author: zhao.jian
 */
@Entity('store_deliveryarea')
export class StoreDeliveryAreaEntity extends BusinessBaseEntity {
  @Column({ type: 'int', name: 'store_id', comment: '门店ID' })
  storeId: number;

  @Column({ type: 'varchar', name: 'area_name', length: 50, comment: '配送区域名称（如：市中心、3公里内）' })
  areaName: string;

  @Column({
    type: 'tinyint',
    name: 'shape',
    comment: '范围类型：1=圆形，2=多边形',
    default: 1,
  })
  shape: number;

  @Column({ type: 'int', name: 'radius', nullable: true, comment: '配送半径（米），shape=1时使用' })
  radius: number;

  @Column({ type: 'double', name: 'center_lng', nullable: true, comment: '中心点经度' })
  centerLng: number;

  @Column({ type: 'double', name: 'center_lat', nullable: true, comment: '中心点纬度' })
  centerLat: number;

  @Column({
    type: 'text',
    name: 'polygon_path',
    nullable: true,
    comment: '多边形顶点JSON：[[lng,lat],...]',
  })
  polygonPath: string;

  @Column({ type: 'double', name: 'delivery_fee', default: 0, comment: '配送费（元）' })
  deliveryFee: number;

  @Column({ type: 'double', name: 'min_order_amount', default: 0, comment: '起送价（元）' })
  minOrderAmount: number;

  @Column({ type: 'int', name: 'estimated_time', nullable: true, comment: '预计送达时间（分钟）' })
  estimatedTime: number;

  @Column({
    type: 'tinyint',
    name: 'status',
    comment: '状态：0=禁用，1=启用',
    default: 1,
  })
  status: number;

  @Column({ type: 'varchar', name: 'remark', length: 100, nullable: true, comment: '备注' })
  remark: string;
}
