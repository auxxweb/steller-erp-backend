import { RENTAL_STATUS, RENTAL_ITEM_STATUS } from '../models/constants/enums.js';
import AppError from './AppError.js';

/** Statuses for gear that has left the shop (out on rent). */
export const OUT_ON_RENT_STATUSES = [
  RENTAL_STATUS.PICKED_UP,
  RENTAL_STATUS.ACTIVE,
  RENTAL_STATUS.OVERDUE,
  RENTAL_STATUS.MAINTENANCE,
  RENTAL_STATUS.PARTIALLY_RETURNED,
];

/** Prebook bookings still awaiting pickup (not overdue). */
export const AWAITING_PICKUP_STATUSES = [
  RENTAL_STATUS.RESERVED,
  RENTAL_STATUS.CONFIRMED,
];

/** Finished jobs (returned or closed out). */
export const CLOSED_RENTAL_STATUSES = [
  RENTAL_STATUS.RETURNED,
  RENTAL_STATUS.CLOSED,
  RENTAL_STATUS.CANCELLED,
];

const mergeAnd = (match, extraClauses) => ({
  ...match,
  $and: [...(match.$and || []), ...extraClauses],
});

const startedClauses = [
  {
    $or: [{ actualStartAt: { $ne: null } }, { pickedUpAt: { $ne: null } }],
  },
];

const notStartedClauses = [
  { $or: [{ actualStartAt: null }, { actualStartAt: { $exists: false } }] },
  { $or: [{ pickedUpAt: null }, { pickedUpAt: { $exists: false } }] },
];

/**
 * Overview card buckets for rentals hub / dashboards.
 * Splits overdue into return-overdue vs pickup-overdue.
 */
export const buildRentalOverviewBuckets = async (Rental, baseFilter = {}) => {
  const match = baseFilter && Object.keys(baseFilter).length ? { ...baseFilter } : {};

  const [
    activeRentals,
    activeBookings,
    overdueReturns,
    overduePickups,
    closed,
    total,
  ] = await Promise.all([
    Rental.countDocuments(
      mergeAnd(
        {
          ...match,
          status: {
            $in: [
              RENTAL_STATUS.PICKED_UP,
              RENTAL_STATUS.ACTIVE,
              RENTAL_STATUS.MAINTENANCE,
              RENTAL_STATUS.PARTIALLY_RETURNED,
            ],
          },
        },
        startedClauses,
      ),
    ),
    Rental.countDocuments({
      ...match,
      status: { $in: AWAITING_PICKUP_STATUSES },
    }),
    Rental.countDocuments(
      mergeAnd({ ...match, status: RENTAL_STATUS.OVERDUE }, startedClauses),
    ),
    Rental.countDocuments(
      mergeAnd({ ...match, status: RENTAL_STATUS.OVERDUE }, notStartedClauses),
    ),
    Rental.countDocuments({
      ...match,
      status: { $in: CLOSED_RENTAL_STATUSES },
    }),
    Rental.countDocuments(match),
  ]);

  return {
    activeRentals,
    activeBookings,
    overdueReturns,
    overduePickups,
    closed,
    total,
  };
};

/** Statuses that hold inventory / block overlapping bookings */
export const RENTAL_BLOCKING_STATUSES = [
  RENTAL_STATUS.RESERVED,
  RENTAL_STATUS.CONFIRMED,
  RENTAL_STATUS.PICKED_UP,
  RENTAL_STATUS.ACTIVE,
  RENTAL_STATUS.OVERDUE,
  RENTAL_STATUS.MAINTENANCE,
  RENTAL_STATUS.PARTIALLY_RETURNED,
];

/** Item statuses that count as holding a unit */
export const RENTAL_ITEM_BLOCKING_STATUSES = [
  RENTAL_ITEM_STATUS.RESERVED,
  RENTAL_ITEM_STATUS.ISSUED,
];

export const DEFAULT_RESERVATION_TTL_MINUTES = 30;

export const RENTAL_STATUS_TRANSITIONS = {
  [RENTAL_STATUS.DRAFT]: [RENTAL_STATUS.RESERVED, RENTAL_STATUS.CANCELLED],
  [RENTAL_STATUS.RESERVED]: [
    RENTAL_STATUS.CONFIRMED,
    RENTAL_STATUS.PICKED_UP,
    RENTAL_STATUS.ACTIVE,
    RENTAL_STATUS.OVERDUE,
    RENTAL_STATUS.CANCELLED,
  ],
  [RENTAL_STATUS.CONFIRMED]: [
    RENTAL_STATUS.PICKED_UP,
    RENTAL_STATUS.OVERDUE,
    RENTAL_STATUS.CANCELLED,
  ],
  [RENTAL_STATUS.PICKED_UP]: [
    RENTAL_STATUS.ACTIVE,
    RENTAL_STATUS.RETURNED,
    RENTAL_STATUS.PARTIALLY_RETURNED,
    RENTAL_STATUS.MAINTENANCE,
    RENTAL_STATUS.CANCELLED,
  ],
  [RENTAL_STATUS.ACTIVE]: [
    RENTAL_STATUS.OVERDUE,
    RENTAL_STATUS.RETURNED,
    RENTAL_STATUS.PARTIALLY_RETURNED,
    RENTAL_STATUS.MAINTENANCE,
  ],
  [RENTAL_STATUS.OVERDUE]: [
    RENTAL_STATUS.PICKED_UP,
    RENTAL_STATUS.ACTIVE,
    RENTAL_STATUS.RETURNED,
    RENTAL_STATUS.PARTIALLY_RETURNED,
    RENTAL_STATUS.MAINTENANCE,
    RENTAL_STATUS.CANCELLED,
  ],
  [RENTAL_STATUS.PARTIALLY_RETURNED]: [
    RENTAL_STATUS.RETURNED,
    RENTAL_STATUS.MAINTENANCE,
  ],
  [RENTAL_STATUS.MAINTENANCE]: [
    RENTAL_STATUS.ACTIVE,
    RENTAL_STATUS.OVERDUE,
    RENTAL_STATUS.RETURNED,
    RENTAL_STATUS.PARTIALLY_RETURNED,
  ],
  [RENTAL_STATUS.RETURNED]: [RENTAL_STATUS.CLOSED],
  [RENTAL_STATUS.CANCELLED]: [],
  [RENTAL_STATUS.CLOSED]: [],
};

export const assertRentalTransition = (from, to) => {
  const allowed = RENTAL_STATUS_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw new AppError(`Cannot transition rental from ${from} to ${to}`, 400);
  }
};
