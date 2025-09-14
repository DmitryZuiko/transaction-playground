import { IsInt, Min, IsNumber } from 'class-validator';

export class CreateTransactionDto {
  @IsInt()
  senderId: number;

  @IsInt()
  receiverId: number;

  @IsNumber()
  @Min(0.01)
  amount: number;
}
