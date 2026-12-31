import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../common/auth/auth.guard';
import { PlatformGuard } from '../../common/auth/platform.guard';
import { SkipLog } from '../../../common/decorators/skip-log.decorator';
import { MessageService } from './message.service';
import { ChatGateway } from '../../../gateway/chat.gateway';

/**
 * 平台端 IM 管理接口（仅平台管理员可访问）
 */
@SkipLog()
@Controller('im')
@UseGuards(AuthGuard, PlatformGuard)
export class ImAdminController {
  constructor(
    private readonly messageService: MessageService,
    private readonly chatGateway: ChatGateway,
  ) {}

  @HttpCode(HttpStatus.OK)
  @Post('conversations')
  async getConversations(@Body() body: any) {
    return await this.messageService.getAdminConversationList(body || {});
  }

  @HttpCode(HttpStatus.OK)
  @Post('messages')
  async getMessages(@Body() body: any) {
    return await this.messageService.getAdminMessageList(
      body?.userA,
      body?.userB,
      body?.page,
      body?.pageSize,
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('clearConversation')
  async clearConversation(@Body() body: any) {
    const userA = Number(body?.userA);
    const userB = Number(body?.userB);
    const clearedAt = await this.messageService.clearConversation(userA, userB);
    this.chatGateway.notifyConversationCleared(userA, userB);
    return { clearedAt };
  }
}
