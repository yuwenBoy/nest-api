import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  NotFoundException,
  Post,
  Query,
  UseGuards,
  Request,
} from "@nestjs/common";
import { InjectConnection } from '@nestjs/typeorm';
import { Connection } from 'typeorm';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { ApiBearerAuth, ApiTags,ApiOperation } from "@nestjs/swagger";
import { ApiAuth, CurrentUser, PermissionModule } from '../../../common/collections-permission/decorators';
import { UserInfoDto } from "../../system/dto/user/userInfo.dto";
import { SaveProductDto } from "../dto/CreateProductDto";
import { ProductService } from "../service/product.service";
import { ProductEntity } from '../../../../entities/product/product.entity';
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';
import { AuthStoreFilterGuard } from '../../../common/auth/auth.store.guard';
import {
  assertStoreAccess,
  isPlatformUser,
  toPositiveInt,
} from '../../../../utils/store-access';

@ApiTags('产品管理')
@ApiBearerAuth() // swagger文档设置token
@PermissionModule('产品管理')
@UseGuards(AuthGuard)
@UseGuards(AuthStoreFilterGuard)
@ApiAuth()
@Controller('product')
export class ProductController {
    constructor(
        private readonly productService: ProductService,
        @InjectConnection() private readonly connection: Connection,
    ) {}

    /** 商家侧批量校验商品是否属于当前商家；平台用户放行 */
    private async assertProductsAccess(req: any, productIds: any): Promise<void> {
        const user = req.user;
        if (isPlatformUser(user)) return;
        const ids = (Array.isArray(productIds) ? productIds : [productIds])
            .map((id) => toPositiveInt(id))
            .filter((id): id is number => id !== null);
        if (!ids.length) {
            throw new BadRequestException('缺少商品ID');
        }
        const businessId = toPositiveInt(user?.business_id);
        if (!businessId) {
            throw new ForbiddenException('用户商家身份无效');
        }
        const placeholders = ids.map(() => '?').join(',');
        const rows = await this.connection.query(
            `SELECT p.id, s.business_id FROM product p LEFT JOIN store s ON s.id = p.store_id WHERE p.id IN (${placeholders})`,
            ids,
        );
        if (!Array.isArray(rows) || rows.length !== ids.length) {
            throw new NotFoundException('商品不存在');
        }
        for (const row of rows) {
            if (toPositiveInt(row.business_id) !== businessId) {
                throw new ForbiddenException('无权操作该商品');
            }
        }
    }

    @SkipLog()
    @ApiOperation({ summary: '查询产品列表' })
    @Post('productListPager')
    list(@Request() req, @Body() query):Promise<any> {
      Logger.log(`分页查询接受参数：${JSON.stringify(query)}`);
      return this.productService.pageQuery(query, req);
    }

    @SkipLog()
    @ApiOperation({ summary: '查询产品总数' })
    @Get('getStatistics')
    getStatistics(@Request() req, @Query() query):Promise<any> {
       return this.productService.getStatistics(req, query);
    }

    @SkipLog()
    @ApiOperation({ summary: '查询商家所属信息' })
    @Get('/fetch_properties')
    fetchProperties(@Request() req, @Query() query):Promise<any> {
      const storeId = req.queryParams.store_id || query.storeId;
      return this.productService.fetchProperties(storeId);
    }

   /**
  * 新建产品
  */
   @SkipLog()
   @ApiOperation({ summary: '新建产品' })
   @Post('/create')
   async addUser(@Body() params:SaveProductDto, @Request() req: any, @CurrentUser() userInfo: UserInfoDto): Promise<ProductEntity> {
     await assertStoreAccess(this.connection, req.user, params.storeId, req.currentStoreId);
     if(params.id>0){
        await this.assertProductsAccess(req, params.id);
        return this.productService.update(params, userInfo);
     }else{
        return this.productService.create(params, userInfo);
     }
   }
 
   /**
    * 根据产品id获取产品信息
    */
   @SkipLog()
   @ApiOperation({ summary: '根据产品id获取产品信息' })
   @Get('/detail')
   async detail(@Query() params, @Request() req: any): Promise<any> {
    Logger.log('根据产品id获取产品信息')
     await this.assertProductsAccess(req, params.id);
     return this.productService.detail(params.id);
   }
 
   /**
    * 删除产品
    */
   @ApiOperation({ summary: '删除产品' })
   @Post('/delete')
   async deleteUser(@Body() deleteUserDto: any, @Request() req: any): Promise<boolean> {
     await this.assertProductsAccess(req, deleteUserDto);
     return this.productService.delete(deleteUserDto);
   }

   /**
    * 产品上下架
    * @param params 
    * @returns 
    */
   @ApiOperation({summary:'产品上下架更新'})
   @Post('/updateProductStatus')
   async updateProductIsActive(@Body() params, @Request() req: any):Promise<any>{
    await this.assertProductsAccess(req, params && params.ids);
    return this.productService.updateProductInfo(params);
   }

   /**
    * 快捷修改商品名称
    */
   @SkipLog()
   @ApiOperation({ summary: '快捷修改商品名称' })
   @Post('/updateProductName')
   async updateProductName(@Body() params: any, @Request() req: any, @CurrentUser() userInfo: UserInfoDto): Promise<any> {
    await this.assertProductsAccess(req, params && params.id);
    return this.productService.updateProductName(params, userInfo);
   }

    /**
    * 批量改分组、描述
    * @param params 
    * @returns 
    */
    @ApiOperation({summary:'批量改分组、描述'})
    @Post('/batch_update_info')
    async batchUpdateInfo(@Body() params, @Request() req: any):Promise<any>{
      await this.assertProductsAccess(req, params && params.productIds);
      return this.productService.batchUpdateInfo(params);
    }

  @SkipLog()
  @ApiOperation({ summary: '查询所有分组信息' })
  @Get('/getProductGroupAll')
  getProductGroupAll(@CurrentUser() userInfo: UserInfoDto):Promise<any> {
    return  this.productService.getProductGroupAll(userInfo.business_id);
  }
}