import { QueryRunner } from 'typeorm';
import { BadRequestException } from '@nestjs/common';

/**
 * 在事务内原子扣减规格库存。
 * stock 为 NULL 表示不限库存，跳过扣减；其余规格用条件更新防止并发超卖。
 */
export async function deductOrderStock(
  queryRunner: QueryRunner,
  items: Array<{ productName: string; specId: number; count: number }>,
): Promise<void> {
  // 同一规格多行合并后再扣，避免重复扣减或自身相互竞争
  const merged = new Map<number, { count: number; productName: string }>();
  for (const item of items) {
    if (item.specId == null) continue;
    const prev = merged.get(item.specId);
    merged.set(item.specId, {
      count: (prev ? prev.count : 0) + item.count,
      productName: item.productName,
    });
  }

  for (const [specId, { count, productName }] of merged.entries()) {
    const res = await queryRunner.query(
      'UPDATE product_spec SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL AND stock >= ?',
      [count, specId, count],
    );
    // mysql2/mysql 驱动返回 affectedRows；兼容 TypeORM 其他驱动可能返回的 affected
    const affected =
      res && res.affectedRows != null
        ? Number(res.affectedRows)
        : res && res.affected != null
          ? Number(res.affected)
          : 0;
    if (affected !== 1) {
      // 若 stock 为 NULL（不限库存），条件不匹配；先确认是否为不限库存规格
      const rows = await queryRunner.query(
        'SELECT stock FROM product_spec WHERE id = ?',
        [specId],
      );
      if (rows && rows.length > 0 && rows[0].stock == null) {
        continue;
      }
      throw new BadRequestException(`商品「${productName}」库存不足，请调整数量后重试`);
    }
  }
}

/**
 * 在事务内归还订单商品库存（用户取消 / 商家拒单时调用）。
 * 仅对原本有限库存（stock IS NOT NULL）的规格做加法。
 */
export async function restoreOrderStock(
  queryRunner: QueryRunner,
  orderId: number,
): Promise<void> {
  const items = await queryRunner.query(
    'SELECT spec_id, SUM(count) AS total FROM order_item WHERE order_id = ? AND spec_id IS NOT NULL GROUP BY spec_id',
    [orderId],
  );
  for (const row of items || []) {
    const total = Number(row.total) || 0;
    if (total <= 0) continue;
    await queryRunner.query(
      'UPDATE product_spec SET stock = stock + ? WHERE id = ? AND stock IS NOT NULL',
      [total, row.spec_id],
    );
  }
}
