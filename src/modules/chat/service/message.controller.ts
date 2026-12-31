import { Controller, Get, Query, UseGuards, Request, Body, Post, BadRequestException } from '@nestjs/common';
import { MessageService } from './message.service';
import { AuthGuard } from '../../common/auth/auth.guard';
import { SkipLog } from '../../../common/decorators/skip-log.decorator';

@SkipLog()
@Controller('messages')
@UseGuards(AuthGuard)
export class MessageController {
  constructor(private messageService: MessageService) {}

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
