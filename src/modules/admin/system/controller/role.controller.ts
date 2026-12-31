import {
  Controller,
  Get,
  Post,
  Body,
  UseGuards,
  Req,
  Query,
  Logger,
  Request,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/collections-permission/decorators/current.user';
import { PermissionModule } from '../../../common/collections-permission/decorators';
import { PageListVo } from '../../../common/page/pageList';
import { UserInfoDto } from '../dto/user/userInfo.dto';
import { UserRoleDto } from '../dto/userRole.dto';
import { RoleService } from '../service/role.service';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { PlatformGuard } from '../../../common/auth/platform.guard';
import { ApiAuth } from '../../../common/collections-permission/decorators/api.auth';
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';
// import { Transaction, TransactionManager, EntityManager } from 'typeorm';// 开启事务

/***
 * author：zhao.jian
 * createTime：2023年3月13日16:34:33
 * description：角色管理业务控制器模块
 */
@SkipLog() // 标记该不需控制器不需要记录日志
@ApiTags('角色管理')
@ApiBearerAuth() // swagger文档设置token
@PermissionModule('用户管理')
@UseGuards(AuthGuard, PlatformGuard)
@ApiAuth()
@Controller('role')
export class RoleController {
  constructor(private readonly roleService: RoleService) {}

  @ApiOperation({ summary: '角色管理：查询分页列表' })
  @Post('/getByCondition')
  list(@Body() query,@CurrentUser() userInfo:UserInfoDto): Promise<PageListVo> {
    Logger.log(
      `【角色管理：查询分页列表】分页查询接受参数：${JSON.stringify(query)}`,
    );
    return this.roleService.pageQuery(query,userInfo);
  }

  @ApiOperation({ summary: '查询全部角色' })
  @Get('/getRoleAll')
  getRoleAll(@Query() query): Promise<any> {
    console.log('接受query参数' + query.userId);
    try {
      if (!query.userId) {
        return null;
      } else {
        return this.roleService.getRoleAll(query.userId);
      }
    } catch (error) {
      Logger.error('接口role/getRoleAll错误，原因:' + error);
    }
  }

  @ApiOperation({ summary: '设置角色' })
  @Post('/setRoles')
  setRoles(@Body() request: UserRoleDto,@CurrentUser() userInfo:UserInfoDto): Promise<any> {
    Logger.log('设置角色接受参数：' + request);
    try {
      if (!request.userId) {
        return;
      } else {
        return this.roleService.saveUserRole(request,userInfo);
      }
    } catch (error) {
      Logger.error('接口role/setRoles错误，原因:' + error);
    }
  }

  /**
   * 角色管理-新增角色
   */
  @ApiOperation({ summary: '新增角色' })
  @Post('/add')
  addUser(@Body() addUserDto: [], @CurrentUser() userInfo:UserInfoDto): Promise<boolean> {
    Logger.log(`新增角色接收参数：${JSON.stringify(addUserDto)}`);
    return this.roleService.save(addUserDto, userInfo);
  }

  /**
   * 角色管理-编辑角色
   */
  @ApiOperation({ summary: '编辑角色' })
  @Post('/edit')
  updateUser(
    @Body() updateUserDto: [],
    @CurrentUser() userInfo,
  ): Promise<boolean> {
    Logger.log(`编辑角色接收参数：${JSON.stringify(updateUserDto)}`);
    return this.roleService.save(updateUserDto, userInfo.username);
  }

  /**
   * 角色管理-删除角色
   */
  @ApiOperation({ summary: '删除角色' })
  @Post('/delete')
  deleteUser(@Body() deleteUserDto: []): Promise<boolean> {
    Logger.log(`删除用户接收参数：${JSON.stringify(deleteUserDto)}`);
    return this.roleService.delete(deleteUserDto);
  }
}
