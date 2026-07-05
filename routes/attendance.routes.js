import { Router } from 'express';
import { protect, authorize } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { ROLES } from '../models/constants/enums.js';
import * as attendanceController from '../controllers/attendanceController.js';
import { validatePunchAction } from '../validators/attendanceValidator.js';

const router = Router();

const punchRoles = authorize(ROLES.EMPLOYEE, ROLES.BRANCH_ADMIN);

router.use(protect);

router.get('/me', punchRoles, attendanceController.getMyCalendar);
router.get('/today', punchRoles, attendanceController.getTodayStatus);
router.post('/punch', punchRoles, validateBody(validatePunchAction), attendanceController.punch);

export default router;
