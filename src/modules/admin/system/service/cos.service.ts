import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as COS from 'cos-nodejs-sdk-v5';
import { v4 as uuidv4 } from 'uuid';

/**
 * 腾讯云 COS 文件存储服务
 * 配置（写在对应环境的 yml 中）：
 *   cos:
 *     secretId: xxx
 *     secretKey: xxx
 *     bucket: your-bucket-1250000000
 *     region: ap-beijing
 *     cdnHost: https://your-bucket-1250000000.cos.ap-beijing.myqcloud.com  # 可选，默认自动拼接
 *     prefix: img                                                          # 可选，默认 img
 */
@Injectable()
export class CosService {
  private readonly logger = new Logger(CosService.name);
  private readonly client: COS;
  private readonly bucket: string;
  private readonly region: string;
  private readonly cdnHost: string;
  private readonly prefix: string;

  constructor(private readonly configService: ConfigService) {
    const secretId = this.configService.get<string>('cos.secretId');
    const secretKey = this.configService.get<string>('cos.secretKey');
    this.bucket = this.configService.get<string>('cos.bucket');
    this.region = this.configService.get<string>('cos.region');
    this.cdnHost =
      this.configService.get<string>('cos.cdnHost') ||
      `https://${this.bucket}.cos.${this.region}.myqcloud.com`;
    this.prefix = this.configService.get<string>('cos.prefix') || 'img';

    if (!secretId || !secretKey || !this.bucket || !this.region) {
      this.logger.warn(
        '腾讯云 COS 配置不完整，请在配置文件中补充 cos.secretId / cos.secretKey / cos.bucket / cos.region',
      );
    }

    this.client = new COS({
      SecretId: secretId,
      SecretKey: secretKey,
    });
  }

  /** 上传文件并返回公网 HTTPS 访问地址 */
  async uploadFile(file: Express.Multer.File): Promise<string> {
    if (!file || !file.buffer) {
      throw new Error('未收到上传文件');
    }
    if (!this.bucket || !this.region) {
      throw new Error('COS 存储未配置，请先填写 cos.bucket 和 cos.region');
    }

    const rawExt = (file.originalname || '').split('.').pop() || 'png';
    const ext = rawExt.toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
    const key = `${this.prefix}/${uuidv4()}.${ext}`;

    await new Promise<void>((resolve, reject) => {
      this.client.putObject(
        {
          Bucket: this.bucket,
          Region: this.region,
          Key: key,
          Body: file.buffer,
          Headers: {
            'Content-Type': file.mimetype || 'application/octet-stream',
          },
        },
        (err) => {
          if (err) reject(err);
          else resolve();
        },
      );
    });

    return `${this.cdnHost.replace(/\/+$/, '')}/${key}`;
  }

  /** 根据图片 URL 删除 COS 文件 */
  async deleteFile(fileKey: string): Promise<void> {
    const key = this.getKeyFromUrl(fileKey);
    if (!key) return;
    if (!this.bucket || !this.region) return;

    await new Promise<void>((resolve, reject) => {
      this.client.deleteObject(
        {
          Bucket: this.bucket,
          Region: this.region,
          Key: key,
        },
        (err) => {
          // 文件不存在时视为删除成功，避免阻塞前端移除
          if (err && err.statusCode !== 404) reject(err);
          else resolve();
        },
      );
    });
  }

  /** 从完整 URL 或纯 key 中提取 COS object key */
  getKeyFromUrl(url: string): string | null {
    if (!url) return null;
    try {
      if (!/^https?:\/\//i.test(url)) {
        return url.replace(/^\/+/, '') || null;
      }
      const parsed = new URL(url);
      return decodeURIComponent(parsed.pathname).replace(/^\/+/, '') || null;
    } catch (e) {
      return null;
    }
  }
}
