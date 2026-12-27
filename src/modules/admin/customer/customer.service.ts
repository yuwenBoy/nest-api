import { ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/typeorm';
import { Connection } from 'typeorm';

/**
 * 平台端顾客管理：仅系统管理员（userType=1）可访问，
 * 顾客数据来自 t_user(user_type=3)，关联 user_address 与 order 统计。
 */
@Injectable()
export class CustomerService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private assertPlatformAdmin(userInfo: any): void {
    if (!userInfo || Number(userInfo.userType) !== 1) {
      throw new ForbiddenException('仅平台管理员可查看顾客信息');
    }
  }

  async pageQuery(parameter: any, userInfo: any): Promise<any> {
    this.assertPlatformAdmin(userInfo);
    try {
      const page = Math.max(1, Number(parameter?.page) || 1);
      const size = Math.min(100, Math.max(1, Number(parameter?.size ?? parameter?.pageSize) || 20));
      const keyword = String(parameter?.keyword || parameter?.cname || '').trim();
      const params: any[] = [];
      let where = 'WHERE u.user_type = 3';
      if (keyword) {
        where += ` AND (u.nick_name LIKE ? OR u.cname LIKE ? OR u.phone LIKE ? OR u.username LIKE ?)`;
        const like = `%${keyword}%`;
        params.push(like, like, like, like);
      }

      const countSql = `SELECT COUNT(*) AS total FROM t_user u ${where}`;
      const countRows = await this.connection.query(countSql, params);
      const total = Number(countRows?.[0]?.total || 0);

      const listSql = `
        SELECT
          u.id,
          u.username,
          u.cname,
          u.nick_name,
          u.phone,
          u.avatar,
          u.sex,
          u.email,
          u.create_time,
          u.online_status,
          u.disabled,
          u.user_type,
          (SELECT COUNT(*) FROM \`order\` o WHERE o.user_id = u.id) AS order_count,
          (SELECT COALESCE(SUM(o.final_total), 0) FROM \`order\` o
             WHERE o.user_id = u.id AND o.order_status NOT IN (0, 6, 7, 8)) AS total_spend,
          (SELECT MAX(o.created_at) FROM \`order\` o WHERE o.user_id = u.id) AS last_order_time,
          (SELECT COUNT(*) FROM user_address a
             WHERE a.profile_user_id = u.id AND a.deleted_at IS NULL) AS address_count
        FROM t_user u
        ${where}
        ORDER BY u.id DESC
        LIMIT ? OFFSET ?
      `;
      const content = await this.connection.query(listSql, [...params, size, (page - 1) * size]);
      return {
        content,
        page,
        size,
        totalElements: total,
        totalPage: Math.ceil(total / size),
      };
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      throw new HttpException('查询顾客列表失败', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async detail(customerId: number, userInfo: any): Promise<any> {
    this.assertPlatformAdmin(userInfo);
    const id = Number(customerId);
    if (!id || Number.isNaN(id)) {
      throw new HttpException('顾客ID无效', HttpStatus.BAD_REQUEST);
    }
    const users = await this.connection.query(
      `SELECT id, username, cname, nick_name, phone, avatar, sex, email, address,
              create_time, online_status, disabled, user_type
       FROM t_user WHERE id = ? AND user_type = 3`,
      [id],
    );
    if (!users?.length) {
      throw new NotFoundException('顾客不存在');
    }
    const addresses = await this.connection.query(
      `SELECT id, receiver, phone, province, city, area, detail_address, is_default, created_at
       FROM user_address WHERE profile_user_id = ? AND deleted_at IS NULL
       ORDER BY is_default DESC, id DESC`,
      [id],
    );
    const orders = await this.connection.query(
      `SELECT id, order_no, store_id, store_name, address_name, address_phone, address_detail,
              goods_total, delivery_fee, discount, final_total, pay_status, order_status,
              created_at, pay_time, cancel_reason
       FROM \`order\` WHERE user_id = ? ORDER BY created_at DESC LIMIT 30`,
      [id],
    );
    return {
      ...users[0],
      addresses,
      orders,
    };
  }
}
