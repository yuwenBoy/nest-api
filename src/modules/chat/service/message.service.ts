import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, In } from 'typeorm';
import { MessageEntity } from '../../../entities/chat/message.entity';
import { MessageAutoReplyEntity } from '../../../entities/chat/message-auto-reply.entity';
import { UserEntity } from '../../../entities/admin/t_user.entity';
import { StoreEntity } from '../../../entities/store/store.entity';
import { MessageStatusEnum } from '../../../enum/chat_enum';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class MessageService {
  constructor(
    private readonly config:ConfigService,  
    @InjectRepository(MessageEntity)
    private messageRepository: Repository<MessageEntity>,
    @InjectRepository(MessageAutoReplyEntity)
    private autoReplyRepository: Repository<MessageAutoReplyEntity>,
    private dataSource: DataSource, // ✅ 用于复杂查询
  ) {}

  // 创建消息
  async create(messageData: Partial<MessageEntity>): Promise<MessageEntity> {
    messageData.targetId = messageData.targetId || 0; // 防止前端传null
    const message = this.messageRepository.create(messageData);
    return await this.messageRepository.save(message);
  }

  /**
   * 标记消息为已读（根据消息ID列表，仅允许接收者标记发给自己的消息）
   * @param messageIds 消息ID列表
   * @param userId 当前操作用户ID（接收者）
   */
  async markAsReadByMessageIds(messageIds: number[], userId?: number): Promise<void> {
    if (!messageIds || messageIds.length === 0) return;
    const qb = this.messageRepository
      .createQueryBuilder()
      .update(MessageEntity)
      .set({ 
        readAt: new Date(),
        status: MessageStatusEnum.READ
      })
      .where('id IN (:...messageIds)', { messageIds })
      .andWhere('read_at IS NULL');
    if (userId) {
      qb.andWhere('receiver_id = :userId', { userId });
    }
    await qb.execute();
  }

  /**
   * 查询自动回复配置：优先商家专属配置，其次全局默认配置
   * @param businessId 商家ID
   * @param triggerStatus 触发状态 offline / busy
   */
  async getAutoReplyConfig(
    businessId: number | null,
    triggerStatus: string,
  ): Promise<MessageAutoReplyEntity | null> {
    if (businessId) {
      const businessConfig = await this.autoReplyRepository.findOne({
        where: { businessId, triggerStatus, enabled: 1 },
        order: { sort: 'ASC', id: 'ASC' },
      });
      if (businessConfig) return businessConfig;
    }
    return await this.autoReplyRepository.findOne({
      where: { businessId: null as any, triggerStatus, enabled: 1 },
      order: { sort: 'ASC', id: 'ASC' },
    });
  }

  /**
   * 获取商家自动回复配置（busy / offline / close）
   */
  async getBusinessAutoReplyConfigs(
    businessId: number,
  ): Promise<{ busy?: string; offline?: string; close?: string }> {
    const result: { busy?: string; offline?: string; close?: string } = {};
    const list = await this.autoReplyRepository.find({
      where: { businessId, enabled: 1 },
      order: { sort: 'ASC', id: 'ASC' },
    });
    for (const item of list) {
      const key = item.triggerStatus as 'busy' | 'offline' | 'close';
      if ((key === 'busy' || key === 'offline' || key === 'close') && !result[key]) {
        result[key] = item.content;
      }
    }
    return result;
  }

  /**
   * 保存商家自动回复配置（仅更新传入的触发类型）
   */
  async saveBusinessAutoReplyConfig(
    businessId: number,
    payload: { busy?: string; offline?: string; close?: string },
  ): Promise<void> {
    const allowed: Array<'busy' | 'offline' | 'close'> = ['busy', 'offline', 'close'];
    for (const triggerStatus of allowed) {
      const raw = payload ? payload[triggerStatus] : undefined;
      if (typeof raw !== 'string') continue;
      const content = raw.trim();
      if (!content) continue;
      if (content.length > 500) {
        throw new BadRequestException('自动回复内容不能超过500个字符');
      }
      const existing = await this.autoReplyRepository.findOne({
        where: { businessId, triggerStatus },
        order: { id: 'ASC' },
      });
      if (existing) {
        await this.autoReplyRepository.update(existing.id, { content, enabled: 1 });
      } else {
        await this.autoReplyRepository.save(
          this.autoReplyRepository.create({
            businessId,
            storeId: null as any,
            triggerStatus,
            content,
            cooldownSeconds: 300,
            enabled: 1,
            sort: 0,
          }),
        );
      }
    }
  }

  /**
   * 标记整个会话的消息为已读（根据目标ID和类型）
   * @param userId 当前用户ID（接收者）
   * @param targetId 目标ID（发送者）
   * @param targetType 目标类型
   */
  async markConversationRead(userId: number, targetId: number, targetType: number): Promise<void> {
    console.log(`🔹 标记会话已读: userId=${userId}, targetId=${targetId}, targetType=${targetType}`);
    await this.messageRepository
      .createQueryBuilder()
      .update(MessageEntity)
      .set({ 
        readAt: new Date(),
        status: MessageStatusEnum.READ // 更新为已读状态
      })
      .where('receiver_id = :userId', { userId })
      .andWhere('sender_id = :targetId', { targetId })
      .andWhere('read_at IS NULL')
      .execute();
  }
  /**
   * 获取私聊历史（包含用户名）
   */
  async getPrivateHistory(userId1: number, userId2: number, page: number = 1) {
    console.log(
      `🔍 查询私聊历史: userId1=${userId1}, userId2=${userId2}, page=${page}`,
    );

    const take = 20;
    const skip = (page - 1) * take;

    // 1. 先查询消息
    const messages = await this.messageRepository.find({
      where: [
        { senderId: userId1, receiverId: userId2 },
        { senderId: userId2, receiverId: userId1 },
      ],
      order: { createdAt: 'DESC' },
      take,
      skip,
    });

    console.log(`📦 查询结果: 找到 ${messages.length} 条消息`);

    // 2. 如果消息为空，直接返回空数组
    if (messages.length === 0) {
      console.warn('⚠️ 没有找到任何消息，返回空数组');
      return [];
    }

    // 3. 提取所有发送者ID（去重）
    const userIds = [...new Set(messages.map((m) => m.senderId))];
    console.log(`👥 提取的发送者ID:`, userIds);

    // 4. 查询用户信息
    const users = await this.dataSource.getRepository(UserEntity).find({
      where: { id: In(userIds) },
      select: ['id', 'username', 'avatar', 'cname', 'nick_name', 'phone', 'userType'], // 只选择需要的字段
    });

    const userMap = new Map(users.map((u) => [u.id, u]));

    // 查询消息指定的门店名称（平台发给商家的门店标签）
    const storeIds = [...new Set(messages.filter((m) => m.storeId).map((m) => Number(m.storeId)))];
    const stores = storeIds.length > 0
      ? await this.dataSource.getRepository(StoreEntity).find({
          where: { id: In(storeIds) },
          select: ['id', 'storeName'],
        })
      : [];
    const storeMap = new Map(stores.map((s) => [Number(s.id), s.storeName]));

    // 5. 组合结果
    const result = messages
      .map((msg) => {
        const sender = userMap.get(msg.senderId);
        let senderUsername: string;
        
        if (!sender) {
          senderUsername = `用户${msg.senderId}`;
        } else if (sender.userType === 3) {
          // 用户类型为3（顾客）：优先显示昵称，兜底"用户+手机号后四位"
          const phone = sender.phone || '';
          const phoneSuffix = phone.length >= 4 ? phone.slice(-4) : phone;
          senderUsername = sender.nick_name || `用户${phoneSuffix}`;
        } else if (sender.userType === 4) {
          // 用户类型为4（骑士）：显示"骑士+name"
          senderUsername = `骑士${sender.cname || sender.username || msg.senderId}`;
        } else {
          senderUsername = sender.username || `用户${msg.senderId}`;
        }
        
        return {
          ...msg,
          senderUsername,
          senderCname: sender?.nick_name || sender?.cname,
          senderNickName: sender?.nick_name || '',
          senderAvatar: sender?.avatar || '',
          storeId: msg.storeId || null,
          storeName: msg.storeId ? (storeMap.get(Number(msg.storeId)) || '') : '',
          isRead: msg.readAt !== null && msg.readAt !== undefined,
        };
      })
      .reverse();
    return result;
  }

  /**
   * 获取群聊历史（包含用户名）
   */
  async getGroupHistory(groupId: number, page: number = 1) {
    const take = 20;
    const skip = (page - 1) * take;

    const messages = await this.dataSource
      .getRepository(MessageEntity)
      .createQueryBuilder('message')
      .where('message.groupId = :groupId', { groupId })
      .orderBy('message.createdAt', 'DESC')
      .take(take)
      .skip(skip)
      .getMany();

    // ✅ 获取用户信息
    const userIds = [...new Set(messages.map((m) => m.senderId))];
    // 4. 查询用户信息
    const users = await this.dataSource.getRepository(UserEntity).find({
      where: { id: In(userIds) },
      select: ['id', 'username', 'avatar', 'cname', 'nick_name'], // 只选择需要的字段
    });

    const userMap = new Map(users.map((u) => [u.id, u]));

    return messages
      .map((msg) => ({
        ...msg,
        senderUsername:
          userMap.get(msg.senderId)?.nick_name ||
          userMap.get(msg.senderId)?.cname ||
          userMap.get(msg.senderId)?.username ||
          `用户${msg.senderId}`,
        isRead: msg.readAt !== null && msg.readAt !== undefined, // ✅ 添加 isRead 字段
      }))
      .reverse();
  }

  //   // 标记消息为已读
  //   async markAsRead(messageIds: number[]) {
  //     await this.messageRepository.update(messageIds, { isRead: 1 });
  //   }

  /**
   * ✅ 更新消息状态
   * @param messageIds 要更新的消息ID列表
   * @param status 目标状态
   * @param userId 当前操作用户ID
   * @param isSender 是否为发送方（true=发送方更新自己消息状态，false=接收方标记已读）
   * 
   * 逻辑说明：
   * - 当接收方标记已读时（isSender=false），需要更新的消息是"别人发给我的消息"
   *   即：receiverId = userId（当前用户是接收者）
   * - 当发送方更新状态时（isSender=true），需要更新的消息是"我发出的消息"
   *   即：senderId = userId（当前用户是发送者）
   */
  async updateStatus(
    messageIds: number[],
    status: MessageStatusEnum,
    userId: number,
    isSender: boolean,
  ): Promise<void> {
    const updateData: any = { status };

    if (status === MessageStatusEnum.READ) {
      updateData.readAt = new Date();
    }

    // 接收方标记已读：更新的是别人发给我的消息
    // 发送方更新状态：更新的是我发出的消息
    const whereCondition = isSender
      ? { id: In(messageIds), senderId: userId }
      : { id: In(messageIds), receiverId: userId };
      
    await this.messageRepository.update(whereCondition, updateData);
  }

  /**
   * ✅ 获取消息状态（用于前端显示）
   */
  async getMessageStatus(messageId: number): Promise<MessageStatusEnum> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
      select: ['status'],
    });
    return message?.status || MessageStatusEnum.SENT;
  }

  /**
   * ✅ 获取会话中消息的状态统计
   */
  async getStatusStats(
    chatType: 'private' | 'group',
    chatId: number,
    userId: number,
  ) {
    const qb = this.messageRepository.createQueryBuilder('message');

    if (chatType === 'private') {
      qb.where(
        '(message.senderId = :userId AND message.receiverId = :chatId) OR ' +
          '(message.senderId = :chatId AND message.receiverId = :userId)',
        { userId, chatId },
      );
    } else {
      qb.where('message.groupId = :groupId', { groupId: chatId });
    }

    const stats = await qb
      .select('message.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .groupBy('message.status')
      .getRawMany();

    return stats.reduce((acc, item) => {
      acc[item.status] = parseInt(item.count);
      return acc;
    }, {});
  }

  /**
   * ✅ 根据ID获取单条消息（包含关联关系）
   * @param id 消息ID
   * @returns Message | null
   */
  async getMessageById(id: number): Promise<MessageEntity | null> {
    return await this.messageRepository.findOne({
      where: { id },
    //   relations: ['sender'], // 如果有User关联关系
    });
  }

  /**
   * 获取未读消息列表
   * @param userId 当前用户ID（接收者）
   * @param senderId 发送者ID
   * @returns 未读消息列表
   */
  async getUnreadMessages(userId: number, senderId: number): Promise<MessageEntity[]> {
    return await this.messageRepository.find({
      where: {
        receiverId: userId,
        senderId: senderId,
        readAt: null,
      },
    });
  }
}
