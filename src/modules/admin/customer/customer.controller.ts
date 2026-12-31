import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../../common/auth/auth.guard';
import { PlatformGuard } from '../../common/auth/platform.guard';
import { ApiAuth, CurrentUser, PermissionModule } from '../../common/collections-permission/decorators';
import { SkipLog } from '../../../common/decorators/skip-log.decorator';
import { CustomerService } from './customer.service';

@SkipLog()
@ApiTags('顾客管理')
@ApiBearerAuth()
@PermissionModule('顾客管理')
@UseGuards(AuthGuard, PlatformGuard)
@ApiAuth()
@Controller('customer')
export class CustomerController {
  constructor(private readonly customerService: CustomerService) {}

  @ApiOperation({ summary: '查询顾客列表（平台端）' })
  @HttpCode(HttpStatus.OK)
  @Post('/pageQuery')
  pageQuery(@Body() query: any, @CurrentUser() userInfo: any): Promise<any> {
    return this.customerService.pageQuery(query, userInfo);
  }

  @ApiOperation({ summary: '查询顾客详情（平台端）' })
  @HttpCode(HttpStatus.OK)
  @Post('/detail')
  detail(@Body() body: { customerId: number }, @CurrentUser() userInfo: any): Promise<any> {
    return this.customerService.detail(body?.customerId, userInfo);
  }
}
