import { Controller, Get, UseGuards, Request, Logger, Body, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/collections-permission/decorators/current.user';
import { PermissionModule } from '../../../common/collections-permission/decorators';
import { RoleModuleService } from '../service/roleModule.service';
import { UserRoleService } from '../service/userRole.service';

import { ModuleService } from '../service/module.service';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { PlatformGuard } from '../../../common/auth/platform.guard';
import { ApiAuth } from '../../../common/collections-permission/decorators/api.auth';
import { UserInfoDto } from '../dto/user/userInfo.dto';
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';

/***
 * author：zhao.jian
 * createTime：2023-1-11 17:49:48
 * description：菜单控制器模块
 */
@SkipLog() // 标记该不需控制器不需要记录日志
@ApiTags('菜单管理')
@ApiBearerAuth() // swagger文档设置token
@PermissionModule('菜单管理')
@UseGuards(AuthGuard)
@Controller('module')
export class ModuleController {
  constructor(
    private readonly moduleService:ModuleService,
    // 注入userRoleService服务
    private readonly userRoleService:UserRoleService,
    // 注入角色模块服务
    private readonly roleModuleService:RoleModuleService,
    ) {}

  @ApiOperation({ summary: '获取权限菜单' })
  @Get('/getMenuAll')
  async getMenuAll(@Request() req) {
    const roles =  await this.userRoleService.getRoleIds(req.user.id);
    if(roles.length>0){
      const role_ids = roles.map(item=>{return item.role_id}).toString();
      const modules = await this.roleModuleService.getModuleIds(role_ids);
      if(modules.length>0){
        const module_ids = modules.map(item=>{return item.t_module_id}).toString();
        const result = await this.moduleService.getMenuByIds(module_ids);
        return result;
      }
    
    }else{
      return []
    }
  }

  @ApiOperation({ summary: '获取系统全部资源' })
  @UseGuards(PlatformGuard)
  @ApiAuth()
  @Get('/getModuleList')
  async getModuleList(@Request() req) {
     return await this.moduleService.getModuleList();
  }

  
  @ApiOperation({ summary: '查询权限资源' })
  @UseGuards(PlatformGuard)
  @ApiAuth()
  @Get('/findByRoleId')
  async findByRoleId(@Query() query) {
    Logger.log('【菜单模块---->【查询权限资源】-------->findByRoleId接口----> 请求参数】'+query.roleId)
     return await this.moduleService.findByRoleId(query.roleId);
  }

  @ApiOperation({ summary: '查询所有机构' })
  @UseGuards(PlatformGuard)
  @ApiAuth()
  @Get('/getModuleTreeAll')
  getModuleTreeAll(@CurrentUser() userInfo:UserInfoDto):Promise<any> {
    return  this.moduleService.getModuleTreeAll(userInfo);
  }
  
  @ApiOperation({ summary: '查询资源列表' })
  @UseGuards(PlatformGuard)
  @ApiAuth()
  @Post('/getByCondition')
  list(@Body() query):Promise<any> {
    Logger.log(`分页查询接受参数：${JSON.stringify(query)}`);
    return this.moduleService.pageQuery(query);
  }

  
   /**
   * 资源管理-新增资源
   */
   @ApiOperation({ summary: '新增资源' })
   @UseGuards(PlatformGuard)
   @ApiAuth()
   @Post('/add')
   addUser(@Body() addUserDto: [],@CurrentUser() userInfo): Promise<boolean> {
     Logger.log(`新增资源接收参数：${JSON.stringify(addUserDto)}`);
     return this.moduleService.save(addUserDto,userInfo.username);
   }
 
   /**
    * 资源管理-编辑资源
    */
   @ApiOperation({ summary: '编辑资源' })
   @UseGuards(PlatformGuard)
   @ApiAuth()
   @Post('/edit')
   updateUser(@Body() updateUserDto: [],@CurrentUser() userInfo): Promise<boolean> {
     Logger.log(`编辑资源接收参数：${JSON.stringify(updateUserDto)}`);
     return this.moduleService.save(updateUserDto,userInfo.username);
   }
 
   /**
    * 资源管理-删除资源
    */
   @ApiOperation({ summary: '删除资源' })
   @UseGuards(PlatformGuard)
   @ApiAuth()
   @Post('/delete')
   deleteUser(@Body() deleteUserDto: []): Promise<boolean> {
     Logger.log(`删除资源接收参数：${JSON.stringify(deleteUserDto)}`);
     return this.moduleService.delete(deleteUserDto);
   }
}
