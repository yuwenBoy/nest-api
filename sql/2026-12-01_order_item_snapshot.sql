-- ============================================================
-- 订单模块升级：order_item 快照字段 + order_status 索引
-- 背景：服务端重算订单金额，不再信任前端价格；
--       订单项增加规格/属性/图片/打包费快照
-- 说明：dev.yml 中 synchronize=false，需手动执行本脚本
-- ============================================================

-- 1. order_item 快照字段
ALTER TABLE `order_item`
  ADD COLUMN `spec_id` INT UNSIGNED NULL COMMENT '商品规格ID' AFTER `count`,
  ADD COLUMN `image_url` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '商品图片（快照）' AFTER `spec_id`,
  ADD COLUMN `attributes` JSON NULL COMMENT '规格属性快照（用户选择的加料/口味等）' AFTER `image_url`,
  ADD COLUMN `packing_fee` DECIMAL(10, 2) NOT NULL DEFAULT 0 COMMENT '打包费（单份）' AFTER `attributes`;

-- 2. order_status 索引（实体已声明 @Index('idx_order_status')）
-- 注意：旧实体把 idx_order_status 误加在 pay_status 上，如已存在请先删除：
-- ALTER TABLE `order` DROP INDEX `idx_order_status`;
ALTER TABLE `order` ADD INDEX `idx_order_status` (`order_status`);
