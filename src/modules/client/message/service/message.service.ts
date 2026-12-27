import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, In } from 'typeorm';
import { MessageEntity } from '../../../../entities/chat/message.entity';
import { UserEntity } from '../../../../entities/admin/t_user.entity';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { MessageStatusEnum } from '../../../../enum/chat_enum';

@Injectable()
export class MessageService {
  constructor(
    @InjectRepository(MessageEntity)
    private messageRepository: Repository<MessageEntity>,
    private dataSource: DataSource,
  ) {}

  async getMessageList(userId: number) {
    const queryBuilder = this.messageRepository
      .createQueryBuilder('message')
      .where('message.senderId = :userId OR message.receiverId = :userId', { userId })
      .orderBy('message.createdAt', 'DESC');

    const messages = await queryBuilder.getMany();

    const userIds = new Set<number>();
    messages.forEach(msg => {
      if (msg.senderId !== userId) userIds.add(msg.senderId);
      if (msg.receiverId !== userId) userIds.add(msg.receiverId);
    });

    const users = await this.dataSource.getRepository(UserEntity).find({
      where: { id: In([...userIds]) },
      select: ['id', 'username', 'cname', 'nick_name', 'avatar', 'business_id', 'onlineStatus', 'userType']
    });

    const businessIds = users.filter(u => u.business_id).map(u => u.business_id);
    const stores = businessIds.length > 0
      ? await this.dataSource.getRepository(StoreEntity).find({
          where: { business_id: In(businessIds as number[]) },
          select: ['id', 'storeName', 'business_id']
        })
      : [];
    const storeMap = new Map<number, { id: number; storeName: string }>();
    stores.forEach(store => {
      // 如果有多个门店，优先选择默认门店
      if (!storeMap.has(store.business_id)) {
        storeMap.set(store.business_id, { id: store.id, storeName: store.storeName });
      }
    });

    const userMap = new Map(users.map(u => [u.id, u]));

    const conversationMap = new Map();

    messages.forEach(msg => {
      const otherUserId = msg.senderId === userId ? msg.receiverId : msg.senderId;
      if (!otherUserId) return;
      const user = userMap.get(otherUserId);

      if (!conversationMap.has(otherUserId)) {
        let name = user?.nick_name || user?.cname || user?.username || `用户${otherUserId}`;
        let storeId: number | null = null;
        
        if (user?.business_id) {
          const store = storeMap.get(user.business_id);
          if (store) {
            name = `${store.storeName}`;
            storeId = store.id;
          }
        }

        const rawStatus = user?.onlineStatus;
        const onlineStatus = rawStatus === 'online' || rawStatus === 'busy' ? rawStatus : 'offline';

        conversationMap.set(otherUserId, {
          userId: otherUserId,
          name: name,
          avatar: user?.avatar || '',
          lastMessage: msg.content,
          lastTime: msg.createdAt.getTime(),
          unreadCount: 0,
          isBusiness: !!user?.business_id,
          storeId,
          onlineStatus
        });
      }

      const conversation = conversationMap.get(otherUserId);
      if (msg.receiverId === userId && !msg.readAt) {
        conversation.unreadCount++;
      }
    });

    return Array.from(conversationMap.values()).sort((a, b) => b.lastTime - a.lastTime);
  }

  async getMessageHistory(userId: number, targetUserId: number, orderId?: number, page: number = 1, pageSize: number = 20) {
    const targetId = Number(targetUserId);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      throw new BadRequestException('targetUserId 无效');
    }
    const safePage = Math.max(1, Number(page) || 1);
    const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 20));

    const queryBuilder = this.messageRepository
      .createQueryBuilder('message')
      .where(
        '(message.senderId = :userId AND message.receiverId = :targetUserId) OR ' +
        '(message.senderId = :targetUserId AND message.receiverId = :userId)',
        { userId, targetUserId: targetId }
      );

    // 查询总数
    const totalCount = await queryBuilder.getCount();

    // 倒序查询，获取最新的一页消息
    queryBuilder
      .orderBy('message.createdAt', 'DESC')
      .skip((safePage - 1) * safePageSize)
      .take(safePageSize);

    const messages = await queryBuilder.getMany();

    const userIds = [...new Set(messages.map(m => m.senderId))];
    const users = userIds.length > 0
      ? await this.dataSource.getRepository(UserEntity).find({
          where: { id: In(userIds) },
          select: ['id', 'username', 'cname', 'nick_name', 'avatar']
        })
      : [];

    const userMap = new Map(users.map(u => [u.id, u]));

    // 查询消息指定的门店名称（平台发给商家的门店标签）
    const storeIds = [...new Set(messages.filter(m => m.storeId).map(m => Number(m.storeId)))];
    const stores = storeIds.length > 0
      ? await this.dataSource.getRepository(StoreEntity).find({
          where: { id: In(storeIds) },
          select: ['id', 'storeName']
        })
      : [];
    const storeNameMap = new Map(stores.map(s => [Number(s.id), s.storeName]));

    // 反转为正序（旧→新）方便前端展示
    const list = messages.reverse().map(msg => {
      const messageType = msg.messageType || 'text';
      return {
        id: msg.id,
        senderId: msg.senderId,
        receiverId: msg.receiverId,
        content: msg.content,
        createTime: msg.createdAt.getTime(),
        messageType,
        isAutoReply: messageType === 'auto_reply',
        isRead: !!msg.readAt,
        storeId: msg.storeId || null,
        storeName: msg.storeId ? (storeNameMap.get(Number(msg.storeId)) || '') : '',
        senderName: userMap.get(msg.senderId)?.nick_name || userMap.get(msg.senderId)?.cname || userMap.get(msg.senderId)?.username || '',
        senderAvatar: userMap.get(msg.senderId)?.avatar || ''
      };
    });

    return {
      list,
      hasMore: safePage * safePageSize < totalCount,
      page: safePage,
      total: totalCount
    };
  }

  async sendMessage(messageData: any) {
    const receiverId = Number(messageData?.receiverId);
    const content = typeof messageData?.content === 'string' ? messageData.content.trim() : '';
    if (!Number.isInteger(receiverId) || receiverId <= 0) {
      throw new BadRequestException('接收者不存在');
    }
    if (receiverId === Number(messageData.senderId)) {
      throw new BadRequestException('不能给自己发送消息');
    }
    if (!content) {
      throw new BadRequestException('消息内容不能为空');
    }

    const message = this.messageRepository.create({
      senderId: messageData.senderId,
      receiverId,
      content,
      messageType: messageData.messageType || 'text',
      status: MessageStatusEnum.SENT,
      targetId: receiverId, // 目标ID：对方用户ID
      targetType: 1 // 目标类型：用户类型（1表示用户）
    });

    return await this.messageRepository.save(message);
  }

  async markAsRead(userId: number, targetUserId: number) {
    const targetId = Number(targetUserId);
    if (!Number.isInteger(targetId) || targetId <= 0) return;
    await this.messageRepository
      .createQueryBuilder()
      .update(MessageEntity)
      .set({ 
        readAt: new Date(),
        status: MessageStatusEnum.READ
      })
      .where('receiver_id = :userId', { userId })
      .andWhere('sender_id = :targetUserId', { targetUserId: targetId })
      .andWhere('read_at IS NULL')
      .execute();
  }
}
