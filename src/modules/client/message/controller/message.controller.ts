import { Controller, Post, Body, UseGuards, Request, HttpCode } from '@nestjs/common';
import { MessageService } from '../service/message.service';
import { ClientAuthGuard } from '../../../common/auth/client-auth.guard';
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';
import { ChatGateway } from '../../../../gateway/chat.gateway';

@SkipLog()
@Controller('client/message')
@UseGuards(ClientAuthGuard)
export class ClientMessageController {
  constructor(
    private readonly messageService: MessageService,
    private readonly chatGateway: ChatGateway,
  ) {}

  @HttpCode(200)
  @Post('list')
  async getMessageList(@Request() req) {
    return await this.messageService.getMessageList(req.user.userId);  // ✅ 修复：使用 userId 而不是 id
  }
  @HttpCode(200)
  @Post('history')
  async getMessageHistory(@Body() body, @Request() req) {
    return await this.messageService.getMessageHistory(
      req.user.userId,
      body.targetUserId,
      body.orderId,
      body.page || 1,
      body.pageSize || 20
    );
  }

  @HttpCode(200)
  @Post('send')
  async sendMessage(@Body() body, @Request() req) {
    return await this.messageService.sendMessage({
      senderId: req.user.userId,  // ✅ 修复：使用 userId 而不是 id
      receiverId: body.receiverId,
      content: body.content,
      orderId: body.orderId,
      messageType: 'text'
    });
  }

  @HttpCode(200)
  @Post('markRead')
  async markAsRead(@Body() body, @Request() req) {
    return await this.messageService.markAsRead(req.user.userId, body.targetUserId);  // ✅ 修复：使用 userId 而不是 id
  }

  @HttpCode(200)
  @Post('clear')
  async clearHistory(@Body() body, @Request() req) {
    const targetUserId = Number(body && body.targetUserId);
    const clearedAt = await this.messageService.clearConversation(req.user.userId, targetUserId);
    this.chatGateway.notifyConversationCleared(req.user.userId, targetUserId);
    return { clearedAt };
  }
}
