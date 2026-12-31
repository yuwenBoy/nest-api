import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { PlatformGuard } from '../../../common/auth/platform.guard';
import {
  ApiBearerAuth,
  ApiTags,
  ApiOperation,
  ApiOkResponse,
} from '@nestjs/swagger';
import {
  ApiAuth,
  CurrentUser,
  PermissionModule,
} from '../../../common/collections-permission/decorators';
import { AuditLogService } from '../service/auditLog.service';
import { PageListVo } from '../../../common/page/pageList';
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';
import { AuditRejectDto } from '../dto/AuditRejectDto';
import { BatchAuditDto, BatchAuditRejectDto } from '../dto/BatchAuditDto';
import { UserInfoDto } from '../../system/dto/user/userInfo.dto';

@ApiTags('审核记录管理')
@ApiBearerAuth() // swagger文档设置token
@PermissionModule('审核记录管理')
@UseGuards(AuthGuard)
@ApiAuth()
@SkipLog()
@Controller('auditLog')
export class AuditLogController {
  constructor(private readonly auditLogService: AuditLogService) {}

  /***
   * 获取审核记录列表
   */
 
  @ApiOperation({
    summary: '获取审核记录列表',
    description: '获取审核记录列表',
  })
  @ApiOkResponse({ type: PageListVo, description: '获取审核记录列表' })
  @UseGuards(PlatformGuard)
  @HttpCode(HttpStatus.OK)
  @Post('list')
  getAuditLogList(@Body() query): Promise<PageListVo> {
    return this.auditLogService.pageAuditLogQuery(query);
  }

  // 获取审核记录详情
  @Get('detail/:id')
  async getAuditLogDetail(@Param('id') id: number) {
    return this.auditLogService.auditLogDetail(id);
  }

  @ApiOkResponse({ type: AuditRejectDto, description: '审核驳回' })
  // 审核驳回
  @UseGuards(PlatformGuard)
  @Post('reject')
  async rejectAuditLog(@Body() dto: AuditRejectDto,@CurrentUser() user:UserInfoDto) {
    if(!user.id){
        return { success: false, message: '操作人ID不能为空且必须为数字' };
    }
    return this.auditLogService.rejectAuditLog(dto,user.id);
  }

  @ApiOkResponse({ description: '批量审核通过' })
  @UseGuards(PlatformGuard)
  @Post('batchPass')
  async pass(@Body() dto: BatchAuditDto, @CurrentUser() user: UserInfoDto) {
    if (!user.id) {
      return { success: false, message: '操作人ID不能为空' };
    }
    const req = { ...dto, operatorId: user.id, operatorName: user.username };
    return this.auditLogService.batchPass(req);
  }

  @ApiOkResponse({ description: '批量审核驳回' })
  @UseGuards(PlatformGuard)
  @Post('batchReject')
  async batchReject(
    @Body() dto: BatchAuditRejectDto,
    @CurrentUser() user: UserInfoDto,
  ) {
    if (!user.id) {
      return { success: false, message: '操作人ID不能为空且必须为数字' };
    }
    return this.auditLogService.batchReject(dto, user.id);
  }
}
