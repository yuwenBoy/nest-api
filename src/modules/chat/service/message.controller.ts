import { Controller, Get, Query, UseGuards, Request, Body, Post, BadRequestException } from '@nestjs/common';
import { MessageService } from './message.service';
import { AuthGuard } from '../../common/auth/auth.guard';
import { SkipLog } from '../../../common/decorators/skip-log.decorator';
import { ChatGateway } from '../../../gateway/chat.gateway';

@SkipLog()
@Controller('messages')
@UseGuards(AuthGuard)
export class MessageController {
  constructor(
    private messageService: MessageService,
    private chatGateway: ChatGateway,
  ) {}

  // 获取聊天历史记录
  @Post('MessageHistory')
  async getPrivateMessages(@Body() body, @Request() req) {
    if(body.type === 'private'){
         return await this.messageService.getPrivateHistory(
           req.user.id,
           parseInt(body.userId),
           body.page,
           body.pageSize,
         );
    }else{
        //  return await this.messageService.getGroupHistory(parseInt(groupId), page);
    }
  }

  // 清空与指定用户的聊天记录（物理删除双方全部消息，双方同时生效）
  @Post('clearHistory')
  async clearHistory(@Body() body, @Request() req) {
    const peerId = Number(body && body.targetUserId);
    if (!Number.isInteger(peerId) || peerId <= 0) {
      throw new BadRequestException('会话对象无效');
    }
    const clearedAt = await this.messageService.clearConversation(req.user.id, peerId);
    this.chatGateway.notifyConversationCleared(req.user.id, peerId);
    return { clearedAt };
  }

  // 获取群聊历史
  @Get('group')
  async getGroupMessages(
    @Query('groupId') groupId: string,
    @Query('page') page: number = 1,
  ) {
    return await this.messageService.getGroupHistory(parseInt(groupId), page);
  }

  // 获取商家自动回复配置（忙碌/离线/打烊）
  @Get('autoReplyConfig')
  async getAutoReplyConfig(@Request() req) {
    const businessId = req.user && req.user.business_id ? Number(req.user.business_id) : null;
    if (!businessId) return {};
    return await this.messageService.getBusinessAutoReplyConfigs(businessId);
  }

  // 保存商家自动回复配置（忙碌/离线/打烊）
  @Post('autoReplyConfig')
  async saveAutoReplyConfig(@Body() body, @Request() req) {
    const businessId = req.user && req.user.business_id ? Number(req.user.business_id) : null;
    if (!businessId) {
      throw new BadRequestException('仅商家账号可配置自动回复');
    }
    await this.messageService.saveBusinessAutoReplyConfig(businessId, {
      busy: body && body.busy,
      offline: body && body.offline,
      close: body && body.close,
    });
    return { result: true };
  }
}
