import { AuthService } from './../modules/admin/system/service/auth.service';
import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { BadRequestException, Logger, OnModuleInit } from '@nestjs/common';
import { MessageService } from '../modules/chat/service/message.service';
import { UserEntity } from '../entities/admin/t_user.entity';
import { StoreEntity } from '../entities/store/store.entity';
import { MessageEntity } from '../entities/chat/message.entity';
import { DataSource, In } from 'typeorm';
import { MessageStatusEnum } from '../enum/chat_enum';
import { UserTypeEnum } from '../enum/admin_enum';
import { StoreStatusEnum } from '../enum/business_enum';
import { getClientIp, getIpLocation } from '../utils/index';

// 用户状态枚举
export enum UserStatusEnum {
  ONLINE = 'online', // 在线
  BUSY = 'busy', // 忙碌
  OFFLINE = 'offline', // 关闭/离线
}

/**
 * WebSocket 聊天模块
 */
@WebSocketGateway({
  namespace: '/chat', // 命名空间必须与前端一致
  path: '/socket.io',
  cors: {
    origin: '*', // Vue 开发服务器地址
    credentials: true,
  },
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit {
  @WebSocketServer()
  server: Server;

  private logger: Logger = new Logger('ChatGateway');

  // 自动回复冷却记录：key = `${接收方(商家)}:${发送方(顾客)}`，value = 上次自动回复时间戳
  private autoReplyCooldown: Map<string, number> = new Map();

  // 在线用户状态管理: key = userId, value = { socketId(主连接), socketIds(全部连接), status, ... }
  // 保留 socketId 字段以兼容 operation-log 在线用户列表/强制下线逻辑
  public static onlineUsers: Map<
    number,
    {
      socketId: string;
      socketIds: Set<string>;
      status: UserStatusEnum;
      ip: string;
      username: string;
      cname: string;
      location: string;
      browser: string;
      os: string;
      loginTime: Date;
      lastActiveTime: Date;
    }
  > = new Map();

  constructor(
    private messageService: MessageService,
    private AuthService: AuthService,
    private dataSource: DataSource, // ✅ 用于复杂查询
  ) {}

  /**
   * 服务启动时将所有用户在线状态重置为离线，避免历史脏数据
   */
  async onModuleInit() {
    try {
      await this.dataSource
        .getRepository(UserEntity)
        .createQueryBuilder()
        .update(UserEntity)
        .set({ onlineStatus: UserStatusEnum.OFFLINE })
        .where('online_status != :offline', { offline: UserStatusEnum.OFFLINE })
        .execute();
    } catch (error) {
      this.logger.error(`初始化在线状态失败: ${error.message}`);
    }
  }
  /**
   *
   * @param client 客户端连接
   * @returns
   */
  async handleConnection(client: Socket) {
    try {
      this.logger.log('🔌 客户端连接:', client.id);

      // 1. 验证 token
      const token = client.handshake.auth?.token;

      if (!token) {
        this.logger.error('WebSocket 未提供认证token!');
        client.emit('error', { message: '未提供认证token' });
        client.disconnect(true);
        return;
      }
      let userInfo;
      try {
        // 先尝试用管理员token验证
        userInfo = this.AuthService.verifyToken(token);

        // 如果管理员验证失败，尝试用客户端token验证
        if (!userInfo) {
          this.logger.log('管理员Token验证失败，尝试客户端Token验证...');
          userInfo = this.AuthService.verifyClientToken(token);
        }
      } catch (error) {
        this.logger.error('WebSocket 认证失败:', error.message);
        client.emit('error', { message: 'WebSocket 认证失败' });
        client.disconnect(true);
        return;
      }

      // 检查用户信息（支持 id 和 userId 两种字段名）
      const userId = userInfo?.id || userInfo?.userId;
      if (!userInfo || !userId) {
        this.logger.error('用户信息为空或缺少ID');
        client.emit('error', { message: '用户信息无效' });
        client.disconnect(true);
        return;
      }
      const numericUserId = Number(userId);

      // 3. 解析浏览器 + 操作系统
      const UAParserModule = require('ua-parser-js');
      const ua = new UAParserModule(client.handshake.headers['user-agent']);
      const browser = ua.getBrowser().name || '未知浏览器';
      const os = ua.getOS().name || '未知系统';

      // 4. 获取真实IP
      const ip = getClientIp(client);

      // 5. 获取IP所在城市（登录地点）
      const location = await getIpLocation(ip);

      // 加入用户房间（同一用户多端连接都在同一个房间）
      const roomName = `user_${numericUserId}`;
      await client.join(roomName);
      client.data.userId = numericUserId;

      // 查询用户信息
      const userRepository = this.dataSource.getRepository(UserEntity);
      const user = await userRepository.findOne({
        where: { id: numericUserId },
        select: ['id', 'username', 'cname', 'nick_name', 'userType', 'business_id'],
      });

      if (!user) {
        this.logger.error(`未找到用户，ID: ${numericUserId}`);
        client.emit('error', { message: '用户不存在' });
        client.disconnect(true);
        return;
      }

      // 商家用户加入名下所有门店房间（用于 store_<id> 维度的订单通知）
      if (user.business_id) {
        try {
          const stores = await this.dataSource.getRepository(StoreEntity).find({
            where: { business_id: user.business_id },
            select: ['id'],
          });
          for (const store of stores) {
            await client.join(`store_${store.id}`);
          }
        } catch (error) {
          this.logger.error(`加入门店房间失败: ${error.message}`);
        }
      }

      // 平台系统用户加入订单管理房间（admin_orders）
      if (Number(user.userType) === UserTypeEnum.SYSTEMUSER) {
        await client.join('admin_orders');
      }

      const now = new Date();
      const existing = ChatGateway.onlineUsers.get(numericUserId);
      let status: UserStatusEnum;
      let isFirstConnection = false;

      if (existing) {
        // 同一用户多端/多标签连接：合并到同一在线记录
        existing.socketIds.add(client.id);
        existing.socketId = client.id;
        existing.lastActiveTime = now;
        status = existing.status;
      } else {
        isFirstConnection = true;
        status = UserStatusEnum.ONLINE;
        ChatGateway.onlineUsers.set(numericUserId, {
          socketId: client.id,
          socketIds: new Set([client.id]),
          status,
          ip,
          username: user.username,
          cname: user.cname,
          location,
          browser,
          os,
          loginTime: now,
          lastActiveTime: now,
        });
      }

      if (isFirstConnection) {
        await this.setDbOnlineStatus(numericUserId, status);
        this.logger.log(
          `用户 ${numericUserId} 上线，状态: ${status}，当前在线用户数: ${ChatGateway.onlineUsers.size}`,
        );
        this.broadcastUserStatus(numericUserId, status);
      } else {
        this.logger.log(
          `用户 ${numericUserId} 新增连接 ${client.id}，当前连接数: ${existing.socketIds.size}`,
        );
      }

      client.emit('connected', {
        message: 'WebSocket 连接成功！',
        userId: numericUserId,
        status,
      });
    } catch (error) {
      this.logger.error(`WebSocket 连接处理失败: ${error.message}`);
      client.disconnect();
    }
  }

  /**
   * 断开连接：仅当用户最后一个连接断开时才置为离线
   */
  async handleDisconnect(client: Socket) {
    const userId = Number(client.data?.userId);
    if (!userId) {
      this.logger.log(`客户端断开连接: ${client.id}`);
      return;
    }
    try {
      const entry = ChatGateway.onlineUsers.get(userId);
      if (!entry) {
        this.logger.log(`客户端断开连接: ${client.id}`);
        return;
      }

      entry.socketIds.delete(client.id);
      if (entry.socketIds.size > 0) {
        if (entry.socketId === client.id) {
          entry.socketId = Array.from(entry.socketIds).pop();
        }
        this.logger.log(
          `用户 ${userId} 断开一个连接 ${client.id}，剩余连接数: ${entry.socketIds.size}`,
        );
        return;
      }

      ChatGateway.onlineUsers.delete(userId);
      this.logger.log(
        `用户 ${userId} 下线，当前在线用户数: ${ChatGateway.onlineUsers.size}`,
      );
      await this.setDbOnlineStatus(userId, UserStatusEnum.OFFLINE);
      this.broadcastUserStatus(userId, UserStatusEnum.OFFLINE);
    } catch (error) {
      this.logger.error(`处理断开连接失败: ${error.message}`);
    }
  }

  /**
   * 同步在线状态到 t_user.online_status
   */
  private async setDbOnlineStatus(userId: number, status: UserStatusEnum) {
    try {
      await this.dataSource.getRepository(UserEntity).update(userId, {
        onlineStatus: status,
      });
    } catch (error) {
      this.logger.error(`用户 ${userId} 在线状态保存失败: ${error.message}`);
    }
  }

  /**
   * 生成与客户端会话列表一致的发送者展示信息
   */
  private async buildUserProfile(user: UserEntity): Promise<{
    name: string;
    isBusiness: boolean;
    storeId: number | null;
  }> {
    const fallbackName = user?.nick_name || user?.cname || user?.username || `用户${user?.id}`;
    if (user?.business_id) {
      try {
        const store = await this.dataSource.getRepository(StoreEntity).findOne({
          where: { business_id: user.business_id },
          select: ['id', 'storeName'],
          order: { id: 'ASC' },
        });
        if (store) {
          return {
            name: store.storeName || fallbackName,
            isBusiness: true,
            storeId: store.id,
          };
        }
      } catch (error) {
        this.logger.error(`查询商家门店失败: ${error.message}`);
      }
      return { name: fallbackName, isBusiness: true, storeId: null };
    }
    return { name: fallbackName, isBusiness: false, storeId: null };
  }

  // 监听私聊消息
  @SubscribeMessage('private_message')
  async handlePrivateMessage(client: Socket, payload: any) {
    const senderId = Number(client.data?.userId);
    const receiverId = Number(payload?.receiverId);
    const rawContent = payload?.content;
    const content = typeof rawContent === 'string' ? rawContent.trim() : '';
    const rawStoreId = payload?.storeId;
    let storeId: number | null = null;

    if (rawStoreId !== undefined && rawStoreId !== null && rawStoreId !== '') {
      const parsedStoreId = Number(rawStoreId);
      if (!Number.isInteger(parsedStoreId) || parsedStoreId <= 0) {
        client.emit('message_error', { message: '目标门店不存在' });
        return;
      }
      storeId = parsedStoreId;
    }

    if (!senderId) return;
    if (!Number.isInteger(receiverId) || receiverId <= 0) {
      client.emit('message_error', { message: '接收者不存在' });
      return;
    }
    if (receiverId === senderId) {
      client.emit('message_error', { message: '不能给自己发送消息' });
      return;
    }
    if (!content) {
      client.emit('message_error', { message: '消息内容不能为空' });
      return;
    }
    if (content.length > 2000) {
      client.emit('message_error', { message: '消息内容过长' });
      return;
    }

    try {
      this.updateLastActiveTime(senderId);

      const userRepository = this.dataSource.getRepository(UserEntity);
      const users = await userRepository.find({
        where: { id: In([senderId, receiverId]) },
        select: ['id', 'username', 'avatar', 'cname', 'nick_name', 'userType', 'business_id'],
      });
      const sender = users.find((u) => Number(u.id) === senderId);
      const receiver = users.find((u) => Number(u.id) === receiverId);

      if (!sender) {
        client.emit('message_error', { message: '发送者不存在' });
        return;
      }
      if (!receiver) {
        client.emit('message_error', { message: '接收者不存在' });
        return;
      }

      // 校验目标门店归属（平台给商家发消息时可选指定门店）
      let targetStore: StoreEntity | null = null;
      if (storeId !== null) {
        targetStore = await this.dataSource.getRepository(StoreEntity).findOne({
          where: { id: storeId },
          select: ['id', 'storeName', 'business_id'],
        });
        if (
          !targetStore ||
          !receiver.business_id ||
          Number(targetStore.business_id) !== Number(receiver.business_id)
        ) {
          client.emit('message_error', { message: '目标门店不存在或不属于该商家' });
          return;
        }
      }

      // 1. 保存消息
      const message = await this.messageService.create({
        senderId,
        receiverId,
        content,
        targetId: receiverId,
        targetType: UserTypeEnum.SYSTEMUSER,
        storeId: targetStore ? targetStore.id : null,
        messageType: 'text',
        status: MessageStatusEnum.SENT,
      });

      // 2. 发送者展示信息（与客户端会话列表命名保持一致）
      const senderProfile = await this.buildUserProfile(sender);
      const receiverStatus = this.getUserStatus(receiverId);
      const senderStatus = this.getUserStatus(senderId);

      const messageWithUser = {
        ...message,
        senderName: senderProfile.name,
        senderUsername: senderProfile.name,
        senderCname: sender.nick_name || sender.cname,
        senderNickName: sender.nick_name || '',
        senderAvatar: sender.avatar || '',
        senderIsBusiness: senderProfile.isBusiness,
        senderStoreId: senderProfile.storeId,
        storeId: targetStore ? targetStore.id : null,
        storeName: targetStore ? targetStore.storeName : '',
        receiverStatus,
        senderStatus,
      };

      // 3. 推送给接收者
      const receiverRoom = `user_${receiverId}`;
      this.server.to(receiverRoom).emit('new_message', messageWithUser);

      // 4. 推送给发送方更新会话列表
      client.emit('message_update', {
        senderId: message.senderId,
        targetId: message.targetId,
        lastMessage: message.content,
        lastTime: message.createdAt,
      });

      // 5. 确认发送成功
      client.emit('message_sent', messageWithUser);

      // 6. 接收方为商家且离线/忙碌时触发自动回复
      await this.maybeSendAutoReply(senderId, receiver, receiverStatus);
    } catch (error) {
      this.logger.error(`发送私聊消息失败: ${error.message}`);
      client.emit('message_error', { message: '消息发送失败' });
    }
  }

  /**
   * 撤回消息：仅发送者本人、2 分钟内可撤回
   * 撤回成功后向双方房间推送 message_recalled，双端同步展示“消息已撤回”
   */
  @SubscribeMessage('recall_message')
  async handleRecallMessage(client: Socket, payload: { messageId: number }) {
    const userId = Number(client.data?.userId);
    const messageId = Number(payload?.messageId);
    if (!userId) return;
    if (!Number.isInteger(messageId) || messageId <= 0) {
      client.emit('recall_failed', { messageId, message: '消息不存在' });
      return;
    }
    try {
      const result = await this.messageService.recallMessage(messageId, userId);
      const message = result.message;
      const recalledAt = message.recalledAt || new Date();
      const eventPayload = {
        messageId: message.id,
        senderId: message.senderId,
        receiverId: message.receiverId,
        content: result.originalContent,
        recalledAt,
      };
      const rooms = new Set([
        `user_${message.senderId}`,
        `user_${message.receiverId}`,
      ]);
      rooms.forEach((room) => this.server.to(room).emit('message_recalled', eventPayload));
    } catch (error) {
      const text =
        error instanceof BadRequestException
          ? error.message
          : '消息撤回失败';
      this.logger.error(`撤回消息失败: ${error.message}`);
      client.emit('recall_failed', { messageId, message: text });
    }
  }

  /**
   * 通知双方聊天记录已被清空（物理删除后同步清空双端界面）
   */
  notifyConversationCleared(userIdA: number, userIdB: number) {
    const a = Number(userIdA);
    const b = Number(userIdB);
    if (!this.server || !Number.isInteger(a) || !Number.isInteger(b)) return;
    const clearedAt = new Date();
    this.server.to(`user_${a}`).emit('conversation_cleared', { selfId: a, peerId: b, clearedAt });
    this.server.to(`user_${b}`).emit('conversation_cleared', { selfId: b, peerId: a, clearedAt });
  }

  /**
   * 商家离线/忙碌/门店打烊时给顾客发送自动回复
   */
  private async maybeSendAutoReply(
    senderId: number,
    receiver: UserEntity,
    receiverStatus: UserStatusEnum,
  ) {
    try {
      const isMerchant =
        Number(receiver.userType) === UserTypeEnum.BUSINESSUSER || !!receiver.business_id;
      if (!isMerchant) return;

      const businessId = receiver.business_id ? Number(receiver.business_id) : null;

      // 判定门店是否全部非营业（打烊/暂停营业等）：非 ONLINE 即视为打烊
      let isStoreClosed = false;
      if (businessId) {
        try {
          const stores = await this.dataSource.getRepository(StoreEntity).find({
            where: { business_id: businessId },
            select: ['id', 'status'],
          });
          if (stores.length > 0) {
            isStoreClosed = !stores.some(
              (store) => Number(store.status) === StoreStatusEnum.ONLINE,
            );
          }
        } catch (error) {
          this.logger.error(`查询商家门店营业状态失败: ${error.message}`);
        }
      }

      // 门店营业中且商家在线：无需自动回复
      if (!isStoreClosed && receiverStatus === UserStatusEnum.ONLINE) return;

      let triggerStatus: string;
      if (isStoreClosed) {
        triggerStatus = 'close';
      } else {
        triggerStatus =
          receiverStatus === UserStatusEnum.BUSY ? UserStatusEnum.BUSY : UserStatusEnum.OFFLINE;
      }

      let config = await this.messageService.getAutoReplyConfig(businessId, triggerStatus);
      if (!config && triggerStatus === 'close') {
        // 未配置打烊文案时回退到忙碌/离线配置（商家在线但不营业则不再回复）
        if (receiverStatus === UserStatusEnum.ONLINE) return;
        triggerStatus =
          receiverStatus === UserStatusEnum.BUSY ? UserStatusEnum.BUSY : UserStatusEnum.OFFLINE;
        config = await this.messageService.getAutoReplyConfig(businessId, triggerStatus);
      }
      if (!config || !config.content) return;

      const key = `${receiver.id}:${senderId}`;
      const now = Date.now();
      const cooldownMs = Math.max(0, Number(config.cooldownSeconds ?? 300)) * 1000;
      const last = this.autoReplyCooldown.get(key);
      if (last && now - last < cooldownMs) return;
      this.autoReplyCooldown.set(key, now);

      // 清理过期冷却记录，避免 Map 无限增长
      if (this.autoReplyCooldown.size > 5000) {
        const expireBefore = now - 24 * 60 * 60 * 1000;
        for (const [k, ts] of this.autoReplyCooldown) {
          if (ts < expireBefore) this.autoReplyCooldown.delete(k);
        }
      }

      const reply = await this.messageService.create({
        senderId: Number(receiver.id),
        receiverId: senderId,
        content: config.content,
        targetId: senderId,
        targetType: UserTypeEnum.SYSTEMUSER,
        messageType: 'auto_reply',
        status: MessageStatusEnum.SENT,
      });

      const profile = await this.buildUserProfile(receiver);
      const replyPayload = {
        ...reply,
        senderName: profile.name,
        senderUsername: profile.name,
        senderCname: receiver.nick_name || receiver.cname,
        senderNickName: receiver.nick_name || '',
        senderAvatar: receiver.avatar || '',
        senderIsBusiness: profile.isBusiness,
        senderStoreId: profile.storeId,
        isAutoReply: true,
        receiverStatus: this.getUserStatus(senderId),
      };

      this.server.to(`user_${senderId}`).emit('new_message', replyPayload);
      this.logger.log(
        `🤖 已向用户 ${senderId} 发送商家 ${receiver.id} 自动回复(触发状态: ${triggerStatus})`,
      );
    } catch (error) {
      this.logger.error(`发送自动回复失败: ${error.message}`);
    }
  }

  /**
   * 规整消息ID列表：去重、过滤非法值
   */
  private normalizeMessageIds(messageIds: any): number[] {
    if (!Array.isArray(messageIds)) return [];
    return [
      ...new Set(
        messageIds
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0),
      ),
    ];
  }

  // 监听群聊消息
  @SubscribeMessage('group_message')
  async handleGroupMessage(client: Socket, payload: any) {
    const senderId = Number(client.data?.userId);
    const groupId = Number(payload?.groupId);
    const content = typeof payload?.content === 'string' ? payload.content.trim() : '';
    if (!senderId || !Number.isInteger(groupId) || groupId <= 0 || !content) return;

    const message = await this.messageService.create({
      senderId,
      groupId,
      content,
      messageType: 'text',
      status: MessageStatusEnum.SENT,
    });

    // 广播给群组内所有成员
    this.server.to(`group_${groupId}`).emit('new_message', message);
  }

  // 用户加入房间（用于群聊，禁止加入用户私有房间 user_xxx）
  @SubscribeMessage('join_room')
  handleJoinRoom(client: Socket, roomId: string) {
    if (typeof roomId !== 'string' || !/^group_\d+$/.test(roomId)) {
      client.emit('error', { message: '非法的房间号' });
      return;
    }
    client.join(roomId);
    this.logger.log(`用户 ${client.data.userId} 加入房间 ${roomId}`);
  }

  /**
   * 接收方标记消息已读：仅允许标记发给自己的消息，并通知对应发送者
   */
  private async markMessagesRead(client: Socket, rawMessageIds: any) {
    const userId = Number(client.data?.userId);
    const ids = this.normalizeMessageIds(rawMessageIds);
    if (!userId || ids.length === 0) return;

    try {
      const repo = this.dataSource.getRepository(MessageEntity);
      const messages = await repo.find({
        where: { id: In(ids), receiverId: userId },
        select: ['id', 'senderId', 'receiverId'],
      });

      if (messages.length === 0) {
        client.emit('messages_marked_read', {
          messageIds: [],
          timestamp: new Date(),
        });
        return;
      }

      const ownIds = messages.map((m) => m.id);
      await this.messageService.updateStatus(
        ownIds,
        MessageStatusEnum.READ,
        userId,
        false, // isSender=false 表示当前用户是接收者
      );

      const readAt = new Date();
      const bySender = new Map<number, number[]>();
      for (const msg of messages) {
        if (Number(msg.senderId) !== userId) {
          const list = bySender.get(Number(msg.senderId)) || [];
          list.push(msg.id);
          bySender.set(Number(msg.senderId), list);
        }
      }
      for (const [senderId, messageIds] of bySender) {
        this.server.to(`user_${senderId}`).emit('message_read', {
          messageIds,
          status: MessageStatusEnum.READ,
          readAt,
          readerId: userId,
        });
      }

      client.emit('messages_marked_read', {
        messageIds: ownIds,
        timestamp: readAt,
      });
    } catch (error) {
      this.logger.error(`标记消息已读失败: ${error.message}`);
    }
  }

  /**
   * 标记消息为已读（前端调用的主要接口）
   * 逻辑：接收方标记已读 -> 更新数据库 -> 通知发送者
   */
  @SubscribeMessage('mark_as_read')
  async handleMarkAsRead(client: Socket, payload: { messageIds: number[] }) {
    await this.markMessagesRead(client, payload?.messageIds);
  }

  @SubscribeMessage('mark_as_delivered')
  async handleMarkAsDelivered(
    client: Socket,
    payload: { messageIds: number[] },
  ) {
    const userId = Number(client.data?.userId);
    const ids = this.normalizeMessageIds(payload?.messageIds);
    if (!userId || ids.length === 0) return;

    try {
      await this.messageService.updateStatus(
        ids,
        MessageStatusEnum.DELIVERED,
        userId,
        true, // 发送方更新自己发出的消息
      );

      const messages = await this.dataSource.getRepository(MessageEntity).find({
        where: { id: In(ids), senderId: userId },
        select: ['id', 'senderId'],
      });
      for (const message of messages) {
        this.server.to(`user_${message.senderId}`).emit('message_delivered', {
          messageIds: [message.id],
          status: MessageStatusEnum.DELIVERED,
          updatedAt: new Date(),
        });
      }
    } catch (error) {
      this.logger.error(`标记消息已送达失败: ${error.message}`);
    }
  }

  // ✅ 获取消息状态
  @SubscribeMessage('get_message_status')
  async handleGetMessageStatus(client: Socket, payload: { messageId: number }) {
    const status = await this.messageService.getMessageStatus(
      payload.messageId,
    );
    client.emit('message_status_response', {
      messageId: payload.messageId,
      status,
    });
  }

  /**
   * 标记消息为已读（根据消息ID列表，仅可标记发给自己的消息）
   */
  @SubscribeMessage('mark_as_read_by_ids')
  async handleMarkMessagesRead(client: Socket, payload: { messageIds: number[] }) {
    await this.markMessagesRead(client, payload?.messageIds);
  }

  /**
   * 同步消息状态（客户端定时请求，仅返回自己参与的消息）
   */
  @SubscribeMessage('sync_message_status')
  async handleSyncMessageStatus(client: Socket, payload: { messageIds: number[] }) {
    const userId = Number(client.data?.userId);
    const messageIds = this.normalizeMessageIds(payload?.messageIds);
    if (!userId || messageIds.length === 0) return;

    try {
      const messages = await this.dataSource
        .getRepository(MessageEntity)
        .createQueryBuilder('message')
        .select(['message.id', 'message.status', 'message.readAt'])
        .where('message.id IN (:...messageIds)', { messageIds })
        .andWhere('(message.senderId = :userId OR message.receiverId = :userId)', { userId })
        .getMany();

      const statusMap: Record<number, any> = {};
      messages.forEach((msg) => {
        statusMap[msg.id] = {
          status: msg.status,
          readAt: msg.readAt,
        };
      });

      client.emit('message_status_sync', {
        messageIds,
        statusMap,
        timestamp: new Date(),
      });
    } catch (error) {
      this.logger.error(`同步消息状态失败: ${error.message}`);
    }
  }

  // ==============================
  // 🔥 【唯一正确】给商家推送新订单
  // ==============================
  sendOrderToMerchant(merchantUserId: number, orderData: any) {
    const room = `user_${merchantUserId}`;
    console.log('✅ 真正的 chat 命名空间 server 推送：', room);
    this.server.to(room).emit('new_shop_order', orderData);
  }

  // ==============================
  // 【新订单通知】支付成功后推送给商家（带弹窗）
  // ==============================
  sendNewOrderNotification(
    storeId: number,
    notificationData: {
      type: string;
      orderId: number;
      orderNo: string;
      storeId: number;
      storeName: string;
      finalTotal: number;
      orderStatus: number;
      statusText: string;
      payTime: Date;
      autoAccepted: boolean;
      message: string;
      timestamp: Date;
    },
  ) {
    const merchantRoom = `store_${storeId}`;
    const adminRoom = 'admin_orders';

    console.log('📦 推送新订单通知到商家:', merchantRoom);

    this.server
      .to(merchantRoom)
      .emit('new_order_notification', notificationData);

    this.server.to(adminRoom).emit('new_order_notification', notificationData);

    this.server.to(merchantRoom).emit('play_notification_sound', {
      type: 'new_order',
      orderNo: notificationData.orderNo,
    });

    this.server.emit('order_created', {
      orderId: notificationData.orderId,
      orderNo: notificationData.orderNo,
      storeId: notificationData.storeId,
      storeName: notificationData.storeName,
      finalTotal: notificationData.finalTotal,
      timestamp: notificationData.timestamp,
    });
  }

  // ==============================
  // 【订单状态推送】主动推送给用户/商家
  // ==============================
  sendOrderStatusUpdate(
    targetType: 'user' | 'merchant',
    targetId: number,
    orderData: {
      orderId: number;
      orderNo: string;
      status: number;
      statusText: string;
      message?: string;
      extra?: any;
    },
  ) {
    const room = `${targetType}_${targetId}`;
    console.log(`📢 推送订单状态更新到 ${room}:`, orderData.statusText);

    this.server.to(room).emit('order_status_changed', {
      ...orderData,
      timestamp: new Date(),
    });
  }

  // ==============================
  // 用户状态管理
  // ==============================

  /**
   * 查询与指定用户有过私聊会话的用户ID（仅向有会话关系的用户推送状态，避免全服广播）
   */
  private async getConversationPeerIds(userId: number): Promise<number[]> {
    try {
      const rows = await this.dataSource.query(
        `SELECT DISTINCT CASE WHEN sender_id = ? THEN receiver_id ELSE sender_id END AS peer_id
         FROM message
         WHERE sender_id = ? OR receiver_id = ?`,
        [userId, userId, userId],
      );
      return (rows || [])
        .map((row) => Number(row.peer_id))
        .filter((id) => Number.isInteger(id) && id > 0 && id !== userId);
    } catch (error) {
      this.logger.error(`查询会话关联用户失败: ${error.message}`);
      return [];
    }
  }

  /**
   * 广播用户状态变化（仅推送给有会话关系的用户）
   * @param userId 用户ID
   * @param status 新状态
   */
  private async broadcastUserStatus(userId: number, status: UserStatusEnum) {
    const payload = {
      userId,
      status,
      timestamp: new Date(),
    };
    try {
      const peerIds = await this.getConversationPeerIds(userId);
      for (const peerId of peerIds) {
        this.server.to(`user_${peerId}`).emit('user_status_changed', payload);
      }
    } catch (error) {
      this.logger.error(`广播用户状态失败: ${error.message}`);
    }
  }

  /**
   * 更新用户最后活跃时间
   * @param userId 用户ID
   */
  private updateLastActiveTime(userId: number) {
    const userInfo = ChatGateway.onlineUsers.get(userId);
    if (userInfo) {
      userInfo.lastActiveTime = new Date();
    }
  }

  /**
   * 处理用户状态更新（支持 online / busy / offline）
   */
  @SubscribeMessage('update_status')
  async handleUpdateStatus(
    client: Socket,
    payload: { status: UserStatusEnum },
  ) {
    const userId = Number(client.data?.userId);
    const status = payload?.status;
    if (!userId) return;
    if (
      status !== UserStatusEnum.ONLINE &&
      status !== UserStatusEnum.BUSY &&
      status !== UserStatusEnum.OFFLINE
    ) {
      client.emit('error', { message: '仅支持设置 online / busy / offline 状态' });
      return;
    }

    const userInfo = ChatGateway.onlineUsers.get(userId);
    if (!userInfo) {
      client.emit('status_updated', { userId, status, timestamp: new Date() });
      return;
    }

    userInfo.status = status;
    this.updateLastActiveTime(userId);
    await this.setDbOnlineStatus(userId, status);
    this.logger.log(`用户 ${userId} 状态更新为: ${status}`);

    this.broadcastUserStatus(userId, status);

    client.emit('status_updated', {
      userId,
      status,
      timestamp: new Date(),
    });
  }

  /**
   * 获取当前用户的在线状态（前端连接后主动查询）
   */
  @SubscribeMessage('get_status')
  handleGetStatus(client: Socket) {
    const userId = Number(client.data?.userId);
    const status = userId ? this.getUserStatus(userId) : UserStatusEnum.OFFLINE;
    if (userId) {
      client.emit('user_status_response', { userId, status, self: true });
    }
    return { status };
  }

  /**
   * 获取用户在线状态
   */
  @SubscribeMessage('get_user_status')
  async handleGetUserStatus(client: Socket, payload: { userId: number }) {
    const targetUserId = Number(payload?.userId);
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) return;
    const status = this.getUserStatus(targetUserId);

    client.emit('user_status_response', {
      userId: targetUserId,
      status,
      self: targetUserId === Number(client.data?.userId),
    });
  }

  /**
   * 标记整个会话的消息为已读（匹配前端的 mark_conversation_read 事件）
   */
  @SubscribeMessage('mark_conversation_read')
  async handleMarkConversationRead(client: Socket, payload: { targetId: number; targetType: number }) {
    const userId = Number(client.data?.userId);
    const targetId = Number(payload?.targetId);
    const targetType = Number(payload?.targetType) || UserTypeEnum.SYSTEMUSER;
    if (!userId || !Number.isInteger(targetId) || targetId <= 0) return;

    try {
      const unreadMessages = await this.messageService.getUnreadMessages(userId, targetId);
      if (unreadMessages.length === 0) {
        client.emit('conversation_marked_read', {
          userId,
          targetId,
          targetType,
          timestamp: new Date(),
        });
        return;
      }

      await this.messageService.markConversationRead(userId, targetId, targetType);

      client.emit('conversation_marked_read', {
        userId,
        targetId,
        targetType,
        timestamp: new Date(),
      });

      // 向阅读者发送会话更新通知（用于更新消息列表页面的未读角标）
      this.server.to(`user_${userId}`).emit('message_update', {
        senderId: targetId,
        targetId: userId,
        lastMessage: '',
        lastTime: new Date(),
        unreadCount: 0,
      });

      // 向发送者发送已读通知
      const senderIds = [...new Set(unreadMessages.map((msg) => Number(msg.senderId)))];
      for (const senderId of senderIds) {
        if (senderId && senderId !== userId) {
          this.server.to(`user_${senderId}`).emit('message_read', {
            readerId: userId,
            senderId,
            targetId,
            messageIds: unreadMessages
              .filter((msg) => Number(msg.senderId) === senderId)
              .map((msg) => msg.id),
            timestamp: new Date(),
          });
        }
      }
    } catch (error) {
      this.logger.error(`❌ 标记会话已读失败: ${error.message}`);
    }
  }

  /**
   * 获取所有在线用户
   */
  @SubscribeMessage('get_online_users')
  handleGetOnlineUsers(client: Socket) {
    const onlineUsers = [];
    ChatGateway.onlineUsers.forEach((userInfo, userId) => {
      onlineUsers.push({
        userId,
        status: userInfo.status,
        connectionCount: userInfo.socketIds?.size || 1,
      });
    });

    client.emit('online_users_response', {
      onlineUsers,
    });
  }

  /**
   * 检查用户是否在线
   */
  isUserOnline(userId: number): boolean {
    return ChatGateway.onlineUsers.has(Number(userId));
  }

  /**
   * 获取用户状态
   */
  getUserStatus(userId: number): UserStatusEnum {
    const userInfo = ChatGateway.onlineUsers.get(Number(userId));
    return userInfo ? userInfo.status : UserStatusEnum.OFFLINE;
  }
}
