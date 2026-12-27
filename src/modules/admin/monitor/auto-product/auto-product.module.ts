import { Module } from '@nestjs/common';
import { AutoProductController } from './auto-product.controller';
import { AutoProductService } from './auto-product.service';

@Module({
  controllers: [AutoProductController],
  providers: [AutoProductService],
  exports: [AutoProductService],
})
export class AutoProductModule {}
