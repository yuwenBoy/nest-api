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
import { DeliveryAreaService } from '../service/deliveryArea.service';

@ApiTags('配送区域管理')
@ApiBearerAuth()
@PermissionModule('配送区域管理')
@UseGuards(AuthGuard)
@ApiAuth()
@Controller('deliveryArea')
export class DeliveryAreaController {
  constructor(private readonly deliveryAreaService: DeliveryAreaService) {}

  /**
   * 分页查询配送区域列表
   */
  @ApiOperation({ summary: '分页查询配送区域列表', description: '按门店、名称、状态筛选' })
  @ApiOkResponse({ type: PageListVo, description: '配送区域列表' })
  @HttpCode(HttpStatus.OK)
  @Post('/getByCondition')
  pageQuery(
    @Body() query,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<PageListVo> {
    Logger.log(`分页查询配送区域接受参数：${JSON.stringify(query)}`);
    return this.deliveryAreaService.pageQuery(query, userInfo.business_id);
  }

  /**
   * 新增配送区域
   */
  @ApiOperation({ summary: '新增配送区域' })
  @Post('/add')
  add(
    @Body() data,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<any> {
    Logger.log(`新增配送区域接收参数：${JSON.stringify(data)}`);
    return this.deliveryAreaService.create(data, userInfo);
  }

  /**
   * 编辑配送区域
   */
  @ApiOperation({ summary: '编辑配送区域' })
  @Post('/edit')
  edit(
    @Body() data,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<any> {
    Logger.log(`编辑配送区域接收参数：${JSON.stringify(data)}`);
    return this.deliveryAreaService.update(data, userInfo);
  }

  /**
   * 删除配送区域（支持批量）
   */
  @ApiOperation({ summary: '删除配送区域' })
  @Post('/delete')
  delete(
    @Body() ids,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<any> {
    Logger.log(`删除配送区域接收参数：${JSON.stringify(ids)}`);
    return this.deliveryAreaService.delete(ids, userInfo);
  }

  /**
   * 切换启用/禁用状态
   */
  @ApiOperation({ summary: '切换配送区域状态' })
  @Post('/toggleStatus')
  toggleStatus(
    @Body() data,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<any> {
    Logger.log(`切换配送区域状态接收参数：${JSON.stringify(data)}`);
    return this.deliveryAreaService.toggleStatus(data, userInfo);
  }
}
