import { Column, Entity } from 'typeorm';
import { BusinessBaseEntity } from '../common/base.entity';

/**
 * 特殊营业时间表（节假日等）
 * 优先级高于常规周营业时间（store_hours）
 * @createTime: 2026-08-14
 */
@Entity('store_special_hours')
export class StoreSpecialHoursEntity extends BusinessBaseEntity {
  @Column({ type: 'int', name: 'store_id', comment: '门店ID' })
  storeId: number;

  @Column({ type: 'date', name: 'special_date', comment: '特殊日期' })
  specialDate: string;

  @Column({
    type: 'tinyint',
    name: 'type',
    comment: '类型：1=全天休息，2=特殊营业时段',
    default: 2,
  })
  type: number;

  @Column({
    type: 'varchar',
    name: 'business_hours',
    length: 500,
    nullable: true,
    comment: '营业时段JSON：[{startTime:"09:00",endTime:"22:00"}]',
  })
  businessHours: string;

  @Column({
    type: 'varchar',
    name: 'remark',
    length: 100,
    nullable: true,
    comment: '备注',
  })
  remark: string;
}
