import { PayService } from './pay.service';
import {
  OrderStatus,
  PayStatus,
} from '../../../../entities/business/order.entity';

/**
 * 复刻 TypeORM 0.3 的 where 语义：
 * 值为 undefined 的键会被静默丢弃，等价于「该条件不存在」。
 *
 * 这正是原缺陷的根因（req.user.id 为 undefined → user_id 条件被丢弃 →
 * 查询退化成「查任意订单」），所以 mock 必须忠实模拟这一点，测试才有意义。
 */
function applyWhere<T extends Record<string, any>>(
  rows: T[],
  where: Record<string, any>,
): T | null {
  const effective: Record<string, any> = {};
  for (const key of Object.keys(where || {})) {
    if (where[key] !== undefined) {
      effective[key] = where[key];
    }
  }
  return (
    rows.find((row) =>
      Object.keys(effective).every(
        (key) => String(row[key]) === String(effective[key]),
      ),
    ) || null
  );
}

function createOrderRepo(rows: any[]) {
  const update = jest.fn(async (criteria: any, partial?: any) => {
    const target =
      typeof criteria === 'object' && criteria !== null
        ? applyWhere(rows, criteria)
        : rows.find((row) => String(row.id) === String(criteria));
    if (target) {
      Object.assign(target, partial || {});
    }
    return { affected: target ? 1 : 0, raw: [], generatedMaps: [] };
  });

  return {
    findOne: jest.fn(async (options: any) =>
      applyWhere(rows, options && options.where),
    ),
    update,
  };
}

describe('PayService 支付归属校验（越权防护）', () => {
  const OWNER_ID = 198;
  const ATTACKER_ID = 999;
  const ORDER_ID = 19;

  const invalidUserIds: Array<[string, any]> = [
    ['null', null],
    ['undefined', undefined],
    ['0', 0],
    ['负数', -1],
    ['NaN', NaN],
    ['非数字字符串', 'abc'],
    ['空字符串', ''],
  ];

  let rows: any[];
  let orderRepo: any;
  let chatGateway: any;
  let service: PayService;

  beforeEach(() => {
    rows = [
      {
        id: ORDER_ID,
        orderNo: 'NO202612230001',
        userId: OWNER_ID,
        orderStatus: OrderStatus.UNPAID,
        payStatus: PayStatus.UNPAID,
        storeId: 4,
        storeName: '测试门店',
        finalTotal: 25.5,
        addressName: '赵女士',
        addressPhone: '15120079153',
        addressDetail: '测试地址',
        remark: '',
      },
    ];

    orderRepo = createOrderRepo(rows);

    chatGateway = {
      sendOrderToMerchant: jest.fn(),
      server: { to: jest.fn(() => ({ emit: jest.fn() })) },
    };

    const dataSource = {
      getRepository: jest.fn(() => ({
        findOne: jest.fn(async () => null),
        find: jest.fn(async () => []),
      })),
    };

    service = new PayService(
      orderRepo as any,
      {} as any,
      chatGateway as any,
      dataSource as any,
    );
  });

  describe('unifiedPay', () => {
    it('订单所有者可以正常支付', async () => {
      const res = await service.unifiedPay(ORDER_ID, 'wechat', OWNER_ID);

      expect(res.success).toBe(true);
      expect(orderRepo.update).toHaveBeenCalled();
      expect(rows[0].payStatus).toBe(PayStatus.PAID);
      expect(rows[0].orderStatus).toBe(OrderStatus.ACCEPTED_PREPARE);
    });

    it('拒绝支付他人订单：攻击者 userId 不匹配时订单不会被修改', async () => {
      const res = await service.unifiedPay(ORDER_ID, 'wechat', ATTACKER_ID);

      expect(res.success).toBe(false);
      expect(res.message).toMatch(/无权操作/);
      expect(orderRepo.update).not.toHaveBeenCalled();
      expect(rows[0].payStatus).toBe(PayStatus.UNPAID);
    });

    it('即使查询层完全忽略归属条件，代码层仍会拒绝越权', async () => {
      // 构造一个「无论传什么 where 都返回第一行」的仓库，
      // 等价于 where 条件被完全放宽（TypeORM 丢弃 undefined 之后的效果）
      orderRepo.findOne.mockImplementation(async () => rows[0]);

      const res = await service.unifiedPay(ORDER_ID, 'wechat', ATTACKER_ID);

      expect(res.success).toBe(false);
      expect(orderRepo.update).not.toHaveBeenCalled();
    });

    it('用户身份缺失（undefined）时直接拒绝，不会退化成查询任意订单', async () => {
      const res = await service.unifiedPay(
        ORDER_ID,
        'wechat',
        undefined as any,
      );

      expect(res.success).toBe(false);
      expect(res.message).toMatch(/用户身份无效/);
      expect(orderRepo.update).not.toHaveBeenCalled();
    });

    it.each(invalidUserIds)(
      '非法用户ID（%s）一律拒绝',
      async (_label, badUserId) => {
        const res = await service.unifiedPay(
          ORDER_ID,
          'wechat',
          badUserId as any,
        );

        expect(res.success).toBe(false);
        expect(orderRepo.update).not.toHaveBeenCalled();
      },
    );

    it('userId 为字符串数字时同样视为合法身份', async () => {
      const res = await service.unifiedPay(
        ORDER_ID,
        'wechat',
        String(OWNER_ID) as any,
      );

      expect(res.success).toBe(true);
      expect(orderRepo.update).toHaveBeenCalled();
    });

    it('订单已支付时拒绝重复支付', async () => {
      rows[0].payStatus = PayStatus.PAID;
      rows[0].orderStatus = OrderStatus.ACCEPTED_PREPARE;

      const res = await service.unifiedPay(ORDER_ID, 'wechat', OWNER_ID);

      expect(res.success).toBe(false);
      expect(res.message).toMatch(/订单状态不正确/);
      expect(orderRepo.update).not.toHaveBeenCalled();
    });

    it('不支持的支付方式不会静默返回 undefined', async () => {
      const res = await service.unifiedPay(ORDER_ID, 'alipay', OWNER_ID);

      expect(res).toEqual(expect.objectContaining({ success: false }));
      expect(res.message).toBeTruthy();
      expect(orderRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('payOrder', () => {
    it('订单所有者可以正常支付', async () => {
      const res = await service.payOrder(ORDER_ID, OWNER_ID, 'wechat');

      expect(res.success).toBe(true);
      expect(rows[0].payStatus).toBe(PayStatus.PAID);
    });

    it('拒绝支付他人订单', async () => {
      const res = await service.payOrder(ORDER_ID, ATTACKER_ID, 'wechat');

      expect(res.success).toBe(false);
      expect(res.message).toMatch(/无权操作/);
      expect(orderRepo.update).not.toHaveBeenCalled();
      expect(rows[0].payStatus).toBe(PayStatus.UNPAID);
    });

    it('支付成功后把状态推送给订单本人的房间', async () => {
      await service.payOrder(ORDER_ID, OWNER_ID, 'wechat');

      expect(chatGateway.server.to).toHaveBeenCalledWith(`user_${OWNER_ID}`);
    });
  });

  describe('handleWechatNotify 回调幂等', () => {
    it('未支付订单首次回调会置为已支付', async () => {
      const res = await service.handleWechatNotify({
        out_trade_no: 'NO202612230001',
      });

      expect(res.code).toBe(0);
      expect(rows[0].payStatus).toBe(PayStatus.PAID);
    });

    it('已支付订单重复回调不会再次更新', async () => {
      rows[0].payStatus = PayStatus.PAID;

      const res = await service.handleWechatNotify({
        out_trade_no: 'NO202612230001',
      });

      expect(res.message).toBe('订单已处理');
      expect(orderRepo.update).not.toHaveBeenCalled();
    });

    it('订单不存在时拒绝处理', async () => {
      const res = await service.handleWechatNotify({
        out_trade_no: 'NOT_EXIST',
      });

      expect(res.code).toBe(-1);
      expect(orderRepo.update).not.toHaveBeenCalled();
    });
  });
});
