-- IM 优化：消息表索引与字段/状态统一、用户在线状态默认值、消息自动回复配置表
-- 1. message 表：补充查询索引，统一 message_type 为字符串、status 语义统一为
--    0发送中 1已发送 2已送达 3已读 4发送失败（与 MessageStatusEnum 一致）
ALTER TABLE `message`
  MODIFY COLUMN `status` int DEFAULT '0' COMMENT '0发送中1已发送2已送达3已读4发送失败',
  MODIFY COLUMN `message_type` varchar(20) NOT NULL DEFAULT 'text' COMMENT '消息类型：text文本/image图片/video视频/auto_reply自动回复',
  ADD INDEX `idx_message_sender_receiver_created` (`sender_id`, `receiver_id`, `created_at`),
  ADD INDEX `idx_message_receiver_sender_read` (`receiver_id`, `sender_id`, `read_at`),
  ADD INDEX `idx_message_receiver_read` (`receiver_id`, `read_at`),
  ADD INDEX `idx_message_created_at` (`created_at`);

-- 历史 message_type 由 int 迁移为字符串
UPDATE `message` SET `message_type` = 'text' WHERE `message_type` = '0';
UPDATE `message` SET `message_type` = 'image' WHERE `message_type` = '1';
UPDATE `message` SET `message_type` = 'video' WHERE `message_type` = '2';

-- 历史 read_at 曾被 @UpdateDateColumn 污染：以 read_at 是否为准确认已读状态
UPDATE `message` SET `status` = 3 WHERE `read_at` IS NOT NULL;
UPDATE `message` SET `status` = 1 WHERE `read_at` IS NULL AND `status` <> 4;

-- 2. t_user 在线状态：默认离线，仅在线连接时由网关写 online/busy
UPDATE `t_user` SET `online_status` = 'offline'
WHERE `online_status` IS NULL OR `online_status` NOT IN ('online', 'busy', 'offline');
ALTER TABLE `t_user`
  MODIFY COLUMN `online_status` varchar(20) NOT NULL DEFAULT 'offline' COMMENT '在线状态(online/busy/offline)';
UPDATE `t_user` SET `online_status` = 'offline';

-- 3. 消息自动回复配置表（business_id 为 NULL 表示全局默认配置）
CREATE TABLE IF NOT EXISTS `message_auto_reply` (
  `id` int NOT NULL AUTO_INCREMENT,
  `business_id` int DEFAULT NULL COMMENT '商家ID，NULL表示全局默认配置',
  `store_id` int DEFAULT NULL COMMENT '门店ID（预留，NULL表示不限门店）',
  `trigger_status` varchar(20) NOT NULL DEFAULT 'offline' COMMENT '触发状态：offline离线/busy忙碌',
  `content` varchar(500) NOT NULL COMMENT '自动回复内容',
  `cooldown_seconds` int NOT NULL DEFAULT 300 COMMENT '同一会话重复触发冷却秒数',
  `enabled` tinyint NOT NULL DEFAULT 1 COMMENT '是否启用 1启用0禁用',
  `sort` int NOT NULL DEFAULT 0 COMMENT '同条件下优先级，越小越优先',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mar_business_status` (`business_id`, `trigger_status`, `enabled`, `sort`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='IM消息自动回复配置';

-- 默认全局自动回复（离线 / 忙碌）
INSERT INTO `message_auto_reply` (`business_id`, `trigger_status`, `content`, `cooldown_seconds`, `enabled`, `sort`)
SELECT NULL, 'offline', '您好，商家当前不在线，看到消息后会尽快回复您。', 300, 1, 10 FROM DUAL
WHERE NOT EXISTS (
  SELECT 1 FROM `message_auto_reply` WHERE `business_id` IS NULL AND `trigger_status` = 'offline'
);

INSERT INTO `message_auto_reply` (`business_id`, `trigger_status`, `content`, `cooldown_seconds`, `enabled`, `sort`)
SELECT NULL, 'busy', '您好，商家当前较忙，会尽快回复您的消息。', 300, 1, 10 FROM DUAL
WHERE NOT EXISTS (
  SELECT 1 FROM `message_auto_reply` WHERE `business_id` IS NULL AND `trigger_status` = 'busy'
);
