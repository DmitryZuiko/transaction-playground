import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import Decimal from 'decimal.js';
import { RedisService } from 'src/redis/redis.service';

@Injectable()
export class UsersService {
  private readonly TTL = 300; // 5 minutes

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async createUser(name: string, initialBalance: string | number = '0.00') {
    try {
      const balance = new Decimal(initialBalance).toFixed(2);
      const user = await this.prisma.user.create({
        data: {
          name,
          balance,
        },
      });

      return user;
    } catch (error) {
      console.log('Error in UsersService: createUser');
      throw error;
    }
  }

  async findById(id: number) {
    try {
      const user = await this.prisma.user.findUnique({ where: { id } });

      if (!user) {
        throw new NotFoundException('User not found');
      }

      return user;
    } catch (error) {
      console.log('Error in UsersService: findById');
      throw error;
    }
  }

  async getBalance(userId: number) {
    try {
      const key = this.balanceKey(userId);
      const cached = await this.redis.get<{ balance: string }>(key);

      if (cached) {
        return { userId, balance: cached.balance };
      }

      const user = await this.findById(userId);

      // ensure string representation for precision
      const balance = new Decimal(user.balance.toString()).toFixed(2);

      await this.redis.set(key, { balance }, this.TTL);

      return { userId, balance };
    } catch (error) {
      console.log('Error in UsersService: getBalance');
      throw error;
    }
  }

  // For administrative/internal adjustments
  async setBalance(userId: number, newBalance: string | number) {
    try {
      const nb = new Decimal(newBalance).toFixed(2);

      await this.prisma.user.update({
        where: { id: userId },
        data: { balance: nb },
      });
      await this.redis.invalidateUserBalance(userId);

      return { userId, balance: nb };
    } catch (error) {
      console.log('Error in UsersService: setBalance');
      throw error;
    }
  }

  private balanceKey(userId: number) {
    return `user:${userId}:balance`;
  }
}
