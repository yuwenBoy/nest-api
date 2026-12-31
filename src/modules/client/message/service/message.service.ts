import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, In } from 'typeorm';
import { MessageEntity } from '../../../../entities/chat/message.entity';
import { MessageClearEntity } from '../../../../entities/chat/message-clear.entity';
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

    // 当前用户各会话的清空时间，早于等于该时间的消息不再参与会话聚合
    const clearRows = await this.dataSource.getRepository(MessageClearEntity).find({
      where: { userId },
    });
    const clearedMap = new Map<number, number>();
    clearRows.forEach(row => {
      clearedMap.set(Number(row.peerId), new Date(row.clearedAt).getTime());
    });
    const visibleMessages = messages.filter(msg => {
      const otherUserId = msg.senderId === userId ? msg.receiverId : msg.senderId;
      if (!otherUserId) return false;
      const clearedAt = clearedMap.get(Number(otherUserId));
      if (clearedAt === undefined) return true;
      return new Date(msg.createdAt).getTime() > clearedAt;
    });

    const userIds = new Set<number>();
    visibleMessages.forEach(msg => {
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

    visibleMessages.forEach(msg => {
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
          lastMessage: Number(msg.isRecalled) === 1 ? '消息已撤回' : msg.content,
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

    // 当前用户对该会话执行过清空时，只返回清空之后的消息
    const clearedAt = await this.getClearedAt(userId, targetId);
    if (clearedAt) {
      queryBuilder.andWhere('message.createdAt > :clearedAt', { clearedAt });
    }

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
      const isRecalled = Number(msg.isRecalled) === 1;
      return {
        id: msg.id,
        senderId: msg.senderId,
        receiverId: msg.receiverId,
        content: isRecalled ? '' : msg.content,
        createTime: msg.createdAt.getTime(),
        messageType,
        isRecalled,
        recalledAt: msg.recalledAt || null,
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

  /**
   * 查询当前用户对指定会话对象的清空截止时间（未清空返回 null）
   */
  async getClearedAt(userId: number, peerId: number): Promise<Date | null> {
    const row = await this.dataSource.getRepository(MessageClearEntity).findOne({
      where: { userId: Number(userId), peerId: Number(peerId) },
    });
    return row ? row.clearedAt : null;
  }

  /**
   * 清空当前用户与指定会话对象的聊天记录：物理删除双方之间的全部私聊消息（双方同时生效）
   */
  async clearConversation(userId: number, targetUserId: number): Promise<Date> {
    const uid = Number(userId);
    const targetId = Number(targetUserId);
    if (!Number.isInteger(targetId) || targetId <= 0 || targetId === uid) {
      throw new BadRequestException('会话对象无效');
    }
    const clearedAt = new Date();
    await this.messageRepository
      .createQueryBuilder()
      .delete()
      .from(MessageEntity)
      .where(
        '(sender_id = :uid AND receiver_id = :targetId) OR (sender_id = :targetId AND receiver_id = :uid)',
        { uid, targetId },
      )
      .execute();
    await this.dataSource
      .getRepository(MessageClearEntity)
      .createQueryBuilder()
      .delete()
      .from(MessageClearEntity)
      .where(
        '(user_id = :uid AND peer_id = :targetId) OR (user_id = :targetId AND peer_id = :uid)',
        { uid, targetId },
      )
      .execute();
    return clearedAt;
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
