import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, In } from 'typeorm';
import { MessageEntity } from '../../../entities/chat/message.entity';
import { MessageAutoReplyEntity } from '../../../entities/chat/message-auto-reply.entity';
import { MessageClearEntity } from '../../../entities/chat/message-clear.entity';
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

  /** 消息可撤回时限（毫秒）：2 分钟 */
  private readonly recallWindowMs = 2 * 60 * 1000;

  /**
   * 撤回消息：仅发送者本人、且发送时间在 2 分钟内可撤回
   * 撤回后清空内容，保留记录用于展示“消息已撤回”
   */
  async recallMessage(messageId: number, userId: number) {
    const id = Number(messageId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException('消息不存在');
    }
    const message = await this.messageRepository.findOne({ where: { id } });
    if (!message) {
      throw new BadRequestException('消息不存在');
    }
    if (Number(message.senderId) !== Number(userId)) {
      throw new BadRequestException('只能撤回自己发送的消息');
    }
    if (message.messageType === 'auto_reply') {
      throw new BadRequestException('自动回复消息不能撤回');
    }
    if (Number(message.isRecalled) === 1) {
      return { message, originalContent: '', alreadyRecalled: true };
    }
    const createdTime = new Date(message.createdAt).getTime();
    if (!createdTime || Date.now() - createdTime > this.recallWindowMs) {
      throw new BadRequestException('超过2分钟的消息不能撤回');
    }
    const originalContent = message.content;
    const recalledAt = new Date();
    await this.messageRepository.update(id, {
      isRecalled: 1,
      recalledAt,
      content: '',
    });
    return {
      message: { ...message, isRecalled: 1, recalledAt, content: '' },
      originalContent,
      alreadyRecalled: false,
    };
  }

  /**
   * 查询某用户与指定会话对象的清空截止时间（未清空返回 null）
   */
  async getClearedAt(userId: number, peerId: number): Promise<Date | null> {
    const row = await this.dataSource.getRepository(MessageClearEntity).findOne({
      where: { userId: Number(userId), peerId: Number(peerId) },
    });
    return row ? row.clearedAt : null;
  }

  /**
   * 清空某用户与指定会话对象的聊天记录：物理删除双方之间的全部私聊消息（双方同时生效），
   * 并清理历史清空记录，避免残留过滤条件影响后续新消息
   */
  async clearConversation(userId: number, peerId: number): Promise<Date> {
    const uid = Number(userId);
    const pid = Number(peerId);
    if (!Number.isInteger(pid) || pid <= 0 || pid === uid) {
      throw new BadRequestException('会话对象无效');
    }
    const clearedAt = new Date();
    await this.messageRepository
      .createQueryBuilder()
      .delete()
      .from(MessageEntity)
      .where(
        '(sender_id = :uid AND receiver_id = :pid) OR (sender_id = :pid AND receiver_id = :uid)',
        { uid, pid },
      )
      .execute();
    await this.dataSource
      .getRepository(MessageClearEntity)
      .createQueryBuilder()
      .delete()
      .from(MessageClearEntity)
      .where(
        '(user_id = :uid AND peer_id = :pid) OR (user_id = :pid AND peer_id = :uid)',
        { uid, pid },
      )
      .execute();
    return clearedAt;
  }

  /**
   * 平台端：分页查询全平台私聊会话列表（按会话对聚合）
   */
  async getAdminConversationList(params: { keyword?: string; page?: number; pageSize?: number }) {
    const page = Math.max(1, Number(params?.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(params?.pageSize) || 20));
    const keyword = typeof params?.keyword === 'string' ? params.keyword.trim() : '';
    const like = `%${keyword}%`;
    const baseFrom = `
      FROM (
        SELECT
          LEAST(sender_id, receiver_id) AS user_a,
          GREATEST(sender_id, receiver_id) AS user_b,
          COUNT(*) AS message_count,
          MAX(created_at) AS last_time
        FROM message
        WHERE sender_id IS NOT NULL AND receiver_id IS NOT NULL AND sender_id <> receiver_id
          AND (group_id IS NULL OR group_id = 0)
        GROUP BY user_a, user_b
      ) c
      LEFT JOIN t_user ua ON ua.id = c.user_a
      LEFT JOIN t_user ub ON ub.id = c.user_b
    `;
    const whereSql = keyword
      ? `WHERE ua.username LIKE ? OR ua.nick_name LIKE ? OR ua.cname LIKE ? OR ua.phone LIKE ?
              OR ub.username LIKE ? OR ub.nick_name LIKE ? OR ub.cname LIKE ? OR ub.phone LIKE ?`
      : '';
    const whereParams = keyword ? new Array(8).fill(like) : [];

    const countRows = await this.dataSource.query(
      `SELECT COUNT(*) AS total ${baseFrom} ${whereSql}`,
      whereParams,
    );
    const total = Number(countRows?.[0]?.total || 0);

    const rows = await this.dataSource.query(
      `SELECT c.user_a, c.user_b, c.message_count, c.last_time,
         ua.username AS a_username, ua.nick_name AS a_nick_name, ua.cname AS a_cname, ua.phone AS a_phone, ua.user_type AS a_user_type, ua.avatar AS a_avatar,
         ub.username AS b_username, ub.nick_name AS b_nick_name, ub.cname AS b_cname, ub.phone AS b_phone, ub.user_type AS b_user_type, ub.avatar AS b_avatar,
         (SELECT CASE WHEN m2.is_recalled = 1 THEN '消息已撤回' ELSE m2.content END
          FROM message m2
          WHERE (m2.sender_id = c.user_a AND m2.receiver_id = c.user_b)
             OR (m2.sender_id = c.user_b AND m2.receiver_id = c.user_a)
          ORDER BY m2.created_at DESC, m2.id DESC LIMIT 1) AS last_message
       ${baseFrom} ${whereSql}
       ORDER BY c.last_time DESC
       LIMIT ? OFFSET ?`,
      [...whereParams, pageSize, (page - 1) * pageSize],
    );

    const buildUser = (
      id: number,
      username: string,
      nickName: string,
      cname: string,
      phone: string,
      userType: number,
      avatar: string,
    ) => ({
      id: Number(id),
      name: nickName || cname || username || `用户${id}`,
      username: username || '',
      phone: phone || '',
      userType: Number(userType) || 0,
      avatar: avatar || '',
    });

    const list = (rows || []).map((row) => ({
      userA: buildUser(
        row.user_a,
        row.a_username,
        row.a_nick_name,
        row.a_cname,
        row.a_phone,
        row.a_user_type,
        row.a_avatar,
      ),
      userB: buildUser(
        row.user_b,
        row.b_username,
        row.b_nick_name,
        row.b_cname,
        row.b_phone,
        row.b_user_type,
        row.b_avatar,
      ),
      lastMessage: row.last_message || '',
      lastTime: row.last_time,
      messageCount: Number(row.message_count || 0),
    }));

    return { list, total, page, pageSize };
  }

  /**
   * 平台端：分页查询某两个用户之间的私聊消息（按时间倒序，最新在前）
   */
  async getAdminMessageList(userA: number, userB: number, page: number = 1, pageSize: number = 20) {
    const a = Number(userA);
    const b = Number(userB);
    if (!Number.isInteger(a) || a <= 0 || !Number.isInteger(b) || b <= 0 || a === b) {
      throw new BadRequestException('会话参数无效');
    }
    const safePage = Math.max(1, Number(page) || 1);
    const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 20));
    const qb = this.messageRepository
      .createQueryBuilder('message')
      .where(
        '((message.senderId = :a AND message.receiverId = :b) OR (message.senderId = :b AND message.receiverId = :a))',
        { a, b },
      );
    const total = await qb.getCount();
    const messages = await qb
      .orderBy('message.createdAt', 'DESC')
      .addOrderBy('message.id', 'DESC')
      .skip((safePage - 1) * safePageSize)
      .take(safePageSize)
      .getMany();

    const users = await this.dataSource.getRepository(UserEntity).find({
      where: { id: In([a, b]) },
      select: ['id', 'username', 'nick_name', 'cname', 'phone', 'userType', 'avatar'],
    });
    const userMap = new Map(users.map((u) => [Number(u.id), u]));

    const list = messages.map((msg) => {
      const sender = userMap.get(Number(msg.senderId));
      const isRecalled = Number(msg.isRecalled) === 1;
      return {
        id: msg.id,
        senderId: msg.senderId,
        receiverId: msg.receiverId,
        senderName: sender
          ? sender.nick_name || sender.cname || sender.username || `用户${sender.id}`
          : `用户${msg.senderId}`,
        receiverName: (() => {
          const receiver = userMap.get(Number(msg.receiverId));
          return receiver
            ? receiver.nick_name || receiver.cname || receiver.username || `用户${receiver.id}`
            : `用户${msg.receiverId}`;
        })(),
        content: isRecalled ? '' : msg.content,
        isRecalled,
        recalledAt: msg.recalledAt || null,
        messageType: msg.messageType || 'text',
        status: msg.status,
        createdAt: msg.createdAt,
      };
    });

    return {
      list,
      total,
      page: safePage,
      pageSize: safePageSize,
      hasMore: safePage * safePageSize < total,
    };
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
  async getPrivateHistory(userId1: number, userId2: number, page: number = 1, pageSize: number = 20) {
    const take = Math.min(Math.max(Number(pageSize) || 20, 1), 50);
    const skip = (page - 1) * take;

    // 0. 先取当前用户对该会话的清空时间，早于等于该时间的消息不再返回
    const clearedAt = await this.getClearedAt(userId1, userId2);

    // 1. 先查询消息
    const qb = this.messageRepository
      .createQueryBuilder('message')
      .where(
        '((message.senderId = :userId1 AND message.receiverId = :userId2) OR ' +
          '(message.senderId = :userId2 AND message.receiverId = :userId1))',
        { userId1, userId2 },
      );
    if (clearedAt) {
      qb.andWhere('message.createdAt > :clearedAt', { clearedAt });
    }
    const messages = await qb
      .orderBy('message.createdAt', 'DESC')
      .take(take)
      .skip(skip)
      .getMany();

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
          isRecalled: Number(msg.isRecalled) === 1,
          recalledAt: msg.recalledAt || null,
          content: Number(msg.isRecalled) === 1 ? '' : msg.content,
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
