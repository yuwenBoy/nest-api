import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class UpdateOrderSettingDto {
  @IsInt()
  @Min(1)
  storeId: number;

  /** 是否自动接单：0 否，1 是 */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1)
  autoAccept?: number;

  /** 自动接单延迟（分钟），0=立即 */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120)
  autoAcceptDelay?: number;

  /** 未支付自动取消（分钟） */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  unpaidCancelMinutes?: number;

  /** 待接单超时自动取消（分钟） */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  pendingAcceptCancelMinutes?: number;

  /** 备货超时提醒（分钟） */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  prepareTimeoutRemindMinutes?: number;

  /** 配送超时提醒（分钟） */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  deliveryTimeoutRemindMinutes?: number;
}
