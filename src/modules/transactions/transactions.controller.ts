import { Body, Controller, Post } from '@nestjs/common';
import { TransactionsService } from './transactions.service';
import { CreateTransactionDto } from './dto/create-transaction.dto';

@Controller('transaction')
export class TransactionsController {
  constructor(private readonly txService: TransactionsService) {}

  @Post()
  async transfer(@Body() dto: CreateTransactionDto) {
    const { senderId, receiverId, amount } = dto;
    const result = await this.txService.transfer(senderId, receiverId, amount);

    return result;
  }
}
