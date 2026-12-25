import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn } from 'typeorm';

/**
 * IM 消息自动回复配置
 * business_id 为 NULL 表示全局默认配置；商家/门店可配置专属文案覆盖默认值
 */
@Entity('message_auto_reply')
export class MessageAutoReplyEntity {
  @PrimaryGeneratedColumn({ comment: '主键ID' })
  id: number;

  @Column({ type: 'int', name: 'business_id', nullable: true, comment: '商家ID，NULL表示全局默认配置' })
  businessId: number;

  @Column({ type: 'int', name: 'store_id', nullable: true, comment: '门店ID（预留，NULL表示不限门店）' })
  storeId: number;

  @Column({ type: 'varchar', name: 'trigger_status', length: 20, default: 'offline', comment: '触发状态：offline离线/busy忙碌/close打烊' })
  triggerStatus: string;

  @Column({ type: 'varchar', name: 'content', length: 500, comment: '自动回复内容' })
  content: string;

  @Column({ type: 'int', name: 'cooldown_seconds', default: 300, comment: '同一会话重复触发冷却秒数' })
  cooldownSeconds: number;

  @Column({ type: 'tinyint', name: 'enabled', default: 1, comment: '是否启用 1启用0禁用' })
  enabled: number;

  @Column({ type: 'int', name: 'sort', default: 0, comment: '同条件下优先级，越小越优先' })
  sort: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
