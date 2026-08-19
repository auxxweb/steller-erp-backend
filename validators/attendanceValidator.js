import { PUNCH_ACTION } from '../models/constants/enums.js';

export const validatePunchAction = (body) => {
  const errors = [];
  if (!body.action || !Object.values(PUNCH_ACTION).includes(body.action)) {
    errors.push('Valid action is required (punch_in, start_break, end_break, punch_out)');
  }

  if (body.latitude != null && body.latitude !== '') {
    const lat = Number(body.latitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      errors.push('Latitude must be between -90 and 90');
    }
  }
  if (body.longitude != null && body.longitude !== '') {
    const lng = Number(body.longitude);
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      errors.push('Longitude must be between -180 and 180');
    }
  }

  return errors;
};
