import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'child_process';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, isAbsolute, join, resolve } from 'path';
import { Response } from 'express';

export interface BackupItem {
  fileName: string;
  size: number;
  sizeText: string;
  createdAt: string;
}

export interface AutoBackupSettings {
  enabled: boolean;
  mode: 'daily' | 'interval';
  runHour: number;
  intervalHours: number;
  keepCount: number;
  createdAt: string;
  lastRunAt: string | null;
  lastResult: string | null;
  lastError: string | null;
  nextRunAt: string | null;
}

const DEFAULT_SETTINGS: Omit<AutoBackupSettings, 'createdAt' | 'nextRunAt'> = {
  enabled: true,
  mode: 'daily',
  runHour: 3,
  intervalHours: 24,
  keepCount: 10,
  lastRunAt: null,
  lastResult: null,
  lastError: null,
};

@Injectable()
export class BackupService implements OnModuleInit, OnModuleDestroy {
  private readonly backupDir: string;
  private readonly mysqldumpPath: string;
  private readonly settingsFile: string;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly config: ConfigService) {
    const dir = this.config.get<string>('admin.backup.dir') || 'backup';
    this.backupDir = isAbsolute(dir) ? dir : resolve(process.cwd(), dir);
    if (!existsSync(this.backupDir)) {
      mkdirSync(this.backupDir, { recursive: true });
    }
    this.mysqldumpPath =
      this.config.get<string>('admin.backup.mysqldump') || this.detectMysqldump();
    this.settingsFile = join(this.backupDir, '.auto-backup-settings.json');
  }

  onModuleInit() {
    // 每 30 秒检查一次是否到达自动备份时间
    this.timer = setInterval(() => {
      void this.tick();
    }, 30 * 1000);
    // 启动后延迟 5 秒检查一次，便于开机后补跑当日备份
    setTimeout(() => void this.tick(), 5000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 自动探测 mysqldump 可执行文件 */
  private detectMysqldump(): string {
    const candidates = [
      'C:/Program Files/MySQL/MySQL Server 8.0/bin/mysqldump.exe',
      'C:/Program Files/MySQL/MySQL Server 8.4/bin/mysqldump.exe',
      'C:/Program Files/MySQL/MySQL Server 5.7/bin/mysqldump.exe',
      'C:/Program Files/MySQL/bin/mysqldump.exe',
      'D:/Tools/MySQL/bin/mysqldump.exe',
    ];
    for (const p of candidates) {
      if (existsSync(p)) return p;
    }
    return 'mysqldump';
  }

  private assertAdmin(user: any): void {
    if (!user || Number(user.userType) !== 1) {
      throw new ForbiddenException('仅平台管理员可操作数据库备份');
    }
  }

  /** 校验文件名，防止路径穿越 */
  private resolveBackupFile(fileName: string): string {
    if (
      !fileName ||
      typeof fileName !== 'string' ||
      !/^[A-Za-z0-9_.-]+\.sql$/.test(fileName) ||
      fileName.includes('..')
    ) {
      throw new BadRequestException('非法的备份文件名');
    }
    const full = resolve(this.backupDir, fileName);
    if (dirname(full) !== resolve(this.backupDir)) {
      throw new BadRequestException('非法的备份文件名');
    }
    return full;
  }

  private formatSize(bytes: number): string {
    bytes = Number(bytes);
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }

  private toItem(fileName: string, stat: ReturnType<typeof statSync>): BackupItem {
    return {
      fileName,
      size: Number(stat.size),
      sizeText: this.formatSize(Number(stat.size)),
      createdAt: stat.mtime.toISOString(),
    };
  }

  /** 读取自动备份设置 */
  private readSettings(): AutoBackupSettings {
    let saved: any = {};
    if (existsSync(this.settingsFile)) {
      try {
        saved = JSON.parse(readFileSync(this.settingsFile, 'utf8'));
      } catch {
        saved = {};
      }
    }
    return {
      ...DEFAULT_SETTINGS,
      createdAt: saved.createdAt || new Date().toISOString(),
      enabled:
        saved.enabled === undefined
          ? DEFAULT_SETTINGS.enabled
          : saved.enabled === true,
      mode: saved.mode === 'interval' ? 'interval' : 'daily',
      runHour: Number.isFinite(Number(saved.runHour))
        ? Math.min(23, Math.max(0, Math.floor(Number(saved.runHour))))
        : 3,
      intervalHours: Number.isFinite(Number(saved.intervalHours))
        ? Math.min(72, Math.max(1, Math.floor(Number(saved.intervalHours))))
        : 24,
      keepCount: Number.isFinite(Number(saved.keepCount))
        ? Math.min(100, Math.max(1, Math.floor(Number(saved.keepCount))))
        : 10,
      lastRunAt: saved.lastRunAt || null,
      lastResult: saved.lastResult || null,
      lastError: saved.lastError || null,
      nextRunAt: null,
    };
  }

  private writeSettings(s: AutoBackupSettings): void {
    writeFileSync(this.settingsFile, JSON.stringify(s, null, 2), { encoding: 'utf8' });
  }

  /** 计算下次自动备份时间 */
  private computeNextRun(s: AutoBackupSettings, now: Date): Date {
    if (s.mode === 'daily') {
      const next = new Date(now);
      next.setHours(s.runHour, 0, 0, 0);
      if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
      return next;
    }
    const base = s.lastRunAt ? new Date(s.lastRunAt) : new Date(s.createdAt);
    const next = new Date(base.getTime() + s.intervalHours * 3600 * 1000);
    if (next.getTime() <= now.getTime()) {
      return new Date(now.getTime() + s.intervalHours * 3600 * 1000);
    }
    return next;
  }

  /** 判断是否到达自动备份触发点（含每日错过补跑） */
  private shouldRunAuto(s: AutoBackupSettings, now: Date): boolean {
    if (!s.enabled) return false;
    if (s.mode === 'daily') {
      const todayRun = new Date(now);
      todayRun.setHours(s.runHour, 0, 0, 0);
      if (now.getTime() < todayRun.getTime()) return false;
      const last = s.lastRunAt ? new Date(s.lastRunAt) : null;
      return !last || last.getTime() < todayRun.getTime();
    }
    const base = s.lastRunAt ? new Date(s.lastRunAt) : new Date(s.createdAt);
    return now.getTime() >= base.getTime() + s.intervalHours * 3600 * 1000;
  }

  /** 定时器回调 */
  private async tick(): Promise<void> {
    if (this.running) return;
    const s = this.readSettings();
    if (!this.shouldRunAuto(s, new Date())) return;
    this.running = true;
    try {
      const item = await this.executeDump();
      s.lastRunAt = new Date().toISOString();
      s.lastResult = item.fileName;
      s.lastError = null;
      this.writeSettings(s);
      if (s.keepCount > 0) this.pruneOldBackups(s.keepCount);
    } catch (err: any) {
      s.lastRunAt = new Date().toISOString();
      s.lastError = String(err?.message || err).slice(0, 300);
      this.writeSettings(s);
    } finally {
      this.running = false;
    }
  }

  /** 按保留份数清理最早的 .sql 备份 */
  private pruneOldBackups(keepCount: number): void {
    const items: { full: string; mtime: number }[] = [];
    for (const name of readdirSync(this.backupDir)) {
      if (!name.endsWith('.sql')) continue;
      try {
        const full = this.resolveBackupFile(name);
        const stat = statSync(full);
        if (stat.isFile()) items.push({ full, mtime: stat.mtimeMs });
      } catch {
        // 忽略异常文件名
      }
    }
    items.sort((a, b) => b.mtime - a.mtime);
    for (const old of items.slice(keepCount)) {
      try {
        unlinkSync(old.full);
      } catch {
        // 忽略删除失败
      }
    }
  }

  /** 读取自动备份设置（对外） */
  getSettings(user: any): AutoBackupSettings {
    this.assertAdmin(user);
    const s = this.readSettings();
    s.nextRunAt = s.enabled ? this.computeNextRun(s, new Date()).toISOString() : null;
    return s;
  }

  /** 保存自动备份设置 */
  saveSettings(user: any, body: any): AutoBackupSettings {
    this.assertAdmin(user);
    const s = this.readSettings();
    if (body.enabled !== undefined) {
      const wasEnabled = s.enabled;
      s.enabled = body.enabled === true;
      if (s.enabled && !wasEnabled && s.mode === 'interval' && !s.lastRunAt) {
        s.createdAt = new Date().toISOString();
      }
    }
    if (body.mode !== undefined) {
      if (body.mode !== 'daily' && body.mode !== 'interval') {
        throw new BadRequestException('自动备份模式不合法');
      }
      s.mode = body.mode;
    }
    if (body.runHour !== undefined) {
      const h = Number(body.runHour);
      if (!Number.isInteger(h) || h < 0 || h > 23) {
        throw new BadRequestException('备份时间小时需在 0-23 之间');
      }
      s.runHour = h;
    }
    if (body.intervalHours !== undefined) {
      const h = Number(body.intervalHours);
      if (!Number.isInteger(h) || h < 1 || h > 72) {
        throw new BadRequestException('备份间隔需在 1-72 小时之间');
      }
      s.intervalHours = h;
    }
    if (body.keepCount !== undefined) {
      const n = Number(body.keepCount);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        throw new BadRequestException('保留份数需在 1-100 之间');
      }
      s.keepCount = n;
      this.pruneOldBackups(n);
    }
    this.writeSettings(s);
    s.nextRunAt = s.enabled ? this.computeNextRun(s, new Date()).toISOString() : null;
    return s;
  }

  /** 获取备份列表 */
  async list(user: any) {
    this.assertAdmin(user);
    const items: BackupItem[] = [];
    let totalSize = 0;
    for (const name of readdirSync(this.backupDir)) {
      if (!name.endsWith('.sql')) continue;
      const full = this.resolveBackupFile(name);
      const stat = statSync(full);
      if (!stat.isFile()) continue;
      items.push(this.toItem(name, stat));
      totalSize += Number(stat.size);
    }
    items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return {
      items,
      total: items.length,
      totalSize,
      totalSizeText: this.formatSize(totalSize),
      backupDir: this.backupDir,
      mysqldump: this.mysqldumpPath,
      settings: this.getSettings(user),
    };
  }

  /** 执行 mysqldump，返回备份文件信息 */
  private async executeDump(): Promise<BackupItem> {
    const host = this.config.get<string>('db.mysql.host') || 'localhost';
    const port = this.config.get<number>('db.mysql.port') || 3306;
    const dbUser = this.config.get<string>('db.mysql.username') || 'root';
    const password = this.config.get<string>('db.mysql.password') || '';
    const database = this.config.get<string>('db.mysql.database') || 'zj_db_system';
    if (!/^[A-Za-z0-9_]+$/.test(database)) {
      throw new BadRequestException('数据库名配置不合法');
    }

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_` +
      `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const fileName = `${database}_${stamp}.sql`;
    const filePath = resolve(this.backupDir, fileName);

    // 使用临时 defaults-extra-file 传密码，避免密码出现在进程命令行/日志中
    const cnfPath = join(
      tmpdir(),
      `mysql-backup-${Date.now()}-${Math.random().toString(36).slice(2)}.cnf`,
    );
    const escape = (v: string) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    writeFileSync(
      cnfPath,
      `[client]\nhost=${host}\nport=${port}\nuser=${escape(dbUser)}\npassword=${escape(password)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );

    const args = [
      `--defaults-extra-file=${cnfPath}`,
      '--default-character-set=utf8mb4',
      '--single-transaction',
      '--quick',
      '--routines',
      '--triggers',
      '--hex-blob',
      `--result-file=${filePath}`,
      database,
    ];

    try {
      await new Promise<void>((resolvePromise, rejectPromise) => {
        execFile(this.mysqldumpPath, args, { timeout: 5 * 60 * 1000 }, (err, _stdout, stderr) => {
          if (err) {
            const msg = String(stderr || err.message || err)
              .replace(/password=[^\s]*/gi, 'password=***')
              .slice(0, 500);
            rejectPromise(new InternalServerErrorException(`数据库备份失败：${msg}`));
          } else {
            resolvePromise();
          }
        });
      });
      if (!existsSync(filePath) || Number(statSync(filePath).size) === 0) {
        throw new InternalServerErrorException('数据库备份失败：未生成有效备份文件');
      }
      return this.toItem(fileName, statSync(filePath));
    } finally {
      try {
        unlinkSync(cnfPath);
      } catch {
        // 忽略临时文件清理失败
      }
    }
  }

  /** 执行一次全库备份 */
  async create(user: any): Promise<BackupItem> {
    this.assertAdmin(user);
    const item = await this.executeDump();
    const s = this.readSettings();
    if (s.enabled && s.keepCount > 0) this.pruneOldBackups(s.keepCount);
    return item;
  }

  /** 下载指定备份文件 */
  download(user: any, fileName: string, res: Response): void {
    this.assertAdmin(user);
    const full = this.resolveBackupFile(fileName);
    if (!existsSync(full)) {
      throw new NotFoundException('备份文件不存在');
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    createReadStream(full).pipe(res);
  }

  /** 删除指定备份文件 */
  delete(user: any, fileName: string): { deleted: boolean } {
    this.assertAdmin(user);
    const full = this.resolveBackupFile(fileName);
    if (!existsSync(full)) {
      throw new NotFoundException('备份文件不存在');
    }
    unlinkSync(full);
    return { deleted: true };
  }
}
