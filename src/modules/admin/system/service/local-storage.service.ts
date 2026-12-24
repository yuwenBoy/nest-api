import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v4 as uuidv4 } from 'uuid';
import * as fs from 'fs';
import * as path from 'path';
import { Request } from 'express';

/**
 * 本地磁盘图片存储服务
 * 复用 admin.file.location / admin.file.serveRoot 配置，与 main.ts 的静态资源挂载保持一致。
 * 上传后返回带当前请求 host 的完整 URL，后台及局域网内可直接预览。
 */
@Injectable()
export class LocalStorageService {
  private readonly logger = new Logger(LocalStorageService.name);
  private readonly uploadDir: string;
  private readonly serveRoot: string;

  constructor(private readonly configService: ConfigService) {
    const location = this.configService.get<string>('admin.file.location') || 'upload';
    this.uploadDir = path.isAbsolute(location)
      ? location
      : path.resolve(process.cwd(), location);
    const rawRoot = this.configService.get<string>('admin.file.serveRoot') || '/upload';
    this.serveRoot = rawRoot.startsWith('/') ? rawRoot : `/${rawRoot}`;
    fs.mkdirSync(this.uploadDir, { recursive: true });
    this.logger.log(`本地图片存储目录：${this.uploadDir}，访问前缀：${this.serveRoot}`);
  }

  /** 上传文件并返回可访问的完整 URL */
  async uploadFile(file: Express.Multer.File, req?: Request): Promise<string> {
    if (!file || !file.buffer) {
      throw new Error('未收到上传文件');
    }

    const rawExt = (file.originalname || '').split('.').pop() || 'png';
    const ext = rawExt.toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
    const filename = `${uuidv4()}.${ext}`;
    const fullPath = path.join(this.uploadDir, 'img', filename);

    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    await fs.promises.writeFile(fullPath, file.buffer);

    const origin = req ? `${req.protocol}://${req.get('host')}` : '';
    return `${origin}${this.serveRoot.replace(/\/+$/, '')}/img/${filename}`;
  }

  /** 根据图片 URL 删除本地文件 */
  async deleteFile(imageUrl: string): Promise<void> {
    const key = this.getKeyFromUrl(imageUrl);
    if (!key) return;

    const fullPath = path.resolve(this.uploadDir, key);
    // 防止路径穿越，只允许删除存储目录内的文件
    if (!fullPath.startsWith(this.uploadDir + path.sep)) return;

    await fs.promises.unlink(fullPath).catch(() => {});
  }

  /** 从 URL 或相对路径提取相对于存储目录的 key */
  getKeyFromUrl(url: string): string | null {
    if (!url) return null;
    try {
      let pathname = url;
      if (/^https?:\/\//i.test(url)) {
        pathname = new URL(url).pathname;
      }
      const prefix = this.serveRoot.replace(/\/+$/, '');
      if (pathname.startsWith(prefix + '/')) {
        pathname = pathname.slice(prefix.length);
      }
      return decodeURIComponent(pathname).replace(/^\/+/, '') || null;
    } catch (e) {
      return null;
    }
  }
}
