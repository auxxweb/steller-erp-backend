import { PUNCH_ACTION } from '../models/constants/enums.js';

export const validatePunchAction = (body) => {
  const errors = [];
  if (!body.action || !Object.values(PUNCH_ACTION).includes(body.action)) {
    errors.push('Valid action is required (punch_in, start_break, end_break, punch_out)');
  }
  return errors;
};
