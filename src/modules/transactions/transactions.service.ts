import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { ConfigService } from '@nestjs/config';
import Decimal from 'decimal.js';
import { Strategy } from 'src/common/types/strategy.type';
import { Prisma, User } from '@prisma/client';
import { Strategies } from 'src/common/enums/strategies.enum';
import { EnvVariables } from 'src/common/enums/envVariables.enum';

@Injectable()
export class TransactionsService {
  private strategy: Strategy;
  private isolationLevel: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    config: ConfigService,
  ) {
    this.strategy =
      config.get(EnvVariables.TRANSACTION_STRATEGY) || Strategies.PESSIMISTIC;
    this.isolationLevel =
      config.get(EnvVariables.ISOLATION_LEVEL) || 'ReadCommitted';
  }

  async transfer(senderId: number, receiverId: number, amountNum: number) {
    if (senderId === receiverId)
      throw new BadRequestException('Sender and receiver must differ');

    if (!amountNum || amountNum <= 0)
      throw new BadRequestException('Amount must be > 0');

    const amount = new Decimal(amountNum);

    switch (this.strategy) {
      case Strategies.PESSIMISTIC:
        return this.transferPessimistic(senderId, receiverId, amount);

      case Strategies.OPTIMISTIC:
        return this.transferOptimistic(senderId, receiverId, amount);

      case Strategies.ATOMIC:
        return this.transferAtomic(senderId, receiverId, amount);

      case Strategies.ISOLATION:
        return this.transferWithIsolation(senderId, receiverId, amount);

      case Strategies.NO_TRANSACTION:
        return this.transferNoTransaction(senderId, receiverId, amount);

      default:
        return this.transferPessimistic(senderId, receiverId, amount);
    }
  }

  // PESSIMISTIC: SELECT ... FOR UPDATE
  private async transferPessimistic(
    senderId: number,
    receiverId: number,
    amount: Decimal,
  ) {
    return await this.prisma.$transaction(async (tx) => {
      // lock sender row
      const senderRows = await tx.$queryRawUnsafe<User[]>(
        `SELECT id, balance, version FROM "User" WHERE id = $1 FOR UPDATE`,
        senderId,
      );

      if (!senderRows?.length)
        throw new BadRequestException('Sender not found');

      const sender = senderRows[0];
      const senderBalance = new Decimal(sender.balance.toString());

      if (senderBalance.lt(amount)) {
        // log failed transaction
        await tx.transaction.create({
          data: {
            senderId,
            receiverId,
            amount: amount.toFixed(2),
            status: 'error',
          },
        });

        throw new BadRequestException('Insufficient funds');
      }

      await tx.user.update({
        where: { id: senderId },
        data: { balance: { decrement: amount.toFixed(2) } },
      });

      await tx.user.update({
        where: { id: receiverId },
        data: { balance: { increment: amount.toFixed(2) } },
      });

      const record = await tx.transaction.create({
        data: {
          senderId,
          receiverId,
          amount: amount.toFixed(2),
          status: 'success',
        },
      });

      // invalidate caches
      await this.redis.invalidateUserBalance(senderId);
      await this.redis.invalidateUserBalance(receiverId);

      return { ok: true, transactionId: record.id };
    });
  }

  private async invalidateCaches(ids: number[]) {
    await Promise.all(ids.map((id) => this.redis.invalidateUserBalance(id)));
  }

  // OPTIMISTIC: update where version = old_version using updateMany semantics
  private async transferOptimistic(
    senderId: number,
    receiverId: number,
    amount: Decimal,
  ) {
    return await this.prisma.$transaction(async (tx) => {
      const sender = await tx.user.findUnique({ where: { id: senderId } });

      if (!sender) {
        throw new BadRequestException('Sender not found');
      }

      const senderBalance = new Decimal(sender.balance.toString());

      if (senderBalance.lt(amount)) {
        await tx.transaction.create({
          data: {
            senderId,
            receiverId,
            amount: amount.toFixed(2),
            status: 'error',
          },
        });

        throw new BadRequestException('Insufficient funds');
      }

      const updated = await tx.user.updateMany({
        where: { id: senderId, version: sender.version },
        data: {
          balance: { decrement: amount.toFixed(2) },
          version: { increment: 1 },
        },
      });

      if (updated.count === 0) {
        // conflict
        await tx.transaction.create({
          data: {
            senderId,
            receiverId,
            amount: amount.toFixed(2),
            status: 'error',
          },
        });

        throw new BadRequestException('Optimistic lock conflict');
      }

      await tx.user.update({
        where: { id: receiverId },
        data: { balance: { increment: amount.toFixed(2) } },
      });

      const record = await tx.transaction.create({
        data: {
          senderId,
          receiverId,
          amount: amount.toFixed(2),
          status: 'success',
        },
      });

      await this.invalidateCaches([senderId, receiverId]);

      return { ok: true, transactionId: record.id };
    });
  }

  // ATOMIC: use update decrement/increment inside transaction (no SELECT FOR UPDATE)
  private async transferAtomic(
    senderId: number,
    receiverId: number,
    amount: Decimal,
  ) {
    return await this.prisma.$transaction(async (tx) => {
      // check balance first
      const sender = await tx.user.findUnique({ where: { id: senderId } });

      if (!sender) {
        throw new BadRequestException('Sender not found');
      }

      const senderBalance = new Decimal(sender.balance.toString());

      if (senderBalance.lt(amount)) {
        await tx.transaction.create({
          data: {
            senderId,
            receiverId,
            amount: amount.toFixed(2),
            status: 'error',
          },
        });

        throw new BadRequestException('Insufficient funds');
      }

      await tx.user.update({
        where: { id: senderId },
        data: { balance: { decrement: amount.toFixed(2) } },
      });

      await tx.user.update({
        where: { id: receiverId },
        data: { balance: { increment: amount.toFixed(2) } },
      });

      const record = await tx.transaction.create({
        data: {
          senderId,
          receiverId,
          amount: amount.toFixed(2),
          status: 'success',
        },
      });

      await this.invalidateCaches([senderId, receiverId]);

      return { ok: true, transactionId: record.id };
    });
  }

  // ISOLATION: start transaction with a specific isolation level (Prisma supports an option)
  private async transferWithIsolation(
    senderId: number,
    receiverId: number,
    amount: Decimal,
  ) {
    const isolation = this.isolationLevel as Prisma.TransactionIsolationLevel;

    return await this.prisma.$transaction(
      async (tx) => {
        const sender = await tx.user.findUnique({ where: { id: senderId } });

        if (!sender) {
          throw new BadRequestException('Sender not found');
        }

        const senderBalance = new Decimal(sender.balance.toString());

        if (senderBalance.lt(amount)) {
          await tx.transaction.create({
            data: {
              senderId,
              receiverId,
              amount: amount.toFixed(2),
              status: 'error',
            },
          });

          throw new BadRequestException('Insufficient funds');
        }

        await tx.user.update({
          where: { id: senderId },
          data: { balance: { decrement: amount.toFixed(2) } },
        });

        await tx.user.update({
          where: { id: receiverId },
          data: { balance: { increment: amount.toFixed(2) } },
        });

        const record = await tx.transaction.create({
          data: {
            senderId,
            receiverId,
            amount: amount.toFixed(2),
            status: 'success',
          },
        });

        await this.invalidateCaches([senderId, receiverId]);

        return { ok: true, transactionId: record.id };
      },
      { isolationLevel: isolation },
    );
  }

  // NO_TRANSACTION: not recommended, separate queries
  private async transferNoTransaction(
    senderId: number,
    receiverId: number,
    amount: Decimal,
  ) {
    const sender = await this.prisma.user.findUnique({
      where: { id: senderId },
    });

    if (!sender) {
      throw new BadRequestException('Sender not found');
    }

    const senderBalance = new Decimal(sender.balance.toString());

    if (senderBalance.lt(amount)) {
      await this.prisma.transaction.create({
        data: {
          senderId,
          receiverId,
          amount: amount.toFixed(2),
          status: 'error',
        },
      });

      throw new BadRequestException('Insufficient funds');
    }

    await this.prisma.user.update({
      where: { id: senderId },
      data: { balance: { decrement: amount.toFixed(2) } },
    });

    await this.prisma.user.update({
      where: { id: receiverId },
      data: { balance: { increment: amount.toFixed(2) } },
    });

    const record = await this.prisma.transaction.create({
      data: {
        senderId,
        receiverId,
        amount: amount.toFixed(2),
        status: 'success',
      },
    });

    await this.invalidateCaches([senderId, receiverId]);

    return { ok: true, transactionId: record.id };
  }
}
