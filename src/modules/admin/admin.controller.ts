import { Controller, Get, Query } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { Strategies } from 'src/common/enums/strategies.enum';
import { EnvVariables } from 'src/common/enums/envVariables.enum';

@Controller('admin')
export class AdminController {
  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  @Get('transactions')
  async allTransactions(@Query('limit') limit = '100') {
    const l = Math.min(Number(limit) || 100, 1000);
    return this.prisma.transaction.findMany({
      take: l,
      orderBy: { createdAt: 'desc' },
    });
  }

  @Get('strategy')
  getStrategy() {
    return {
      strategy:
        this.config.get<string>(EnvVariables.TRANSACTION_STRATEGY) ||
        Strategies.PESSIMISTIC,
    };
  }
}
