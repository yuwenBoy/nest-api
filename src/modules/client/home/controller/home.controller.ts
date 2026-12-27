import {
  Controller,
  Post,
  Get,
  UseGuards,
  Request,
  Body,
  HttpCode,
  Logger,
  HttpStatus,
  HttpException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { HomeService } from '../service/home.service';
import { PageListVo } from '../../../common/page/pageList';
@ApiTags('客户端首页模块')
@Controller('home')
export class HomeController {
  constructor(private readonly homeService: HomeService) {}

  // 获取首页商家附近门店列表
  @Post('storeList')
  @HttpCode(200)
  async storeList(@Body() query): Promise<PageListVo> {
    Logger.log(`分页查询接受参数：${JSON.stringify(query)}`);
    return this.homeService.pageQuery(query);
  }

  // 获取门店经营范围分类（二级分类，用于首页门店筛选）
  @Post('categoryList')
  @HttpCode(200)
  async categoryList(): Promise<any> {
    return this.homeService.getStoreCategories();
  }

  @Post('storeDetail')
  @HttpCode((HttpStatus.OK))
  async getStoreDetail(@Body() query):Promise<any>{
    let storeId = query.storeId || 0;
    if (!storeId) {
        throw new HttpException('缺少参数storeId', HttpStatus.BAD_REQUEST);
    }
    return this.homeService.getStoreDetail(storeId);
  }

  /**
   * 检查配送范围
   * POST /home/checkDeliveryArea
   * Body: { storeId, lng, lat } 或 { storeId, addressId }
   */
  @Post('checkDeliveryArea')
  @HttpCode(HttpStatus.OK)
  async checkDeliveryArea(@Body() body: any): Promise<any> {
    const { storeId, lng, lat, addressId } = body;
    if (!storeId) {
      throw new HttpException('缺少参数storeId', HttpStatus.BAD_REQUEST);
    }
    if ((!lng || !lat) && !addressId) {
      throw new HttpException('缺少参数lng/lat或addressId', HttpStatus.BAD_REQUEST);
    }
    return this.homeService.checkDeliveryArea(
      storeId,
      lng != null ? Number(lng) : undefined,
      lat != null ? Number(lat) : undefined,
      addressId != null ? Number(addressId) : undefined,
    );
  }

  /**
   * 获取今日营业时间状态
   * POST /home/getTodayStatus
   * Body: { storeId }
   */
  @Post('getTodayStatus')
  @HttpCode(HttpStatus.OK)
  async getTodayStatus(@Body() body: any): Promise<any> {
    const { storeId } = body;
    if (!storeId) {
      throw new HttpException('缺少参数storeId', HttpStatus.BAD_REQUEST);
    }
    return this.homeService.getTodayStatus(storeId);
  }
}
