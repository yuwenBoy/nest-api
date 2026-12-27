import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { UserAddressEntity } from '../../../../entities/client/user_address.entity';
import { Not, Repository } from 'typeorm';
import { CreateAddressDto, UpdateAddressDto } from '../dto/user.address.dto';
import { IdDto } from '../dto/id.dto';
import { buildAddressText, geocodeAddress } from '../../../../utils/geocode';

@Injectable()
export class UserAddressService {
   constructor(
    @InjectRepository(UserAddressEntity)
    private addressRepository: Repository<UserAddressEntity>,
  ) {}

  /**
   * 获取当前用户的地址列表
   * @param customerId 顾客ID
   */
  async findAll(customerId: number) {
    return this.addressRepository.find({
      where: { profileUserId:customerId, deletedAt: null },
      order: { isDefault: 'DESC', updatedAt: 'DESC' }, // 默认地址排前面
    });
  }

  /**
   * 获取地址详情
   * @param id 地址ID
   * @param customerId 顾客ID（权限校验）
   */
  async findOne(id: number, customerId: number) {
    const address = await this.addressRepository.findOne({
      where: { id, profileUserId:customerId, deletedAt: null },
    });

    if (!address) {
      throw new NotFoundException('地址不存在或无访问权限');
    }

    return address;
  }

  /**
   * 新增地址
   * @param createAddressDto 地址信息
   * @param customerId 顾客ID
   */
  async create(createAddressDto: CreateAddressDto, customerId: number) {
    // 如果设置为默认地址，先把当前用户的其他默认地址改为非默认
    if (createAddressDto.isDefault) {
      await this.addressRepository.update(
        { profileUserId:customerId, isDefault: 1, deletedAt: null },
        { isDefault: 0 },
      );
    }

    // 未手填坐标时，按地址文本自动解析经纬度，供配送范围校验使用
    const coords =
      createAddressDto.latitude && createAddressDto.longitude
        ? { latitude: createAddressDto.latitude, longitude: createAddressDto.longitude }
        : (await geocodeAddress(buildAddressText(createAddressDto), createAddressDto.city)) || {};

    const address = this.addressRepository.create({
      ...createAddressDto,
      ...coords,
      profileUserId:customerId,
      isDefault: createAddressDto.isDefault, // 转数字存储
    });

    return this.addressRepository.save(address);
  }

  /**
   * 编辑地址
   * @param updateAddressDto 地址信息
   * @param customerId 顾客ID
   */
  async update(updateAddressDto: UpdateAddressDto, customerId: number) {
    // 先校验地址是否存在且属于当前用户
    await this.findOne(updateAddressDto.id, customerId);

    console.log(updateAddressDto.isDefault);
    // 如果设置为默认地址，先把其他默认地址改为非默认
    if (updateAddressDto.isDefault==1) {
      await this.addressRepository.update(
        { 
          profileUserId:customerId, 
          isDefault: updateAddressDto.isDefault, 
          deletedAt: null,
          id: Not(updateAddressDto.id), // 排除当前地址
        },
        { isDefault: 0 },
      );
    }

    // 未传坐标时自动按地址文本解析（编辑地址文本后也会重新解析）
    const coords =
      updateAddressDto.latitude && updateAddressDto.longitude
        ? { latitude: updateAddressDto.latitude, longitude: updateAddressDto.longitude }
        : (await geocodeAddress(buildAddressText(updateAddressDto), updateAddressDto.city)) || {};

    await this.addressRepository.update(
      { id: updateAddressDto.id, profileUserId:customerId },
      {
        ...updateAddressDto,
        ...coords,
        isDefault: updateAddressDto.isDefault,
      },
    );

    return this.findOne(updateAddressDto.id, customerId);
  }

  /**
   * 设置默认地址
   * @param idDto 地址ID
   * @param customerId 顾客ID
   */
  async setDefault(idDto: IdDto, customerId: number) {
    // 校验地址是否存在
    await this.findOne(idDto.id, customerId);

    // 1. 把所有地址改为非默认
    await this.addressRepository.update(
      { profileUserId:customerId, isDefault: 1 },
      { isDefault: 0 },
    );

    // 2. 设置当前地址为默认
    await this.addressRepository.update(
      { id: idDto.id, profileUserId:customerId },
      { isDefault: 1 },
    );

    return { message: '设置默认地址成功' };
  }

  /**
   * 删除地址（软删除）
   * @param idDto 地址ID
   * @param customerId 顾客ID
   */
  async remove(idDto: IdDto, customerId: number) {
    // 校验地址是否存在
    const address = await this.findOne(idDto.id, customerId);

    // 软删除
    await this.addressRepository.softDelete({ id: address.id, profileUserId:address.profileUserId });

    return { message: '删除地址成功' };
  }

  /**
   * 获取当前用户默认地址
   * @param customerId 顾客ID
   * @returns 
   */
  async getDefaultAddress(customerId: number) {
    const result = await this.addressRepository.findOne({
      where: { profileUserId:customerId, isDefault: 1, deletedAt: null },
      order: { updatedAt: 'DESC' },
    });
    if (!result) return null;
    return {
      id: result.id,
      name: result.receiver,
      phone: result.phone,
      detail: result.detailAddress,
      latitude: result.latitude,
      longitude: result.longitude,
    };
  }
}
