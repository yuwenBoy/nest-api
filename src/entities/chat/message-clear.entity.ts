import { Entity, Column, PrimaryGeneratedColumn } from 'typeorm';

/**
 * 聊天记录清空记录（按用户维度）
 * 仅记录某用户与某个会话对象清空记录的截止时间，
 * 查询历史/会话列表时过滤 created_at <= cleared_at 的消息，不物理删除消息。
 */
@Entity('message_clear')
export class MessageClearEntity {
  @PrimaryGeneratedColumn({ comment: '主键ID' })
  id: number;

  @Column({ name: 'user_id', comment: '执行清空的用户ID' })
  userId: number;

  @Column({ name: 'peer_id', comment: '会话对方用户ID' })
  peerId: number;

  @Column({ name: 'cleared_at', type: 'datetime', comment: '清空时间' })
  clearedAt: Date;
}
