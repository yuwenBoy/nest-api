// src/operation-log/operation-log.interceptor.ts
import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  HttpException,
} from '@nestjs/common';
import { Observable, throwError } from 'rxjs';
import { tap, catchError } from 'rxjs/operators';
import { OperationLogService } from './operation-log.service';
import { Request } from 'express';
import { OperationLogEntity } from '../entities/admin/t_operation_log.entity';
import { User } from '../common/types/user.type';
import { SKIP_LOG_METADATA } from '../common/decorators/skip-log.decorator';
import { Reflector } from '@nestjs/core';
import { formatDate } from '../utils/date';

/**
 * 不记录操作日志的高频查询/轮询接口。
 * 规则：只记录有业务变更意义的写操作；异常请求无论路径均记录，便于排查。
 */
const IGNORE_PATH_RULES: RegExp[] = [
  /\/get[A-Z]/,
  /\/query[A-Z]/,
  /\/search[A-Z]/,
  /\/check[A-Z]/,
  /\/list$/i,
  /\/detail(\/|$)/i,
  /\/pageQuery$/i,
  /\/statistics$/i,
  /\/count$/i,
  /\/storeList$/i,
  /\/categoryList$/i,
  /\/auth\/(updateToken|sendCode|authcode)$/i,
  /\/ip\/(ipLocation|searchAddress)$/i,
];

const HEADER_WHITELIST = [
  'user-agent',
  'x-app-type',
  'x-real-ip',
  'x-forwarded-for',
];

const SENSITIVE_KEY = /(pass|pwd|secret|token|authorization|cookie|captcha|idcard|id_card)/i;
const SENSITIVE_CODE_KEY = /^(code|smscode|verifycode|authcode)$/i;
const PHONE_KEY = /(phone|mobile)/i;
const MAX_STRING = 2000;

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}...(truncated)` : value;
}

function maskPhone(value: any): any {
  if (typeof value === 'string' && /^1\d{10}$/.test(value)) {
    return `${value.slice(0, 3)}****${value.slice(7)}`;
  }
  return '***';
}

/** 递归脱敏，避免密码 / 验证码 / Token / 手机号落库 */
function sanitize(value: any, isRequest: boolean, depth = 0): any {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[max-depth]';

  if (typeof value === 'string') {
    return truncate(value, MAX_STRING);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitize(item, isRequest, depth + 1));
  }
  if (typeof value === 'object') {
    const result: Record<string, any> = {};
    for (const [key, item] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) {
        result[key] = '***';
      } else if (SENSITIVE_CODE_KEY.test(key) && isRequest) {
        result[key] = '***';
      } else if (PHONE_KEY.test(key)) {
        result[key] = maskPhone(item);
      } else {
        result[key] = sanitize(item, isRequest, depth + 1);
      }
    }
    return result;
  }
  return String(value);
}

@Injectable()
export class OperationLogInterceptor implements NestInterceptor {
  constructor(
    private readonly logService: OperationLogService,
    private readonly reflector: Reflector,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<any>> {
    const request = context.switchToHttp().getRequest<Request>();
    const { method, originalUrl, ip, headers } = request;
    const rawUser = (request.user || {}) as User & {
      phone?: string;
      userId?: number;
      username?: string;
    };

    // 检查是否被标记为跳过日志
    const skipLog =
      this.reflector.get<boolean>(SKIP_LOG_METADATA, context.getHandler()) ||
      this.reflector.get<boolean>(SKIP_LOG_METADATA, context.getClass());
    if (skipLog) {
      return next.handle();
    }

    const startTime = Date.now();
    // 在参数校验管道改写 request.body 之前，先抓取一份脱敏快照
    const bodySnapshot = sanitize(request.body || {}, true);

    // 获取客户端的真实 IP 地址
    let clientIp: string = ip;
    if (headers['x-real-ip']) {
      clientIp = headers['x-real-ip'] as string;
    } else if (headers['x-forwarded-for']) {
      const forwardedFor = headers['x-forwarded-for'] as string | string[];
      clientIp = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor;
    }

    const base = {
      method,
      originalUrl,
      clientIp,
      headers,
      user: rawUser,
      startTime,
      bodySnapshot,
      request: context.switchToHttp().getResponse(),
    };

    const saveErrorLog = (err: any) => {
      const status = err instanceof HttpException ? err.getStatus() : 500;
      const log = this.buildLog(base, {
        isError: true,
        statusCode: status,
        errorStack: truncate(
          `${status} ${err?.message || String(err)}\n${
            typeof err?.stack === 'string'
              ? err.stack.split('\n').slice(0, 8).join('\n')
              : ''
          }`,
          4000,
        ),
        response: null,
      });
      if (log) {
        this.logService.save(log).catch((e) => {
          console.error('日志保存失败:', e);
        });
      }
    };

    return next.handle().pipe(
      tap((response) => {
        const httpStatus = context.switchToHttp().getResponse().statusCode;
        const isError = response?.code !== 0 || httpStatus >= 400;
        const statusCode = isError ? httpStatus : 200;
        const log = this.buildLog(base, {
          isError,
          statusCode,
          errorStack: isError
            ? truncate(JSON.stringify(sanitize(response, false)), 4000)
            : null,
          response,
        });
        if (log) {
          this.logService.save(log).catch((e) => {
            console.error('日志保存失败:', e);
          });
        }
      }),
      catchError((err) => {
        saveErrorLog(err);
        return throwError(() => err);
      }),
    );
  }

  private buildLog(
    base: {
      method: string;
      originalUrl: string;
      clientIp: string;
      headers: any;
      user: User & { phone?: string; userId?: number; username?: string };
      startTime: number;
      bodySnapshot: any;
      request: any;
    },
    extra: {
      isError: boolean;
      statusCode: number;
      errorStack: string | null;
      response: any;
    },
  ): OperationLogEntity | null {
    const {
      method,
      originalUrl,
      clientIp,
      headers,
      user,
      startTime,
      bodySnapshot,
      request,
    } = base;
    const { isError, statusCode, errorStack, response } = extra;

    // 只记录重要接口（写操作）；异常一律记录
    if (!isError && !this.shouldLog(method, originalUrl)) {
      return null;
    }

    const log = new OperationLogEntity();
    log.operator = String(
      user?.username || user?.phone || user?.userId || 'Anonymous',
    );
    log.userId = (user as any)?.id ?? (user as any)?.userId ?? null;
    log.userType = user?.userType ?? null;
    log.appType = this.getAppType(headers['x-app-type'] as string);
    log.errorStack = errorStack;
    log.businessId = this.extractBusinessId(request, response);
    log.logLevel = statusCode >= 500 ? 3 : statusCode >= 400 || isError ? 2 : 1;
    log.operationType = method;
    log.operationContent = `${method} ${originalUrl}`.slice(0, 255);
    log.requestMethod = method;
    log.requestPath = originalUrl.slice(0, 255);
    log.requestParams = truncate(JSON.stringify(bodySnapshot), 4000);
    log.clientIp = clientIp;
    log.userAgent = headers['user-agent'];
    log.responseData = truncate(
      JSON.stringify(sanitize(response || {}, false)),
      8000,
    );
    log.operationTime = formatDate(new Date());
    log.duration = Date.now() - startTime;
    log.statusCode = statusCode;

    // 请求头只留白名单，绝不记录 authorization / cookie
    const safeHeaders: Record<string, any> = {};
    for (const key of HEADER_WHITELIST) {
      if (headers[key]) safeHeaders[key] = headers[key];
    }
    log.requestHeaders = JSON.stringify(safeHeaders);

    return log;
  }

  /** 判断是否为值得留痕的重要接口 */
  private shouldLog(method: string, url: string): boolean {
    const upper = (method || '').toUpperCase();
    if (upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS') {
      return false;
    }
    const path = (url || '').split('?')[0];
    if (IGNORE_PATH_RULES.some((rule) => rule.test(path))) {
      return false;
    }
    return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(upper);
  }

  // 获取应用类型
  private getAppType(header?: string): number {
    const map: Record<string, number> = {
      merchant: 2,
      admin: 1,
      customer: 3,
      rider: 4,
      '1': 1,
      '2': 2,
      '3': 3,
      '4': 4,
    };
    return map[header?.toLowerCase()] || 0;
  }

  // 提取业务ID（数据库列为 int，只保留数字 ID）
  private extractBusinessId(req: Request, res: any): string | null {
    const candidates = [
      res?.data?.orderId,
      res?.data?.id,
      req.params?.orderId,
      req.params?.id,
      req.body?.orderId,
      req.body?.id,
      req.query?.orderId,
    ];
    for (const value of candidates) {
      if (value === undefined || value === null) continue;
      const text = String(value);
      if (/^\d+$/.test(text)) return text;
    }
    return null;
  }
}
