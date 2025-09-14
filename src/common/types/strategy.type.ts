import { Strategies } from '../enums/strategies.enum';

export type Strategy =
  | Strategies.PESSIMISTIC
  | Strategies.OPTIMISTIC
  | Strategies.ATOMIC
  | Strategies.ISOLATION
  | Strategies.NO_TRANSACTION;
