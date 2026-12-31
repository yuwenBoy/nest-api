-- 消息撤回 + 聊天记录清空
-- 1) message 表新增撤回标记与撤回时间
ALTER TABLE `message`
  ADD COLUMN `is_recalled` tinyint(1) NOT NULL DEFAULT 0 COMMENT '是否已撤回：0否 1是' AFTER `status`,
  ADD COLUMN `recalled_at` datetime NULL DEFAULT NULL COMMENT '撤回时间' AFTER `is_recalled`;

-- 2) 清空记录表：按用户维度记录与某个会话对象清空的截止时间，
--    查询历史/会话列表时过滤 created_at <= cleared_at 的消息，不物理删除消息
CREATE TABLE IF NOT EXISTS `message_clear` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  `user_id` int NOT NULL COMMENT '执行清空的用户ID',
  `peer_id` int NOT NULL COMMENT '会话对方用户ID',
  `cleared_at` datetime NOT NULL COMMENT '清空时间（早于等于该时间的消息对该用户隐藏）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_message_clear_user_peer` (`user_id`, `peer_id`),
  KEY `idx_message_clear_peer` (`peer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='聊天记录清空记录（按用户维度）';
