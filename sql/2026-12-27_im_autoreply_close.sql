-- 自动回复新增「门店打烊」触发类型（trigger_status = 'close'）
ALTER TABLE `message_auto_reply`
  MODIFY COLUMN `trigger_status` varchar(20) NOT NULL DEFAULT 'offline' COMMENT '触发状态：offline离线/busy忙碌/close打烊';

-- 全局默认打烊自动回复（商家未配置专属文案时使用）
INSERT INTO `message_auto_reply` (`business_id`, `trigger_status`, `content`, `cooldown_seconds`, `enabled`, `sort`)
SELECT NULL, 'close', '亲亲，小店已打烊，不能及时回复您，请在营业时间再联系哦 [比心]', 300, 1, 10 FROM DUAL
WHERE NOT EXISTS (
  SELECT 1 FROM `message_auto_reply` WHERE `business_id` IS NULL AND `trigger_status` = 'close'
);
