import {
  Controller,
  Get,
  Post,
  Body,
  UseGuards,
  Res,
  Logger,
  UseInterceptors,
  HttpStatus,
  HttpCode,
  UploadedFile,
  Query,

} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { CurrentUser } from '../../../common/collections-permission/decorators/current.user';
import {
  ApiAuth,
  PermissionModule,
} from '../../../common/collections-permission/decorators';
import { PageListVo } from '../../../common/page/pageList';
import { UserService } from '../service/user.service';
import { DisabledDto } from '../dto/user/disabled.dto';
import { UpdateUserPwdDto } from '../dto/user/updateUserPwd.dto';
import { UserInfoDto } from '../dto/user/userInfo.dto';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { PlatformGuard } from '../../../common/auth/platform.guard';
import { FileInterceptor } from '@nestjs/platform-express';
import * as xlsx  from 'xlsx';
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';

/***
 * author：zhao.jian
 * createTime：2022年12月22日14:27:17
 * description：用户业务控制器模块
 */
@SkipLog()
@ApiTags('用户管理')
@ApiBearerAuth()
@PermissionModule('用户管理')
@UseGuards(AuthGuard)
// @UseGuards(JwtAuthGuard)
@ApiAuth()
@Controller('user')
export class UserController {
  constructor(
    private readonly UserService: UserService
  ) {}

  /***
   * 获取用户列表
   */
  @ApiOperation({ summary: '查询用户列表', description: '分页查询用户列表' })
  @ApiOkResponse({ type: PageListVo, description: '分页查询用户返回值' })
  @UseGuards(PlatformGuard)
  @HttpCode(HttpStatus.OK)
  @Post('/getByCondition')
  list(@Body() query,@CurrentUser() userInfo: UserInfoDto): Promise<PageListVo> {
    return this.UserService.pageQuery(query,userInfo);
  }

  /**
   * 用户管理-新增用户
   */
  @UseGuards(PlatformGuard)
  @ApiOperation({ summary: '新增用户' })
  @Post('/add')
  addUser(
    @Body() addUserDto: [],
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<boolean> {
    return this.UserService.save(addUserDto, userInfo.username);
  }

  /**
   * 用户管理-编辑用户（商家/骑手等非平台账号仅可修改本人基本资料）
   */
  @ApiOperation({ summary: '编辑用户' })
  @Post('/edit')
  updateUser(
    @Body() updateUserDto: [],
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<boolean> {
    if (Number(userInfo.userType) !== 1) {
      return this.UserService.updateSelfProfile(updateUserDto, userInfo);
    }
    return this.UserService.save(updateUserDto, userInfo.username);
  }

  /**
   * 用户管理-删除用户
   */
  @UseGuards(PlatformGuard)
  @ApiOperation({ summary: '删除用户' })
  @Post('/delete')
  deleteUser(@Body() deleteUserDto: []): Promise<boolean> {
    return this.UserService.delete(deleteUserDto);
  }

  /**
   * 用户管理-设置用户状态
   */
  @UseGuards(PlatformGuard)
  @ApiOperation({ summary: '设置用户状态' })
  @Post('/UpdateUserDisabled')
  updateDisabledById(
    @Body() disabledDto: DisabledDto,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<boolean> {
    return this.UserService.updateDisabledById(disabledDto, userInfo.username);
  }

  /**
   * 用户管理-修改密码（仅修改当前登录账号自己的密码）
   */
  @ApiOperation({ summary: '修改密码' })
  @Post('/updateUserPwd')
  updateUserPwd(
    @Body() updateUserPwdDto: UpdateUserPwdDto,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<boolean> {
    return this.UserService.updateUserPwd(updateUserPwdDto, userInfo);
  }

  @UseGuards(PlatformGuard)
  @Post('/import')
  @ApiOperation({ summary: '导入用户' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file'))
  async importData(
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<any> {
    return await this.UserService.import(file, userInfo.username);
  }

  @UseGuards(PlatformGuard)
  @Post('/importTemplate')
  @ApiOperation({ summary: '导入用户模板下载' })
  importTemplate(@Res() res:Response) {
     // 创建一个工作簿
     const workbook = xlsx.utils.book_new();
 
     // 创建一个工作表
     const worksheet = xlsx.utils.aoa_to_sheet([
       ['用户名', '姓名','手机号','性别','部门id','职位id'],
       ['super', '赵先生','15120079153','男',3,17],
     ]);
 
     // 将工作表添加到工作簿中
     xlsx.utils.book_append_sheet(workbook, worksheet, 'Sheet1');
 
     // 将工作簿保存为 Excel 文件
     const excelBuffer = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
 
     // 设置响应头，告诉浏览器返回的是一个 Excel 文件
     let filename = `attachment; filename=user_template${new Date().getTime()}.xlsx`
     res.setHeader('Content-Disposition', filename);
     res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
 
     // 将 Excel 文件发送给客户端
     res.status(200).send(excelBuffer);
  }

  @UseGuards(PlatformGuard)
  @ApiOperation({ summary: '导出用户' })
  @Post('/export')
  async exportData(@Res() res:Response,@Body() query,@CurrentUser() userInfo: UserInfoDto): Promise<void> {
    this.UserService.pageQuery(query,userInfo).then(data=>{
       let userData = data.content; 
       let arr2Data = userData.map(obj=>[obj.id,obj.username,obj.password,obj.cname,obj.sxe,obj.nick_name,obj.email,obj.phone,obj.address,obj.avatar,obj.dept_id.id,obj.position_id.id,obj.birthday,obj.create_time,obj.update_time,obj.create_by,obj.update_by]);
       const workbook = xlsx.utils.book_new();
       let userHeader =['用户id','账号','密码','用户姓名','性别','昵称','邮箱','手机号','地址','头像','部门id','职位id','出生日期','创建时间','更新时间','创建人','更新人']
       arr2Data.unshift(userHeader)
       // 创建一个工作表
       const worksheet = xlsx.utils.aoa_to_sheet(arr2Data);
   
       // 将工作表添加到工作簿中
       xlsx.utils.book_append_sheet(workbook, worksheet, 'Sheet1');
   
       // 将工作簿保存为 Excel 文件
       const excelBuffer = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });

       const date = new Date();
       const createTime = date.getFullYear()  + '-'+ (date.getMonth()+1) +'-' + date.getDate() 
   
       let filename = `attachment; filename=user${createTime}.xlsx`;

       // 设置响应头，告诉浏览器返回的是一个 Excel 文件
       res.setHeader('Content-Disposition',filename);
       res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
       // 将 Excel 文件发送给客户端
       res.status(200).send(excelBuffer);
     });
  }

  /**
   * 获取即时通讯联系人列表
   */
  @HttpCode(200)
  @Post('getChatContactList')
  async getChatContactList(@CurrentUser() userInfo: UserInfoDto,@Body() body):Promise<any[]>{
     return await this.UserService.getChatContactList(userInfo, body.type, body.storeId);
  }
}

