import { Router } from 'express';
import {
  getStats,
  list,
  getOne,
  create,
  update,
  remove,
} from '../controllers/categoryController.js';
import { protect, authorize } from '../middleware/auth.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import {
  validateCreateCategory,
  validateUpdateCategory,
  validateCategoryQuery,
} from '../validators/categoryValidator.js';
import { ROLES } from '../models/constants/enums.js';

const router = Router();

const categoryRead = authorize(ROLES.SUPER_ADMIN, ROLES.BRANCH_ADMIN, ROLES.EMPLOYEE);
const categoryWrite = authorize(ROLES.SUPER_ADMIN, ROLES.BRANCH_ADMIN);

router.use(protect);

router.get('/stats', categoryRead, getStats);
router.get('/', categoryRead, validateQuery(validateCategoryQuery), list);
router.get('/:id', categoryRead, getOne);
router.post('/', categoryWrite, validateBody(validateCreateCategory), create);
router.patch('/:id', categoryWrite, validateBody(validateUpdateCategory), update);
router.delete('/:id', categoryWrite, remove);

export default router;
