import { Column, Entity, BeforeInsert, JoinColumn, OneToOne, OneToMany } from 'typeorm';
import { ZJBaseEntity } from '../common/base.entity';
import { DeptEntity } from './dept.entity';
import { PositionEntity } from './position.entity';
import { UserStatusEnum, UserTypeEnum } from '../../enum/admin_enum';
import { EmployeeEntity } from '../store/employee.entity';

/**
 * description:用户实体表
 * @createTime:2023-1-9 11:57:45
 * @Author:zhao.jian
 */
@Entity("t_user")
export class UserEntity extends ZJBaseEntity {
  @Column({type:'varchar', name: 'username',comment:'账号',length:20})
  username: string;

  @Column({type:'varchar', name: 'password',length:100})
  password: string;

  @Column({type:'varchar', name: 'cname',length:10,comment:'姓名'})
  cname: string;

  @Column({type:'varchar', name: 'email',length:50})
  email: string;

  @Column({type:'varchar', name: 'address'})
  address: string;

  @Column({type:'varchar', name: 'avatar'})
  avatar?: string;

  @Column({type:'enum',default:UserStatusEnum.DISABLED,enum:UserStatusEnum, name: 'disabled',comment:'状态'})
  disabled: UserStatusEnum;

  @Column({type:'varchar', name: 'online_status', length: 20, default: 'offline', comment:'在线状态(online/busy/offline)'})
  onlineStatus: string;

  @Column({type:'varchar', name: 'phone',length:11})
  phone?: string;

  @Column({type:'int', name: 'dept_id'})
  dept_id: Number;

  @Column({type:'int', name: 'position_id'})
  position_id: Number;

  @Column({type:'int', name: 'sex'})
  sex: Number;

  @Column({type:'varchar', name: 'birthday'})
  birthday: string;

  @Column({type:'varchar', name: 'nick_name',comment:'昵称'})
  nick_name?: string;

  @Column({type:'int', name: 'master_work_id',comment:'主管Id'})
  master_work_id: Number;

  @Column({type:'varchar', name: 'master_work_name',comment:'主管名称'})
  master_work_name: string;

  @Column({type:'varchar', name: 'employee_no',comment:'员工编号'})
  employee_no: string;

  // 用户关联机构
  @OneToOne(type => DeptEntity,dept =>dept.id)
  deptName: DeptEntity[];

  // 用户关联职位
  @OneToOne(type => PositionEntity,posi => posi.id)
  positionName:PositionEntity[];

  @Column({type:'int', name: 'business_id',comment:'商家ID'})
   business_id:number;

   @OneToMany(() => EmployeeEntity, employee => employee.user)
   employees: EmployeeEntity[]; // 员工表关联

   @Column({type:'enum',default:UserTypeEnum.SYSTEMUSER,enum:UserTypeEnum, name: 'user_type',comment:'用户类型'})
   userType!: UserTypeEnum;
}
