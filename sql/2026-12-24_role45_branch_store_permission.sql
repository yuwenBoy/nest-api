-- 角色 45（商家主账号）补充门店列表菜单(79)与商家启用/暂停门店按钮权限(88)
-- 父级菜单 78（门店管理）已在角色 45 权限内；平台审核按钮 80（storeList:systemApply）不授予商家角色
-- 执行后已登录的商家需重新登录，以重新加载动态菜单与按钮权限

INSERT INTO t_role_module
  (t_module_id, t_role_id, system_code, create_time, update_time, create_by, update_by)
SELECT tmp.m, 45, NULL, NOW(), NOW(), 'admin', 'admin'
FROM (SELECT 79 AS m UNION ALL SELECT 88 AS m) tmp
WHERE NOT EXISTS (
  SELECT 1 FROM t_role_module rm
  WHERE rm.t_role_id = 45 AND rm.t_module_id = tmp.m
);
