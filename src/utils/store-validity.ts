/**
 * 门店有效性统一判定（状态机 + 配置完整度 + 平台管控）
 *
 * 规则（对标淘宝闪购「门店无效」口径）：
 * 1. 生命周期状态：0 已下线 / 1 审核中 / 2 审核通过待上线 / 3 营业中 / 4 暂停营业 / 5 永久封禁 / 6 审核驳回；
 * 2. 平台强制下线（offline_type=2）：商家不能自行上线，必须由平台恢复；
 * 3. 商家上线/恢复营业前必须通过配置校验（基础信息 + 营业时间 + 配送区域 + 在售商品 + 商家主体正常）；
 * 4. 营业中的门店若配置变得不完整，视为「门店无效」，不可接单，商家端弹窗提示并引导去补齐；
 * 5. 暂停营业（商家主动）与主动下线属于正常经营动作，不算无效，只是不可接单。
 */
import { getStoreSetupIssues, StoreSetupIssue } from './store-setup';

export interface ValidityReason {
  key: string;
  label: string;
  tip: string;
  /** 是否属于「无效」阻断原因（需要商家端弹窗强制提示） */
  blocking: boolean;
}

export type StoreEffectiveStatus =
  | 'open'
  | 'closed'
  | 'paused'
  | 'invalid'
  | 'pending'
  | 'rejected'
  | 'forbidden'
  | 'platform_offline';

export interface StoreValidity {
  storeId: number;
  storeName: string;
  status: number;
  online: number;
  offlineType: number | null;
  offlineReason: string | null;
  effectiveStatus: StoreEffectiveStatus;
  statusText: string;
  /** 当前是否可正常对外营业（营业中 + 配置完整 + 无阻断原因） */
  valid: boolean;
  /** 是否允许发起上线/恢复营业操作（状态允许 + 配置完整 + 非平台下线） */
  canOnline: boolean;
  /** 门店配置缺失项 */
  setupIssues: StoreSetupIssue[];
  /** 状态 / 平台 / 主体层面的原因 */
  statusReasons: ValidityReason[];
  /** 需要商家端强提示的全部阻断原因（statusReasons 中 blocking 的 + 配置缺失项） */
  blockingReasons: { key: string; label: string; tip: string }[];
  /** 上线/恢复营业被拦截的原因（canOnline 为 false 时的具体说明） */
  onlineBlockReasons: { key: string; label: string; tip: string }[];
}

interface Queryable {
  query: (sql: string, params?: any[]) => Promise<any>;
}

const STATUS_TEXT: Record<number, string> = {
  0: '已下线',
  1: '审核中',
  2: '待上线',
  3: '营业中',
  4: '暂停营业',
  5: '永久封禁',
  6: '审核驳回',
};

export async function resolveStoreValidity(
  db: Queryable,
  storeId: number,
): Promise<StoreValidity> {
  const rows =
    (await db.query(
      `SELECT s.id, s.store_name, s.status, s.online, s.offline_type, s.offline_reason,
              b.status AS business_status
       FROM store s
       LEFT JOIN business b ON b.id = s.business_id
       WHERE s.id = ? LIMIT 1`,
      [storeId],
    )) || [];
  const store = rows[0];
  if (!store) {
    return {
      storeId: Number(storeId) || 0,
      storeName: '',
      status: -1,
      online: 0,
      offlineType: null,
      offlineReason: null,
      effectiveStatus: 'invalid',
      statusText: '门店不存在',
      valid: false,
      canOnline: false,
      setupIssues: [],
      statusReasons: [
        { key: 'notFound', label: '门店不存在', tip: '请确认门店是否已被删除', blocking: true },
      ],
      blockingReasons: [
        { key: 'notFound', label: '门店不存在', tip: '请确认门店是否已被删除' },
      ],
      onlineBlockReasons: [
        { key: 'notFound', label: '门店不存在', tip: '请确认门店是否已被删除' },
      ],
    };
  }

  const status = Number(store.status);
  const offlineType =
    store.offline_type === null || store.offline_type === undefined
      ? null
      : Number(store.offline_type);
  const offlineReason = store.offline_reason || null;
  const setupIssues = await getStoreSetupIssues(db, Number(storeId));

  const statusReasons: ValidityReason[] = [];
  let effectiveStatus: StoreEffectiveStatus = 'closed';
  let statusText = STATUS_TEXT[status] || '未知状态';

  const push = (key: string, label: string, tip: string, blocking: boolean) => {
    statusReasons.push({ key, label, tip, blocking });
  };

  // 商家主体状态异常：平台禁用/审核中的商家不能对外营业
  if (
    store.business_status !== undefined &&
    store.business_status !== null &&
    Number(store.business_status) !== 1
  ) {
    push('business', '商家主体状态异常', '所属商家主体未处于正常状态，请联系平台处理', true);
  }

  switch (status) {
    case 1: // 审核中
      effectiveStatus = 'pending';
      statusText = '审核中';
      push('pending', '门店正在审核中', '请等待平台审核通过后再上线', true);
      break;
    case 6: // 审核驳回
      effectiveStatus = 'rejected';
      statusText = '审核驳回';
      push('rejected', '门店审核被驳回', '请修改门店信息后重新提交审核', true);
      break;
    case 5: // 永久封禁
      effectiveStatus = 'forbidden';
      statusText = '永久封禁';
      push('forbidden', '门店已被永久封禁', '请联系平台客服处理', true);
      break;
    case 0: // 已下线
      if (offlineType === 2) {
        effectiveStatus = 'platform_offline';
        statusText = '平台下线';
        push(
          'platformOffline',
          '门店已被平台强制下线',
          offlineReason || '请联系平台运营了解原因并申请恢复',
          true,
        );
      } else {
        effectiveStatus = 'closed';
        statusText = '已下线';
        push('offline', '门店已下线', '完成门店配置后点击「立即上线」即可恢复营业', false);
      }
      break;
    case 2: // 审核通过待上线
      effectiveStatus = 'closed';
      statusText = '待上线';
      push('approved', '门店审核已通过，尚未上线', '点击「立即上线」后即可对外营业', false);
      break;
    case 4: // 暂停营业（商家主动）
      effectiveStatus = 'paused';
      statusText = '暂停营业';
      push('paused', '门店已暂停营业', '需要恢复接单时点击「恢复营业」', false);
      break;
    case 3: // 营业中：配置不完整 => 无效
      if (setupIssues.length > 0) {
        effectiveStatus = 'invalid';
        statusText = '门店无效';
      } else {
        effectiveStatus = 'open';
        statusText = '营业中';
      }
      break;
    default:
      effectiveStatus = 'closed';
  }

  const blockingReasons: { key: string; label: string; tip: string }[] = [];
  for (const r of statusReasons) {
    if (r.blocking) blockingReasons.push({ key: r.key, label: r.label, tip: r.tip });
  }
  for (const issue of setupIssues) {
    blockingReasons.push({ key: issue.key, label: issue.label, tip: issue.tip });
  }

  // 上线 / 恢复营业的前置条件
  const onlineBlockReasons: { key: string; label: string; tip: string }[] = [];
  if (status === 1) onlineBlockReasons.push({ key: 'pending', label: '门店正在审核中', tip: '请等待平台审核' });
  if (status === 6) onlineBlockReasons.push({ key: 'rejected', label: '门店审核被驳回', tip: '请修改信息后重新提交审核' });
  if (status === 5) onlineBlockReasons.push({ key: 'forbidden', label: '门店已被永久封禁', tip: '请联系平台客服' });
  if (status === 0 && offlineType === 2) {
    onlineBlockReasons.push({
      key: 'platformOffline',
      label: '门店已被平台强制下线',
      tip: offlineReason || '需平台恢复后才能重新上线',
    });
  }
  if (store.business_status !== undefined && store.business_status !== null && Number(store.business_status) !== 1) {
    onlineBlockReasons.push({ key: 'business', label: '商家主体状态异常', tip: '请联系平台处理' });
  }
  for (const issue of setupIssues) {
    onlineBlockReasons.push({ key: issue.key, label: issue.label, tip: issue.tip });
  }

  const canOnline =
    [0, 2, 4].includes(status) &&
    !(status === 0 && offlineType === 2) &&
    setupIssues.length === 0 &&
    !(store.business_status !== undefined && store.business_status !== null && Number(store.business_status) !== 1);

  const valid = status === 3 && setupIssues.length === 0 && blockingReasons.length === 0;

  return {
    storeId: Number(storeId),
    storeName: store.store_name || `门店${storeId}`,
    status,
    online: Number(store.online) || 0,
    offlineType,
    offlineReason,
    effectiveStatus,
    statusText,
    valid,
    canOnline,
    setupIssues,
    statusReasons,
    blockingReasons,
    onlineBlockReasons,
  };
}

export function formatValidityReasons(
  reasons: { label: string; tip?: string }[],
  withTip = false,
): string {
  return reasons
    .map((r) => (withTip && r.tip ? `${r.label}（${r.tip}）` : r.label))
    .join('；');
}
