// common/guard/auth.guard.ts

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  CanActivate,
  ExecutionContext,
  Logger,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/typeorm';
import { Connection } from 'typeorm';
import { getUrlQuery } from '../../../utils/url';
import { AuthService } from '../../admin/system/service/auth.service';
import { StoreEntity } from '../../../entities/store/store.entity';
@Injectable()
// 门店过滤器
export class AuthStoreFilterGuard implements CanActivate {
  constructor(
    private readonly authService: AuthService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  // context 请求的(Response/Request)的引用
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const logger: Logger = new Logger('auth.store.guard.ts');
    logger.log('store过滤器开始验证...');
    // 获取请求对象
    const request = context.switchToHttp().getRequest();
    // 获取请求头中的token字段
    const token =
      context.switchToRpc().getData().headers.authorization ||
      context.switchToHttp().getRequest().body.authorization ||
      getUrlQuery(request.url, 'authorization');
    const userInfo = this.authService.verifyToken(token);
    logger.log(
      'store过滤器开始验证token成功,userInfo...' + JSON.stringify(userInfo),
    );
    request.user = userInfo;
    let userType = parseInt(request.user.userType);
    if (userType === 1) {
      request.storeQuery = {};
      request.queryParams = {};
      request.currentStoreId = null; // 平台用户没有门店
    } else {
      const storeIdFromHeader = Array.isArray(request.headers['x-store-id'])
        ? request.headers['x-store-id'][0]
        : request.headers['x-store-id'];
      // 商家用户：必须验证门店属于当前登录公司的 business_id，防止伪造请求头越权
      if (!storeIdFromHeader || !Number(storeIdFromHeader)) {
        throw new BadRequestException('Header缺少X-Store-Id，请先选择当前门店');
      }
      const store = await this.connection.getRepository(StoreEntity).findOne({
        where: { id: Number(storeIdFromHeader) },
      });
      if (
        !store ||
        Number(store.business_id) !== Number(request.user.business_id)
      ) {
        throw new ForbiddenException('所选门店不属于当前商家，请重新切换门店');
      }
      request.currentStoreId = store.id; // 商家用户有门店
      request.storeQuery = { store_id: store.id };
      request.queryParams = { store_id: store.id };
    }
    return true;
  }
}
