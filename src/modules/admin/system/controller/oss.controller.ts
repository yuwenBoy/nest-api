import {
  Body,
  Controller,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../../../common/collections-permission/decorators/current.user';
import { UserInfoDto } from '../dto/user/userInfo.dto';
import { OssService } from '../service/oss.service';
import { AuthGuard } from '../../../common/auth/auth.guard';
import { ApiAuth } from '../../../common/collections-permission/decorators/api.auth';
import { SkipLog } from '../../../../common/decorators/skip-log.decorator';
import { LocalStorageService } from '../service/local-storage.service';
import { Request } from 'express';
import { UserEntity } from '../../../../entities/admin/t_user.entity';
import { getManager } from 'typeorm';
import { UserService } from '../service/user.service';

@SkipLog() // 标记该不需控制器不需要记录日志
@ApiTags('文件存储')
@UseGuards(AuthGuard)
@ApiAuth()
@Controller('oss')
export class OssController {
  constructor(
    private readonly ossService: OssService,
    private readonly localStorageService: LocalStorageService,
    private readonly userService:UserService,
  ) {}

  @Post('/updateAvatar')
  @UseInterceptors(FileInterceptor('avatar'))
  async uploadFile(
    @UploadedFile() avatar: Express.Multer.File,
    @Body() params: { business: string },
    @CurrentUser() user: UserInfoDto,
    @Req() req: Request,
  ): Promise<any> {
    // return await this.ossService.updateAvatar([avatar], user);
      const url = await this.localStorageService.uploadFile(avatar, req);
      const userEntity = await this.userService.updateUserAvatar(user.id, url);
    return {
      code: 200,
      data: url,
      msg: '上传成功',
    };
  }

  //   /***
  //    * 图片上传统一方法
  //    */
  //   @Post('/pictures')
  //   @UseInterceptors(FileInterceptor('file'))
  //   async pictures(@UploadedFile() file:Express.Multer.File,@Body() params:{business:string},@CurrentUser() user:UserInfoDto):Promise<any> {
  //     return await this.ossService.pictures([file]);
  //   }

  @Post('pictures')
  @UseInterceptors(FileInterceptor('file'))
  async uploadImg(@UploadedFile() file: Express.Multer.File, @Req() req: Request) {
    const url = await this.localStorageService.uploadFile(file, req);
    return {
      code: 200,
      data: url,
      msg: '上传成功',
    };
  }

  // 统一删除图片接口
  @Post('removeImg')
  async deleteImg(@Query('imageUrl') imageUrl: string) {
    await this.localStorageService.deleteFile(imageUrl);
    return {
      code: 200,
      msg: '删除图片成功',
    };
  }
}
