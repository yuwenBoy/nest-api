import { Entity, Column } from 'typeorm';
import { BusinessBaseEntity } from '../common/base.entity';
import { MessageStatusEnum } from '../../enum/chat_enum';
import { Transform, TransformFnParams } from 'class-transformer';
import { formatTime } from '../../utils/date';
import { UserTypeEnum } from '../../enum/admin_enum';
@Entity('message')
export class MessageEntity extends BusinessBaseEntity{
   
  @Column({ name: 'sender_id',comment:'发送者ID', nullable: true })
  senderId: number;

  @Column({ name: 'receiver_id',comment:'接收者ID', nullable: true })
  receiverId: number;

  @Column({ name: 'group_id',comment:'群组ID', nullable: true })
  groupId: number;

  @Column({ type: 'text' ,comment:'消息内容'})
  content: string;

  @Column({ name: 'message_type', comment:'消息类型', default: 'text' })
  messageType: string
 
  @Column({type:'enum',default:UserTypeEnum.SYSTEMUSER,enum:UserTypeEnum, name: 'target_type',comment:'目标类型'})
  targetType: number // ✅ 目标类型
  @Column({ name: 'target_id',comment:'目标ID', nullable: true })

  targetId: number;

  @Column({ name: 'store_id', comment: '目标门店ID', nullable: true })
  storeId: number; // ✅ 平台发消息时指定的门店ID（可为空）

  @Column({
    name: 'status',
    enum: MessageStatusEnum,
    default: MessageStatusEnum.PENDING
  })
  status: MessageStatusEnum; // ✅ 消息状态

  @Column({ name: 'is_recalled', type: 'tinyint', width: 1, default: 0, comment: '是否已撤回：0否 1是' })
  isRecalled: number;

  @Column({ name: 'recalled_at', type: 'datetime', nullable: true, comment: '撤回时间' })
  recalledAt: Date;

  @Transform((row: TransformFnParams) => {
    if (!row.value) return null;
    let timestamp: any = new Date(row.value);
    return formatTime(timestamp / 1000);
  })
  @Column({ type: 'timestamp', name: 'read_at', nullable: true, comment: '读取时间' })
  readAt: Date;
}
