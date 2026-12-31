import { Controller, Post, Get, UseGuards, Request, HttpException, HttpStatus } from '@nestjs/common';
import { Body, Req, Res, Session } from '@nestjs/common/decorators';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthService } from '../service/auth.service';
import { LocalAuthGuard } from '../auth/local.auth.guard';
import { Captcha } from '../../../common/services/tools/Captcha';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';

@ApiTags('用户身份认证登录(jwt鉴权)')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService
  ) {}

  // 1.先进行登录验证，执行local.strategy.ts 文件中的calidate方法
  @UseGuards(LocalAuthGuard) // 无需token验证
  @Post('/login')
  async login(@Request() req, @Body() body: any) {
    // 1=平台管理员登录，2=商家登录；后端按入口校验账号身份，避免跨端登录
    const clientType = Number(body && body.clientType);
    const userType = Number(req.user && req.user.userType);
    if (clientType !== 1 && clientType !== 2) {
      throw new HttpException('登录入口类型无效，请重新选择登录身份', HttpStatus.OK);
    }
    if (clientType === 1 && userType !== 1) {
      throw new HttpException(
        userType === 2
          ? '该账号为商家账号，请前往商家登录页登录'
          : '该账号不是平台管理员账号，请使用平台管理员账号登录',
        HttpStatus.OK,
      );
    }
    if (clientType === 2 && userType !== 2) {
      throw new HttpException(
        userType === 1
          ? '该账号为平台管理员账号，请前往平台管理员登录页登录'
          : '该账号不是商家账号，请使用商家账号登录',
        HttpStatus.OK,
      );
    }
    return this.authService.login(req.user);
  }

  @Get('/authcode')
  async getCode(@Res() res) {
    console.log('调试');
    const svgCaptcha = Captcha(4); // 创建验证码
    console.log(svgCaptcha.text);
    res.type('image/svg+xml'); // 指定返回的类型
    res.send(svgCaptcha.data); // 给页面返回一张图片
  }

  @Post('/test')
  async test(@Body() request):Promise<any>{
    return {data:'接口'+request.id}
  }

  @Post('/updateToken')
  @ApiOperation({ summary: '刷新token'})
  @ApiBearerAuth()
  async updateToken (@Req() req): Promise<any> {
    const headers = (req && req.headers) || {};
    const body = (req && req.body) || {};
    const rawToken =
      headers.authorization ||
      headers.Authorization ||
      body.refreshToken ||
      body.authorization ||
      '';
    return await this.authService.updateToken(rawToken);
  }

  /**
   * 系统退出登录
   * @param req token
   * @returns null
   */
  @SkipLog()
  @ApiOperation({ summary: '系统退出登录' })
  @Get('/logout')
  async logout() {
    return await this.authService.logout();
  }

  /**
   * 获取登录用户信息
   * @param req token
   * @returns userInfo
   */
  @SkipLog()
  @ApiOperation({ summary: '获取用户信息' })
  @ApiBearerAuth() // swagger文档设置token
  @UseGuards(AuthGuard) // 需要jwt鉴权认证
  @Get('getUserInfo')
  async getUserInfo(@Request() req) {
    try {
      console.log(`通过携带token请求用户信息 用户id为：${req.user.id}`);
      return await this.authService.userInfo(req.user.id);
    } catch (error) {}
  }

  @SkipLog()
  @ApiOperation({ summary: '获取省市区信息' })
  @ApiBearerAuth() // swagger文档设置token
  @UseGuards(AuthGuard) // 需要jwt鉴权认证
  @Get('chinaRegions')
  async getChinaRegions(){
    return this.authService.getChinaRegions();
  }
}
