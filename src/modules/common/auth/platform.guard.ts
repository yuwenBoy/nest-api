import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { AuthService } from '../../admin/system/service/auth.service';

/** 仅平台管理员（userType=1）可访问；需配合 AuthGuard 或在无 req.user 时自行验签 */
@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    let user = request.user;
    if (!user) {
      const token =
        request.headers?.authorization || request.body?.authorization;
      user = this.authService.verifyToken(token);
      if (user) request.user = user;
    }
    if (Number(user?.userType) !== 1) {
      throw new ForbiddenException('仅平台管理员可访问');
    }
    return true;
  }
}
