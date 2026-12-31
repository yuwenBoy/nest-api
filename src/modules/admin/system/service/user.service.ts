import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectEntityManager, InjectRepository } from '@nestjs/typeorm';
import { DeptEntity } from '../../../../entities/admin/dept.entity';
import { PositionEntity } from '../../../../entities/admin/position.entity';
import { Brackets, EntityManager, In, Repository } from 'typeorm';
import { UserRoleService } from './userRole.service';
import { compareSync, hashSync } from 'bcryptjs';
import { UserEntity } from '../../../../entities/admin/t_user.entity';
import { PageListVo } from '../../../common/page/pageList';
import { DisabledDto } from '../dto/user/disabled.dto';
import { UpdateUserPwdDto } from '../dto/user/updateUserPwd.dto';
import { ConfigService } from '@nestjs/config';

import xlsx from 'node-xlsx';
import { plainToInstance } from 'class-transformer';
import { BusinessEntity } from '../../../../entities/business/business.entity';
import { StoreEntity } from '../../../../entities/store/store.entity';
import { UserInfoDto } from '../dto/user/userInfo.dto';
import { UserTypeEnum } from '../../../../enum/admin_enum';
import { assertStoreAccess, toPositiveInt } from '../../../../utils/store-access';

@Injectable()
export class UserService {
  // 使用InjectRespository装饰器并引入Repository这样就可以使用typeorm的操作了
  constructor(
    @InjectRepository(UserEntity)
    private readonly userRepository: Repository<UserEntity>,
    @InjectEntityManager()
    private readonly userManager: EntityManager,
    private readonly userRoleService: UserRoleService,
    private readonly config: ConfigService,
  ) {}

  /**
   * 查询用户分页列表
   * @param parameter 查询条件
   * @returns list
   */
  async pageQuery(parameter: any, userInfo: UserInfoDto): Promise<PageListVo> {
    try {
      const [pageIndex, pageSize] = [parameter.page, parameter.size];
      let qb = await this.userRepository
        .createQueryBuilder('user')
        .innerJoinAndMapOne(
          'user.dept_id',
          DeptEntity,
          'dept',
          'user.dept_id=dept.id',
        )
        .innerJoinAndMapOne(
          'user.position_id',
          PositionEntity,
          'posi',
          'user.position_id=posi.id',
        )
        .where(
          new Brackets((qb) => {
            if (parameter.cname) {
              return qb.where(
                'user.cname LIKE :cname or user.phone LIKE :phone or user.email LIKE :email',
                {
                  cname: `%${parameter.cname}%`,
                  phone: `%${parameter.cname}%`,
                  email: `%${parameter.cname}%`,
                },
              );
            } else {
              return qb;
            }
          }),
        )
        .andWhere(
          new Brackets((qb) => {
            if (parameter.disabled) {
              return qb.andWhere('user.disabled=:disabled', {
                disabled: parameter.disabled,
              });
            } else {
              return qb;
            }
          }),
        )
        .andWhere(
          new Brackets((qb) => {
            if (parameter.deptId) {
              return qb.andWhere('user.dept_id=:deptId', {
                deptId: parameter.deptId,
              });
            } else {
              return qb;
            }
          }),
        )
        .andWhere(
          new Brackets((qb) => {
            if (userInfo.userType === UserTypeEnum.BUSINESSUSER) {
              return qb.where('user.business_id=:business_id', {
                business_id: userInfo.business_id,
              });
            } else {
              return qb;
            }
          }),
        )
        //   .andWhere(
        //     new Brackets((qb) => {
        //       if (userInfo.userType===UserTypeEnum.BUSINESSUSER) {
        //         return qb.where('user.user_type=:user_type', {
        //             user_type:UserTypeEnum.STOREUSER,
        //           });
        //       } else {
        //         return qb;
        //       }
        //     }),
        //   )
        .orderBy(`user.${parameter.sort}`, 'DESC')
        .addOrderBy('user.create_time', 'DESC')
        .skip((pageIndex - 1) * Number(pageSize))
        .take(pageSize);

      const [data, count] = await qb.getManyAndCount();
      return {
        ...{ content: data },
        page: pageIndex,
        size: pageSize,
        totalElements: count,
        totalPage: Math.ceil(count / pageSize),
      };
    } catch (error) {
      Logger.error(`查询用户分页列表失败，原因：${JSON.stringify(error)}`);
    }
  }

  /**
   * 设置用户状态
   * @param parameter id、disabled
   * @param updateBy 更新人
   * @returns 设置成功与失败
   */
  async updateDisabledById(
    parameter: DisabledDto,
    updateBy: string,
  ): Promise<any> {
    Logger.log(
      `用户管理服务层【updateDisabledById】方法接受参数：${JSON.stringify(
        parameter,
      )}`,
    );
    try {
      if (parameter.id <= 0) {
        return '参数错误，请检查。';
      } else {
        if (parameter.disabled > 0) {
          let result = await this.userRepository
            .createQueryBuilder()
            .update(UserEntity)
            .set({ disabled: parameter.disabled, update_by: updateBy })
            .where('id = :id', { id: parameter.id })
            .execute();
          return result.affected == 1 ? true : false;
        } else {
          return '参数错误，请检查。';
        }
      }
    } catch (error) {
      Logger.error(`用户状态设置失败，原因：${JSON.stringify(error)}`);
      return '用户状态设置失败，原因' + error;
    }
  }

  /**
   * 修改密码
   * @param parameter oldPassword new Password
   * @param 当前用户
   * @returns 修改成功与失败
   */
  async updateUserPwd(
    parameter: UpdateUserPwdDto,
    userInfo: any,
  ): Promise<any> {
    Logger.log(
      `用户管理服务层【updateUserPwd】方法接受参数：${JSON.stringify(
        parameter,
      )}`,
    );
    try {
      if (userInfo.id > 0) {
        let user = await this.userRepository.findOne({
          where: { id: userInfo.id },
        });
        if (user) {
          if (compareSync(parameter.oldPassword, user.password)) {
            let transformPass = hashSync(parameter.newPassword, 11);
            let result = await this.userRepository
              .createQueryBuilder()
              .update(UserEntity)
              .set({
                password: transformPass,
                update_by: user.username,
              })
              .where('id = :id', { id: user.id })
              .execute();
            return result.affected ? true : false;
          } else {
            return '旧密码错误，请重新输入。';
          }
          // 1.验证旧密码是否正确
          // 2.修改密码
        } else {
          // 用户不存在；
          return '当前用户不存在，修改密码失败。';
        }
      }
    } catch (error) {
      Logger.error(`修改密码失败，原因：${JSON.stringify(error)}`);
      return '修改密码失败，原因' + error;
    }
  }

  /**
   * 非平台账号修改本人基本资料（只允许安全字段，且只能改自己）
   */
  async updateSelfProfile(parameter: any, userInfo: UserInfoDto): Promise<any> {
    try {
      const allowed = ['username', 'cname', 'nick_name', 'phone', 'email', 'sex', 'avatar', 'birthday'];
      const patch: any = {};
      allowed.forEach((key) => {
        if (parameter && parameter[key] !== undefined) {
          patch[key] = parameter[key];
        }
      });
      if (!Object.keys(patch).length) {
        return '没有可更新的内容';
      }
      patch.update_by = userInfo.username;
      const result = await this.userRepository.update({ id: userInfo.id }, patch);
      return result.affected ? true : false;
    } catch (error) {
      Logger.error(`【修改个人信息】请求失败：${JSON.stringify(error)}`);
      return '修改个人信息失败，原因：' + error;
    }
  }

  /**
   * 新增|编辑 用户
   * @param parameter 参数
   * @returns 布尔类型
   */
  async save(parameter: any, userName: string): Promise<any> {
    Logger.log(
      `用户管理服务层【save】方法接受参数:${JSON.stringify(parameter)}`,
    );
    try {
      if (!parameter.id) {
        const { username } = parameter;
        const existUser = await this.userRepository.exist({
          where: { username },
        });
        if (existUser) {
          return '用户账号已存在';
        }
        parameter.create_by = userName;
      } else {
        parameter.update_by = userName;
      }
      const password = this.config.get<string>('user.initialPassword');
      const transformPass = hashSync(password, 11);
      parameter.password = transformPass;
      // 必须用save 更新时间才生效
      let res = await this.userRepository.save(parameter);
      if (res.id > 0) {
        return true;
      } else {
        return `${parameter.id > 0 ? '修改' : '新增'}用户失败，原因：`;
      }
    } catch (error) {
      Logger.error(`【新增|编辑】用户请求失败：${JSON.stringify(error)}`);
      return `${parameter.id > 0 ? '修改' : '新增'}用户失败，原因：` + error;
    }
  }

  /**
   * 批量删除用户
   * @param ids 用户id
   * @returns
   */
  async delete(ids: any): Promise<any> {
    Logger.log(`【批量删除用户】请求参数：${JSON.stringify(ids)}`);
    try {
      let userRoleModal = await this.userRoleService.getRoleIdsByUserIds(ids);
      let username = userRoleModal
        .map((r) => {
          return r.username;
        })
        .toString();
      if (userRoleModal.length > 0) {
        return `账号【${username}】已关联角色，删除失败。`;
      }
      let a = await this.userRepository.delete(ids);
      Logger.log(`【批量删除用户】删除返回数据：${JSON.stringify(a)}`);
      if (a.affected == 0) {
        return false;
      } else {
        return true;
      }
    } catch (error) {
      Logger.log(`【批量删除用户】请求失败：${JSON.stringify(error)}`);
      return false;
    }
  }

  /**
   * 根据用户名获取用户信息
   * @param account 用户名
   * @returns 返回单个用户信息
   */
  async getUserAccout(account: string): Promise<UserEntity> {
    return await this.userRepository
      .createQueryBuilder('user')
      .where('user.username=:username', { username: account })
      .getOne();
  }

  /**
   *
   * 获取即时通讯联系人列表
   */
  async getChatContactList(currentUser: any, type: string, storeId?: number | string): Promise<any[]> {
    const currentUserId = Number(currentUser?.id);
    if (!Number.isSafeInteger(currentUserId) || currentUserId <= 0) {
      throw new ForbiddenException('用户身份无效');
    }
    // storeId 直接拼入原生 SQL，必须规范化并校验门店归属，防止注入和跨店查询
    if (storeId !== undefined && storeId !== null && storeId !== '') {
      const safeStoreId = toPositiveInt(storeId);
      if (!safeStoreId) {
        throw new ForbiddenException('无权访问该门店');
      }
      await assertStoreAccess(
        this.userRepository.manager.connection,
        currentUser,
        safeStoreId,
      );
      storeId = safeStoreId;
    }
    let currentUserType = currentUser.userType;
    let platformUserId = 200; // 商家端平台用户ID，默认值
    let whereCondition: string;
    let needReplyFilter: string = ''; // 需回复过滤条件

    console.log('=== getChatContactList 参数 ===');
    console.log('currentUser:', currentUser);
    console.log('type:', type);
    console.log('storeId:', storeId);
    console.log('currentUserType:', currentUserType);
    console.log('================================');

    // 平台端
    if (currentUserType === 1) {
      if (type === 'CUSTMSG') {
        whereCondition = `WHERE a.user_type = 3 `;
        needReplyFilter = ``;
      } else if (type === 'NEEDED') {
        whereCondition = `WHERE a.user_type in (2,3,4) `;
        needReplyFilter = `AND (unread_stats.unread_count > 0 OR last_msg.rn = 1)`;
      } else {
        whereCondition = `WHERE a.user_type = 2 `;
      }
    }
    // 商家端
    else if (currentUserType === 2) {
      console.log('=== 进入商家端分支 ===');
      if (type === 'ADMIN') {
        console.log('执行 ADMIN 分支');
        whereCondition = `WHERE a.id=${platformUserId}`;
        needReplyFilter = ``;
      } else if (type === 'CUSTMSG') {
        console.log('执行 CUSTMSG 分支');
        // 商家端查询顾客：通过订单关联找到所有有订单的顾客，同时保留有消息往来的顾客
        let storeCondition = storeId ? `AND o.store_id = ${storeId}` : '';
        whereCondition = `WHERE a.user_type = 3 AND (
          EXISTS (SELECT 1 FROM message WHERE (sender_id = a.id AND receiver_id = ${currentUserId}) OR (sender_id = ${currentUserId} AND receiver_id = a.id)) OR
          EXISTS (
            SELECT 1 FROM \`order\` o 
            JOIN store s ON o.store_id = s.id 
            WHERE o.user_id = a.id AND s.business_id = (SELECT business_id FROM t_user WHERE id = ${currentUserId}) ${storeCondition}
          )
        ) `;
        needReplyFilter = ``;
      } else if (type === 'NEEDED') {
        console.log('执行 NEEDED 分支');
        // 商家端：只看顾客发给我的需回复
        whereCondition = `WHERE a.user_type in (1,3,4) `;
        needReplyFilter = `AND (unread_stats.unread_count > 0 OR last_msg.rn = 1)`;
      } else {
        console.log('执行商家端默认分支，type:', type);
        whereCondition = `WHERE a.user_type = 3 `;
      }
    } else {
      console.log('=== 用户类型不匹配，currentUserType:', currentUserType);
      whereCondition = `WHERE a.user_type = 3 `;
    }
    let sql = `WITH base_msgs AS (
    SELECT 
        sender_id,
        receiver_id,
        content,
        created_at,
        status,
        read_at,
        is_recalled,
        -- 判断是否我发的：1=我发的，0=对方发的
        CASE WHEN sender_id = ${currentUserId} THEN 1 ELSE 0 END AS is_from_me,
        CASE WHEN sender_id = ${currentUserId} THEN receiver_id ELSE sender_id END AS partner_id,
        CASE WHEN sender_id != ${currentUserId}  AND read_at IS NULL  AND status <> 4 THEN 1 ELSE 0 END AS is_unread
    FROM message
    WHERE (sender_id = ${currentUserId} OR receiver_id = ${currentUserId})
      AND NOT EXISTS (
        SELECT 1 FROM message_clear mc
        WHERE mc.user_id = ${currentUserId}
          AND mc.peer_id = CASE WHEN message.sender_id = ${currentUserId} THEN message.receiver_id ELSE message.sender_id END
          AND message.created_at <= mc.cleared_at
      )
),
unread_stats AS (
    SELECT 
        partner_id,
        SUM(is_unread) AS unread_count,
        MAX(created_at) AS last_msg_time
    FROM base_msgs
    GROUP BY partner_id
),
last_msg AS (
    SELECT 
        partner_id,
        content,
        created_at,
        is_from_me,
        is_recalled,
        status,
        read_at,
        ROW_NUMBER() OVER (PARTITION BY partner_id ORDER BY created_at DESC) AS rn
    FROM base_msgs
)
SELECT 
    a.id,
    a.username,
    COALESCE(NULLIF(a.nick_name,''), NULLIF(a.cname,''), NULLIF(a.username,''), CONCAT('用户', a.id)) AS name,
    a.phone,
    a.nick_name,
    r.name AS role_name,
    a.avatar,
    a.user_type,
    a.online_status,
    a.business_id,
    b.title AS business_title,
    c.id AS storeId,
    c.store_name,
    CASE WHEN last_msg.is_recalled = 1 THEN '消息已撤回' ELSE last_msg.content END AS last_message,
    last_msg.created_at AS last_time,
    last_msg.is_from_me AS last_msg_from_me,
    COALESCE(unread_stats.unread_count, 0) AS need_reply_count,
    COALESCE(unread_stats.unread_count, 0) AS unread_count,
    last_msg.status AS last_msg_status,
    last_msg.read_at AS last_msg_read_at
FROM t_user a
LEFT JOIN t_user_role ur ON a.id = ur.user_id
LEFT JOIN t_role r ON ur.role_id = r.id
LEFT JOIN business b ON a.business_id = b.id
LEFT JOIN store c ON c.id = (
    -- 一个商家可能有多个门店，只取默认门店（其次在线门店、最小ID），避免同一商家重复出现在联系人列表
    SELECT s2.id FROM store s2 WHERE s2.business_id = b.id
    ORDER BY s2.is_default DESC, s2.online DESC, s2.id ASC
    LIMIT 1
)
LEFT JOIN last_msg ON a.id = last_msg.partner_id AND last_msg.rn = 1
LEFT JOIN unread_stats ON a.id = unread_stats.partner_id
${whereCondition}
${needReplyFilter}
-- 排序优先级（未读多的排前面）
ORDER BY unread_stats.unread_count DESC, last_msg.created_at DESC`;
    
    console.log('=== 执行的SQL语句 ===');
    console.log(sql);
    console.log('====================');
    
    let result = await this.userRepository.query(sql);
    
    console.log('=== 查询结果 ===');
    console.log('结果数量:', result.length);
    console.log('结果:', result);
    console.log('================');
    let imageBaseUrl = this.config.get('admin.file.domain') + '/';

    // 为商家联系人附带其名下全部门店，供平台端发送消息时选择目标门店
    const businessIds = [
      ...new Set(
        result
          .filter((item) => item.user_type == 2 && item.business_id)
          .map((item) => Number(item.business_id)),
      ),
    ];
    const storesByBusiness = new Map<number, any[]>();
    if (businessIds.length > 0) {
      const placeholders = businessIds.map(() => '?').join(',');
      const storeRows = await this.userRepository.query(
        `SELECT id, business_id, store_name, is_default FROM store
         WHERE business_id IN (${placeholders})
         ORDER BY is_default DESC, online DESC, id ASC`,
        businessIds,
      );
      storeRows.forEach((s) => {
        const bid = Number(s.business_id);
        if (!storesByBusiness.has(bid)) storesByBusiness.set(bid, []);
        storesByBusiness.get(bid).push({
          id: s.id,
          storeName: s.store_name,
          isDefault: !!s.is_default,
        });
      });
    }

    result.forEach((item) => {
      if (item.user_type == 2) {
        const stores = storesByBusiness.get(Number(item.business_id)) || [];
        item.stores = stores;
        // 多门店商家使用商家名称展示，单门店保持显示门店名称
        if (stores.length > 1 && item.business_title) {
          item.name = item.business_title;
        } else if (item.store_name) {
          item.name = item.store_name;
        }
      }
      // 标记是否需回复
      item.needReply = item.need_reply_count > 0 || item.last_msg_from_me === 0;
    });

    return result;
  }

  /**
   * 根据用户id获取用户
   * @param userId 用户id
   */
  async getUserById(userId: number): Promise<any> {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (user.userType > 1) {
      return await this.userRepository
        .createQueryBuilder('user')
        .innerJoinAndMapOne(
          'user.dept_id',
          DeptEntity,
          'dept',
          'user.dept_id=dept.id',
        )
        .innerJoinAndMapOne(
          'user.position_id',
          PositionEntity,
          'posi',
          'user.position_id=posi.id',
        )
        .innerJoinAndMapOne(
          'user.business',
          BusinessEntity,
          'busin',
          'user.business_id=busin.id',
        )
        .innerJoinAndMapMany(
          'busin.store',
          StoreEntity,
          'store',
          'busin.id=store.business_id',
        )
        .where('user.id = :userId')
        .setParameter('userId', userId)
        .getOne();
    } else {
      return await this.userRepository
        .createQueryBuilder('user')
        .innerJoinAndMapOne(
          'user.dept_id',
          DeptEntity,
          'dept',
          'user.dept_id=dept.id',
        )
        .innerJoinAndMapOne(
          'user.position_id',
          PositionEntity,
          'posi',
          'user.position_id=posi.id',
        )
        .where('user.id = :userId')
        .setParameter('userId', userId)
        .getOne();
    }
  }

  /**
   * 导入用户
   */
  async import(file: Express.Multer.File, username: string): Promise<any> {
    const acceptFileType =
      'application/vnd.ms-excel, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (!acceptFileType.indexOf(file.mimetype))
      return '文件类型错误，请上传.xls 或.xlsx 文件';
    if (file.size > 5 * 1024 * 1024) return '文件大小超过，最大支持 5M';
    const workSheet = xlsx.parse(file.buffer);

    // 需要处理Excel 内账号 手机号 邮箱是否有重复的情况
    if (workSheet[0].data.length === 0) return '导入用户数据不能为空！';

    const userArr = [];
    const usernameMap = new Map();

    // 从 1 开始是去掉Excel账号等文字提示
    for (let i = 1, len = workSheet[0].data.length; i < len; i++) {
      const dataArr = workSheet[0].data[i] as Array<any>;
      if (dataArr.length === 0) break;

      // 定义excel表格的列需一致
      const [username, cname, phone, sex, dept_id, position_id] = dataArr;

      // excel列数据对应实体字段
      userArr.push({ username, cname, phone, sex, dept_id, position_id });

      // 验证excel表数据非空
      if (
        username &&
        !usernameMap.has(username) &&
        cname &&
        dept_id &&
        position_id
      ) {
        usernameMap.set(username, []);
      } else if (username && cname && dept_id && position_id) {
        usernameMap.get(username).push(i + 1);
      } else {
        return 'Excel文件中有空数据，请检查后再导入';
      }
    }

    const usernameErrArr = [];
    for (let [key, val] of usernameMap) {
      if (val.length > 0) {
        usernameErrArr.push({ key, val });
      }
    }

    if (usernameErrArr.length > 0) {
      return '导入 Excel数据中有重复的用户名，请修改调整后重新导入';
    }

    // 若Excel内部无重复，则需要判断 excel中数据是否与数据库的数据重复
    const existingusername = await this.userRepository.find({
      select: ['username'],
      where: { username: In(userArr.map((v) => v.username)) },
    });
    if (existingusername.length > 0) {
      existingusername.forEach((v) => {
        usernameErrArr.push({
          key: v.username,
          val: [userArr.findIndex((m) => m.username === v.username) + 2],
        });
      });
    }

    if (usernameErrArr.length > 0) {
      return '导入 Excel数据在系统中已存在相同的用户名，请修改调整后重新导入';
    }

    // excel 与数据库无重复，准备入库
    const password = this.config.get<string>('user.initialPassword');

    userArr.forEach((v) => {
      v['password'] = hashSync(password, 11);
      v['create_by'] = username;
    });

    const result = await this.userManager.transaction(
      async (transactionalEntityManager) => {
        return await transactionalEntityManager.save<UserEntity>(
          plainToInstance(UserEntity, userArr, { ignoreDecorators: true }),
        );
      },
    );
    return result;
  }

  /**
   * 更新用户头像
   */
  async updateUserAvatar(userId: number, avatar: string): Promise<any> {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (user) {
      user.avatar = avatar;
      await this.userRepository.save(user);
    }
  }
}
