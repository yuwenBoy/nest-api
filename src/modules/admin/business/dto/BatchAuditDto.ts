import { ArrayNotEmpty, IsArray, IsOptional } from 'class-validator';

/**
 * 批量审核DTO（同时兼容详情页单条审核）
 */
export class BatchAuditDto {
  /** 单条审核ID（详情页使用） */
  @IsOptional()
  auditId?: number;

  /** 批量审核ID列表（列表页使用） */
  @IsOptional()
  @IsArray({ message: '审核记录ID列表必须为数组' })
  @ArrayNotEmpty({ message: '请至少选择一条审核记录' })
  auditIds?: number[];
}

/**
 * 批量驳回DTO
 */
export class BatchAuditRejectDto extends BatchAuditDto {
  /** 驳回原因：支持字符串或详情页的结构化对象 */
  @IsOptional()
  rejectReason?: string | Record<string, any>;
}
