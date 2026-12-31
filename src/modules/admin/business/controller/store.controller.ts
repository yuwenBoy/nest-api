import { Body, Controller,Get,HttpCode,HttpStatus,Logger,Param,Post, Query, UseGuards } from "@nestjs/common";
import { AuthGuard } from '../../../common/auth/auth.guard';
import { PlatformGuard } from '../../../common/auth/platform.guard';
import { ApiBearerAuth, ApiTags,ApiOperation, ApiOkResponse } from "@nestjs/swagger";
import { ApiAuth, CurrentUser, PermissionModule } from '../../../common/collections-permission/decorators';
import { PageListVo } from '../../../common/page/pageList';
import { UserInfoDto } from "../../system/dto/user/userInfo.dto";
import { StoreService } from "../service/store.service";
import { StoreEntity } from '../../../../entities/store/store.entity';
import { UpdateStoreDTO } from "../dto/UpdateStoreDto";
import { StoreOperationDto } from "../dto/store-operation.dto";
import { StoreOperationTypeEnum, StoreStatusEnum } from '../../../../enum/business_enum';


@ApiTags('门店管理')
@ApiBearerAuth() // swagger文档设置token
@PermissionModule('门店管理')
@UseGuards(AuthGuard)
@ApiAuth()
@Controller('store')
export class StoreController {
    constructor(private readonly storeService: StoreService) {}

     /***
      * 获取分页列表
      */
     @ApiOperation({ summary: '获取分页列表', description: '获取分页列表' })
     @ApiOkResponse({ type: PageListVo, description: '获取门店分页列表' })
     @HttpCode(HttpStatus.OK)
     @Post('/getByCondition')
     pageQuery(@Body() query,@CurrentUser() userInfo: UserInfoDto): Promise<PageListVo> {
       Logger.log(`分页查询接受参数：${JSON.stringify(query)}`);
       return this.storeService.pageQuery(query,userInfo);
     }
      
   /**
   * 店铺管理-新增门店
   */
   @ApiOperation({ summary: '新增门店' })
   @Post('/add')
   addUser(@Body() addUserDto: any,@CurrentUser() userInfo: UserInfoDto): Promise<any> {
     Logger.log(`新增门店接收参数：${JSON.stringify(addUserDto)}`);
     return this.storeService.createStore(addUserDto,userInfo);
   }

   @ApiOperation({ summary: '新增门店驳回后修改并重新提交审核' })
   @Post('/reapplyBranch')
   reapplyBranch(@Body() dto: any, @CurrentUser() userInfo: UserInfoDto): Promise<any> {
     return this.storeService.reapplyBranch(dto, userInfo);
   }

   @ApiOperation({ summary: '删除门店' })
   @Post('/delete')
   deleteStore(@Body() ids: any, @CurrentUser() userInfo: UserInfoDto): Promise<any> {
     return this.storeService.deleteStores(ids, userInfo);
   }

   @Get('/getStoreList')
   getStoreList(@CurrentUser() userInfo: UserInfoDto, @Query('businessId') businessId):Promise<StoreEntity>{
    // 平台端可指定商家查门店，商家端始终只返回自己的门店
    const targetBusinessId =
      Number(userInfo.userType) === 1 && Number(businessId) > 0
        ? Number(businessId)
        : userInfo.business_id;
    return this.storeService.getStoreList(targetBusinessId);
   }
 
   /**
    * 店铺管理-编辑门店
    */
   @ApiOperation({ summary: '编辑门店' })
   @Post('/edit')
   updateUser(@Body() entityDto: any, @CurrentUser() userInfo: UserInfoDto): Promise<any> {
     Logger.log(`编辑门店接收参数：${JSON.stringify(entityDto)}`);
     return this.storeService.updateStore(entityDto, userInfo);
   }

    /**
   * 修改门店信息并提交审核
   * @param storeId 门店ID
   * @param dto 修改内容
   * @param req 请求对象（含当前登录用户ID）
   */
  @Post('updateAndSubmitAudit')
  async updateAndSubmitAudit(
    @Body() dto: UpdateStoreDTO,
    @CurrentUser() userInfo: UserInfoDto,
  ) {
    const userId = userInfo.id; // 从token解析的用户ID
    return this.storeService.updateStoreAndSubmitAudit(dto, userId, userInfo);
  }

   /**
   * 门店头像修改
   * @param storeId 门店ID
   * @param dto 
   * @param req 请求对象（含当前登录用户ID）
   */
  @HttpCode(HttpStatus.OK)
  @Post('modifyShopAvatar')
  async modifyShopAvatar(
    @Body() dto: any,
    @CurrentUser() userInfo: UserInfoDto,
  ) {
    const userId = userInfo.id; // 从token解析的用户ID
    return this.storeService.modifyShopAvatar(dto, userId, userInfo);
  }

  

  /**
  * 获取门店信息
  * @param dto
  */
  @Post('getShopInfo')
  async getShopInfo(@Body() dto: any, @CurrentUser() userInfo: UserInfoDto): Promise<any> {
    const storeId = dto.storeId;
    const result = await this.storeService.getStoreInfo(storeId, userInfo);
    return result;
  }

  /**
   * 更新门店公告
   */
  @ApiOperation({ summary: '更新门店公告' })
  @Post('updateNotice')
  async updateNotice(@Body() dto: any, @CurrentUser() userInfo: UserInfoDto): Promise<any> {
    return this.storeService.updateNotice(dto, userInfo);
  }

  /**
   * 更新门店简介
   */
  @ApiOperation({ summary: '更新门店简介' })
  @Post('updateIntro')
  async updateIntro(@Body() dto: any, @CurrentUser() userInfo: UserInfoDto): Promise<any> {
    return this.storeService.updateIntro(dto, userInfo);
  }

  /**
   * 上传门店照片
   */
  @ApiOperation({ summary: '上传门店照片' })
  @Post('uploadPhotos')
  async uploadPhotos(@Body() dto: any, @CurrentUser() userInfo: UserInfoDto): Promise<any> {
    return this.storeService.uploadPhotos(dto, userInfo);
  }

  /**
   * 申请解除合作
   */
  @ApiOperation({ summary: '申请解除合作' })
  @Post('applyTerminate')
  async applyTerminate(
    @Body() dto: any,
    @CurrentUser() userInfo: UserInfoDto,
  ): Promise<any> {
    return this.storeService.applyTerminate(dto, userInfo.id, userInfo);
  }

  /**
   * 门店调控记录
   */
  @ApiOperation({ summary: '门店调控记录' })
  @Get('getRegulateRecords')
  async getRegulateRecords(@Query('storeId') storeId: number, @CurrentUser() userInfo: UserInfoDto): Promise<any> {
    return this.storeService.getRegulateRecords(Number(storeId), userInfo);
  }

   // case 1：立即上线
  @Post('online')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '门店立即上线', description: '恢复门店营业状态' })
  async onlineShop(@Body() dto: StoreOperationDto, @CurrentUser() userInfo: UserInfoDto) {
    return await this.storeService.handleStoreOperation(StoreOperationTypeEnum.ONLINE_NOW, dto, userInfo);
  }

  // case 2：5分钟后关店
  @Post('close-delay')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '门店延时关店', description: '设置门店N分钟后自动暂停营业' })
  async closeShopDelay(@Body() dto: StoreOperationDto, @CurrentUser() userInfo: UserInfoDto) {
    return await this.storeService.handleStoreOperation(StoreOperationTypeEnum.DELAY_PAUSE, dto, userInfo);
  }

  // case 3：立即关店
  @Post('close-immediate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '门店立即关店', description: '立即暂停营业中的门店' })
  async closeShopImmediate(@Body() dto: StoreOperationDto, @CurrentUser() userInfo: UserInfoDto) {
    return await this.storeService.handleStoreOperation(StoreOperationTypeEnum.PAUSE_NOW, dto, userInfo);
  }

  // case 4：门店下线
  @Post('offline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '门店下线', description: '手动将门店转为已下线状态' })
  async offlineShop(@Body() dto: StoreOperationDto, @CurrentUser() userInfo: UserInfoDto) {
    return await this.storeService.handleStoreOperation(StoreOperationTypeEnum.OFFLINE_MANUAL, dto, userInfo);
  }

  // 查询门店有效性（状态 + 配置 + 平台管控）
  @Post('validity')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '门店有效性', description: '返回门店当前是否有效、阻断原因与是否可上线' })
  async getValidity(@Body() dto: any, @CurrentUser() userInfo: UserInfoDto) {
    return await this.storeService.getStoreValidity(dto, userInfo);
  }

  // 平台强制下线门店
  @UseGuards(PlatformGuard)
  @Post('platform-offline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '平台强制下线门店', description: '仅平台管理员可操作，需填写原因' })
  async platformOffline(@Body() dto: any, @CurrentUser() userInfo: UserInfoDto) {
    return await this.storeService.platformOffline(dto, userInfo);
  }

  // 平台恢复被强制下线的门店（回到待上线）
  @UseGuards(PlatformGuard)
  @Post('platform-restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '平台恢复门店', description: '将平台强制下线的门店恢复为待上线' })
  async platformRestore(@Body() dto: any, @CurrentUser() userInfo: UserInfoDto) {
    return await this.storeService.platformRestore(dto, userInfo);
  }
}