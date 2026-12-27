import { Module } from '@nestjs/common';
import { AuthGuard } from '../../common/auth/auth.guard';
import { CustomerController } from './customer.controller';
import { CustomerService } from './customer.service';

@Module({
  controllers: [CustomerController],
  providers: [CustomerService, AuthGuard],
})
export class CustomerModule {}
