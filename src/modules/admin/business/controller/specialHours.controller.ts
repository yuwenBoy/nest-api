import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { ApiBearerAuth, ApiTags, ApiOperation, ApiOkResponse } from '@nestjs/swagger';
import { ApiAuth, CurrentUser, PermissionModule } from '../../../common/collections-permission/decorators';
import { PageListVo } from '../../../common/page/pageList';
import { UserInfoDto } from '../../system/dto/user/userInfo.dto';
import { SpecialHoursService } from '../service/specialHours.service';

@ApiTags('特殊营业时间管理')
@ApiBearerAuth()
@PermissionModule('特殊营业时间管理')
@UseGuards(AuthGuard)
@ApiAuth()
@Controller('specialHours')
export class SpecialHoursController {
  constructor(private readonly specialHoursService: SpecialHoursService) {}

  /**
   * 分页查询特殊营业时间列表
   */
  @ApiOperation({ summary: '分页查询特殊营业时间列表', description: '按门店、日期、类型筛选' })
  @ApiOkResponse({ type: PageListVo, description: '特殊营业时间列表' })
  @HttpCode(HttpStatus.OK)
  @Post('/getByCondition')
  pageQuery(
    @Body() query,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<PageListVo> {
    Logger.log(`分页查询特殊营业时间接受参数：${JSON.stringify(query)}`);
    return this.specialHoursService.pageQuery(query, userInfo.business_id);
  }

  /**
   * 新增特殊营业时间
   */
  @ApiOperation({ summary: '新增特殊营业时间' })
  @Post('/add')
  add(
    @Body() data,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<any> {
    Logger.log(`新增特殊营业时间接收参数：${JSON.stringify(data)}`);
    return this.specialHoursService.create(data, userInfo);
  }

  /**
   * 编辑特殊营业时间
   */
  @ApiOperation({ summary: '编辑特殊营业时间' })
  @Post('/edit')
  edit(
    @Body() data,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<any> {
    Logger.log(`编辑特殊营业时间接收参数：${JSON.stringify(data)}`);
    return this.specialHoursService.update(data, userInfo);
  }

  /**
   * 删除特殊营业时间（支持批量）
   */
  @ApiOperation({ summary: '删除特殊营业时间' })
  @Post('/delete')
  delete(
    @Body() ids,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<any> {
    Logger.log(`删除特殊营业时间接收参数：${JSON.stringify(ids)}`);
    return this.specialHoursService.delete(ids, userInfo);
  }
}
