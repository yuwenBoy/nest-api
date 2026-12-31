-- 平台端 IM 管理菜单（仅平台管理员角色可见）
-- 目录：IM管理（menu_path = im）
-- 页面：会话管理（menu_path = im/list，对应前端 src/views/im/list.vue）

SET @im_dir_id = (SELECT id FROM t_module WHERE menu_path = 'im' AND menu_type = 3 LIMIT 1);
INSERT INTO t_module (name, code, parent_id, system_code, menu_path, index_no, create_by, create_time, update_time, menu_type, icon, permission, hidden, is_authorized, inherit_authorization)
SELECT 'IM管理', NULL, 0, NULL, 'im', 55, 'admin', NOW(), NOW(), 3, 'education', '', 0, 0, 0
WHERE @im_dir_id IS NULL;
SET @im_dir_id = (SELECT id FROM t_module WHERE menu_path = 'im' AND menu_type = 3 LIMIT 1);

SET @im_page_id = (SELECT id FROM t_module WHERE menu_path = 'im/list' AND menu_type = 2 LIMIT 1);
INSERT INTO t_module (name, code, parent_id, system_code, menu_path, index_no, create_by, create_time, update_time, menu_type, icon, permission, hidden, is_authorized, inherit_authorization)
SELECT '会话管理', NULL, @im_dir_id, NULL, 'im/list', 0, 'admin', NOW(), NOW(), 2, 'list', 'im:list', 0, 0, 0
WHERE @im_page_id IS NULL;
SET @im_page_id = (SELECT id FROM t_module WHERE menu_path = 'im/list' AND menu_type = 2 LIMIT 1);

-- 授予平台管理员相关角色（超级管理员4、管理员46、区域经理52），商家端角色不授予
INSERT INTO t_role_module (t_module_id, t_role_id, system_code, create_time, create_by)
SELECT m.id, r.id, NULL, NOW(), 'admin'
FROM t_module m
JOIN t_role r ON r.id IN (4, 46, 52)
WHERE m.id IN (@im_dir_id, @im_page_id)
  AND NOT EXISTS (
    SELECT 1 FROM t_role_module rm WHERE rm.t_module_id = m.id AND rm.t_role_id = r.id
  );
