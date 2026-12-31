import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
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
import { ApiAuth, PermissionModule } from '../../../common/collections-permission/decorators';
import { ProductGroupEntity } from '../../../../entities/product/product_group.entity';
import { ProductGroupService } from "../service/product_group.service";
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';
import { AuthStoreFilterGuard } from '../../../common/auth/auth.store.guard';
import {
  assertStoreAccess,
  isPlatformUser,
  toPositiveInt,
} from '../../../../utils/store-access';

@SkipLog() // 标记该不需控制器不需要记录日志
@ApiTags('品类管理')
@ApiBearerAuth() // swagger文档设置token
@PermissionModule('品类管理')
@UseGuards(AuthGuard)
@UseGuards(AuthStoreFilterGuard)
@ApiAuth()
@Controller('product_group')
export class ProductGroupController {
    constructor(
        private readonly productGroupService: ProductGroupService,
        @InjectConnection() private readonly connection: Connection,
    ) {}

    /** 商家侧批量校验分组是否属于当前商家；平台用户放行 */
    private async assertGroupsAccess(req: any, groupIds: any): Promise<void> {
        const user = req.user;
        if (isPlatformUser(user)) return;
        const ids = (Array.isArray(groupIds) ? groupIds : [groupIds])
            .map((id) => toPositiveInt(id))
            .filter((id): id is number => id !== null);
        if (!ids.length) throw new BadRequestException('缺少分组ID');
        const businessId = toPositiveInt(user?.business_id);
        if (!businessId) throw new ForbiddenException('用户商家身份无效');
        const placeholders = ids.map(() => '?').join(',');
        const rows = await this.connection.query(
            `SELECT g.id, s.business_id FROM product_group g LEFT JOIN store s ON s.id = g.store_id WHERE g.id IN (${placeholders})`,
            ids,
        );
        if (!Array.isArray(rows) || rows.length !== ids.length) {
            throw new NotFoundException('分组不存在');
        }
        for (const row of rows) {
            if (toPositiveInt(row.business_id) !== businessId) {
                throw new ForbiddenException('无权操作该分组');
            }
        }
    }

    @ApiOperation({ summary: '查询分组菜单列表' })
    @Post('getByCondition')
    list(@Request() req, @Body() query):Promise<any> {
      return this.productGroupService.pageQuery(req,query);
    }

   /**
   * 新建分组
   */
   @ApiOperation({ summary: '新建分组' })
   @Post('add')
   async addUser(@Body() params: Partial<ProductGroupEntity>, @Request() req: any): Promise<ProductGroupEntity> {
     await assertStoreAccess(this.connection, req.user, params.storeId, req.currentStoreId);
     return this.productGroupService.save(params);
   }
 
   /**
    * 编辑分组
    */
   @ApiOperation({ summary: '编辑分组' })
   @Post('edit')
   async updateUser(@Body() params: Partial<ProductGroupEntity>, @Request() req: any): Promise<ProductGroupEntity> {
     if (toPositiveInt(params.id)) {
       await this.assertGroupsAccess(req, params.id);
     }
     if (params.storeId !== undefined) {
       await assertStoreAccess(this.connection, req.user, params.storeId, req.currentStoreId);
     }
     return this.productGroupService.save(params);
   }
 
   /**
    * 删除分组
    */
   @ApiOperation({ summary: '删除分组' })
   @Post('/delete')
   async deleteUser(@Body() deleteUserDto: any, @Request() req: any): Promise<boolean> {
     await this.assertGroupsAccess(req, deleteUserDto);
     return this.productGroupService.delete(deleteUserDto);
   }

  @ApiOperation({ summary: '查询所有分组' })
  @Post('/productGroupAll')
  productGroupAll(@Request() req, @Body() params):Promise<any> {
    return  this.productGroupService.productGroupAll(req,params);
  }

  @ApiOperation({ summary: '查询门店分组菜单' })
  @Get('/fetchProductGroup')
  fetchProductGroup(@Request() req, @Query('storeId') storeId):Promise<ProductGroupEntity[]>{
     return this.productGroupService.fetchProductGroup(req, storeId);
  }
}