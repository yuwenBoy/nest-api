-- 门店相册分类照片：门面(door_photo)、大堂(env_photo)、后厨(kitchen_photo)、其他(other_photo)
-- 每类逗号分隔存储、最多 4 张，单张图片地址约 64 字符，需放宽字段长度
ALTER TABLE `store`
  MODIFY COLUMN `door_photo` VARCHAR(1000) DEFAULT NULL COMMENT '门面照片（逗号分隔，最多4张）',
  MODIFY COLUMN `env_photo` VARCHAR(1000) DEFAULT NULL COMMENT '大堂照片（逗号分隔，最多4张）',
  ADD COLUMN `kitchen_photo` VARCHAR(1000) DEFAULT NULL COMMENT '后厨照片（逗号分隔，最多4张）' AFTER `env_photo`,
  ADD COLUMN `other_photo` VARCHAR(1000) DEFAULT NULL COMMENT '其他照片（逗号分隔，最多4张）' AFTER `kitchen_photo`;
