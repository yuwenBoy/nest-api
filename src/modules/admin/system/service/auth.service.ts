//auth.service.ts
import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UserEntity } from '../../../../entities/admin/t_user.entity';
import { ModuleService } from './module.service';
import { RoleModuleService } from './roleModule.service';

import { UserRoleService } from './userRole.service';
import { compareSync, hashSync } from 'bcryptjs';
import { jwtContants, clientJwtContants, refreshExpiresIn } from '../../../common/collections-permission/constants/jwtContants';
import { UserService } from './user.service';
import { UserInfoDto } from '../dto/user/userInfo.dto';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import { CreateTokenDto } from '../dto/user/createToken.dto';
@Injectable()
export class AuthService {
  constructor(
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
    private readonly userRoleService: UserRoleService,
    private readonly roleModuleService: RoleModuleService,
    private readonly moduleService: ModuleService,
    private readonly config: ConfigService,
  ) {}

  // 2.验证账号密码是否正确，正确返回user 错误返回null
  async validateUser(account: string, pass: string): Promise<any> {
    const user = await this.userService.getUserAccout(account);
    if (user && compareSync(pass, user.password)) {
      const { password, ...result } = user;
      return result;
    }
    return null;
  }

  /**
   * 判断用户是否具有操作权限
   * @param user 
   * @param method 
   * @param url 
   * @returns 
   */
  public async apiAuth(user:UserInfoDto,method:string,url:string):Promise<boolean>{
    const { id } = user;
    const authRoleIdList: any = await this.userRoleService.getRoleIds(id);
    if (!authRoleIdList.length) {
      throw new HttpException(`当前账号没有操作:${method} - ${url}的权限`, HttpStatus.FORBIDDEN);
    }
    const roleIds = authRoleIdList.map((item) => item.role_id);
    const moduleList = await this.roleModuleService.getModuleIds(roleIds.toString());
    // t_module.permission 目前存的是按钮权限码（如 user:add），并非接口 URL，
    // 因此这里先做「必须有角色且至少有一个授权模块」的兜底校验，平台专属路径再按用户类型拦截。
    // 待权限表补齐 URL/权限码映射后，可将 formatUrl 结果与模块权限做精确比对。
    if (!moduleList || !moduleList.length) {
      throw new HttpException(`当前账号没有操作:${method} - ${url}的权限`, HttpStatus.FORBIDDEN);
    }
    const formatUrl = this.formatUrl(method, url);
    const pathOnly = formatUrl.split('?')[0].replace(/^\/?(basic-api\/)?/, '');
    // 商家端新增员工、加载菜单等会读取这些公共字典/菜单接口，先放行
    if (/^(dept\/(getDeptAll|getDeptTree)|position\/getPositionByDeptId|module\/getMenuAll|role\/getRoleAll)(\/|$)/.test(pathOnly)) {
      return true;
    }
    const isPlatformPath = /^(auditLog|business\/(apply|getBusinessAuditList|auditLogList)|platform[/-]?order|role|module|dept|position|roleModule|backup|auto-product|customer)(\/|$)/.test(pathOnly);
    if (isPlatformPath && Number(user.userType) !== 1) {
      throw new HttpException('仅平台管理员可访问该接口', HttpStatus.FORBIDDEN);
    }
    return true;
  }

  private formatUrl(method: string, url: string): string {
    switch (method) {
      case 'GET':
        // 去除问号后面的
        return url.substring(0, url.indexOf('?'));
      case 'DELETE':
      case 'PATCH':
      case 'PUT':
        // url最后一个改为*通配符
        return url.replace(/(.*?\/)\d+$/, '$1*');
      default:
        return url;
    }
  }
  /**
   * 验证通过，生成token返回给客户端
   * @param user 用户信息
   * @returns 返回token和用户信息
   */
  async login(user: Partial<UserEntity>) {
    console.log('user=============================' + JSON.stringify(user));
    const payload = { username: user.username, id: user.id,business_id:user.business_id,userType:user.userType };
    return {
      ...(await this.userInfo(user.id)),
      ...this.genToken(payload),
    };
  }

  /**
   * 刷新 token：使用 refreshToken 校验身份（access token 过期后仍可用 refreshToken 换新），
   * 按数据库最新用户信息重新签发，忽略客户端传入的请求体
   */
  async updateToken(token: string): Promise<any> {
    const raw = typeof token === 'string' ? token.replace(/^Bearer\s+/i, '').trim() : '';
    if (!raw) {
      throw new HttpException('登录已过期，请重新登录', HttpStatus.UNAUTHORIZED);
    }
    let payload: any = null;
    try {
      payload = this.jwtService.verify(raw, { secret: jwtContants.secret });
    } catch (error) {
      throw new HttpException('登录已过期，请重新登录', HttpStatus.UNAUTHORIZED);
    }
    // 兼容未携带 tokenType 的旧 refreshToken；新签发 token 若带类型，必须为 refresh
    if (!payload || !payload.id || (payload.tokenType && payload.tokenType !== 'refresh')) {
      throw new HttpException('登录已过期，请重新登录', HttpStatus.UNAUTHORIZED);
    }
    const fresh = await this.userService.getUserById(payload.id);
    if (!fresh) {
      throw new HttpException('用户不存在或已禁用', HttpStatus.UNAUTHORIZED);
    }
    const newPayload = {
      username: fresh.username,
      id: fresh.id,
      business_id: fresh.business_id,
      userType: fresh.userType,
    };
    return this.genToken(newPayload);
  }

  async logout(): Promise<void> {
    return null;
  }

  /**
   * 生成 刷新 token
   * @returns 返回token
   */
  genToken(payload: any): CreateTokenDto {   
    const accessToken = `Bearer ${this.jwtService.sign({ ...payload, tokenType: 'access' }, jwtContants)}`;
    const refreshToken = this.jwtService.sign({ ...payload, tokenType: 'refresh' }, {
        secret: jwtContants.secret,
        expiresIn: refreshExpiresIn, // 刷新token2小时之内，超过两小时token过期  
      });
    return {
      accessToken,
      refreshToken,
    };
  }

  /** 校验 token（管理员） */
  verifyToken(token: string): UserInfoDto {
    try {
      if (!token) return null;
      const user = this.jwtService.verify(
        token.replace('Bearer ', ''),
        jwtContants,
      );
      return user;
    } catch (error) {
      return null;
    }
  }

  /** 校验 token（客户端） */
  verifyClientToken(token: string): string {
    try {
      if (!token) return null;
      const user = this.jwtService.verify(
        token.replace('Bearer ', ''),
        clientJwtContants,
      );
      return user;
    } catch (error) {
      return null;
    }
  }

  /**
   * 查询用户信息
   * @param userId 用户id
   */
  async userInfo(userId: any): Promise<any> {
    try {
      let res = {
        user: {},
        roles: [],
      };
      const userInfo = await this.userService.getUserById(userId);
      res.user = userInfo;
      const roles = await this.userRoleService.getRoleIds(userId);
      if (roles.length > 0) {
        const role_ids = roles
          .map((item) => {
            return item.role_id;
          })
          .toString();
        const modules = await this.roleModuleService.getModuleIds(role_ids);
        if (modules.length > 0) {
          const module_ids = modules
            .map((item) => {
              return item.t_module_id;
            })
            .toString();
          res.roles = await this.moduleService.getOptionByMenuId(module_ids);
        }
      }
      return res;
    } catch (error) {
      Logger.error('查询用户信息异常，原因：' + error);
    }
  }

  /**
   * 获取省市区数据
   * @returns 
   */
   getChinaRegions(){
    try{
       const filePath = path.join(process.cwd(),'src/config/china.json');
       const rawData = fs.readFileSync(filePath, 'utf-8');
       const jsonData = JSON.parse(rawData);
       return jsonData
    }catch(error){
       console.log('获取省市区数据异常，原因：') 
       console.log(error)
    }
  }
}
