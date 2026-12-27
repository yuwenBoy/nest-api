import { Module } from '@nestjs/common';
import { RouterModule } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { userOrderController } from './controller/userOrder.controller';
import { UserOrderService } from './service/userOrder.service';
import { MerchantOrderController } from './controller/merchantOrder.controller';
import { MerchantOrderService } from './service/merchantOrder.service';
import { OrderSettingController } from './controller/order-setting.controller';
import { OrderSettingService } from './service/order-setting.service';
import { PlatformOrderController } from './controller/platformOrder.controller';
import { PlatformOrderService } from './service/platformOrder.service';
import { OrderEntity } from '../../../entities/business/order.entity';
import { OrderItemEntity } from '../../../entities/business/order_item.entity';
import { StoreEntity } from '../../../entities/store/store.entity';
import { BusinessEntity } from '../../../entities/business/business.entity';
import { MessageModule } from '../../chat/service/message.module';
import { AuthGuard } from '../../common/auth/auth.guard';

@Module({
  imports: [
    MessageModule, // 导入聊天模块以使用 ChatGateway
    RouterModule.register([{ path: '', module: OrderModule }]),
    TypeOrmModule.forFeature([
      OrderEntity,
      OrderItemEntity,
      StoreEntity,
      BusinessEntity,
    ]),
  ],
  controllers: [
    userOrderController,
    MerchantOrderController,
    OrderSettingController,
    PlatformOrderController,
  ],
  providers: [
    UserOrderService,
    MerchantOrderService,
    OrderSettingService,
    PlatformOrderService,
    AuthGuard,
  ],
})
export class OrderModule {}
