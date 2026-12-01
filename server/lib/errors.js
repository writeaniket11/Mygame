// Application error with a stable machine-readable code and HTTP status.
export class AppError extends Error {
  constructor(code, message, status = 400, details) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

// Map database error codes raised by our triggers / constraints to AppErrors.
export function fromDbError(err) {
  if (!err || typeof err.code !== 'string') return null;
  switch (err.code) {
    case 'LS031':
      return new AppError('BETTING_CLOSED', 'Betting Closed – Please wait for the next round.', 409);
    case 'LS035':
      return new AppError('ACCOUNT_CANNOT_BET', 'This account cannot place bets.', 403);
    case 'LS030':
      return new AppError('ROUND_NOT_FOUND', 'That round does not exist.', 404);
    case 'LS033':
      return new AppError('BET_IMMUTABLE', 'Submitted bets are locked and cannot be changed.', 409);
    case '23514': // check_violation – users.balance >= 0
      if (err.constraint === 'users_balance_check') {
        return new AppError('INSUFFICIENT_POINTS', 'You do not have enough points for this bet.', 422);
      }
      return null;
    case '23505': // unique_violation
      if (err.constraint === 'bets_round_id_user_id_number_key') {
        return new AppError('NUMBER_ALREADY_BET', 'You already placed a bet on one of these numbers this round.', 409);
      }
      return null;
    default:
      return null;
  }
}
