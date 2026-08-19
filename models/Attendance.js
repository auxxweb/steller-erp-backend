import mongoose from 'mongoose';
import { ATTENDANCE_STATUS, PUNCH_STATE } from './constants/enums.js';
import { defaultSchemaOptions } from './plugins/schemaOptions.js';

const breakSchema = new mongoose.Schema(
  {
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
  },
  { _id: false },
);

const attendanceSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    branch: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Branch',
      required: true,
      index: true,
    },
    date: {
      type: Date,
      required: true,
    },
    status: {
      type: String,
      enum: { values: Object.values(ATTENDANCE_STATUS), message: 'Invalid attendance status' },
      default: ATTENDANCE_STATUS.PRESENT,
      index: true,
    },
    punchState: {
      type: String,
      enum: { values: Object.values(PUNCH_STATE), message: 'Invalid punch state' },
      default: PUNCH_STATE.OUT,
      index: true,
    },
    checkInAt: { type: Date },
    checkOutAt: { type: Date },
    workMinutes: { type: Number, min: 0, default: 0 },
    breakMinutes: { type: Number, min: 0, default: 0 },
    breaks: { type: [breakSchema], default: [] },
    checkInLocation: {
      lat: { type: Number },
      lng: { type: Number },
      accuracy: { type: Number },
      distanceMeters: { type: Number },
      label: { type: String, trim: true },
    },
    checkOutLocation: {
      lat: { type: Number },
      lng: { type: Number },
      accuracy: { type: Number },
      distanceMeters: { type: Number },
      label: { type: String, trim: true },
    },
    punchInPhoto: {
      url: { type: String, trim: true },
      publicId: { type: String, trim: true },
      thumbnailUrl: { type: String, trim: true },
      capturedAt: { type: Date },
    },
    punchOutPhoto: {
      url: { type: String, trim: true },
      publicId: { type: String, trim: true },
      thumbnailUrl: { type: String, trim: true },
      capturedAt: { type: Date },
    },
    notes: { type: String, trim: true, maxlength: 500 },
    markedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  defaultSchemaOptions,
);

attendanceSchema.index({ user: 1, date: 1 }, { unique: true });
attendanceSchema.index({ branch: 1, date: -1, status: 1 });
attendanceSchema.index({ branch: 1, user: 1, date: -1 });

const computeBreakMinutes = (breaks = [], asOf = new Date()) =>
  breaks.reduce((sum, entry) => {
    if (!entry.startedAt) return sum;
    const end = entry.endedAt || asOf;
    return sum + Math.max(0, Math.round((end - entry.startedAt) / 60000));
  }, 0);

attendanceSchema.methods.recalculateMinutes = function recalculateMinutes(asOf = new Date()) {
  this.breakMinutes = computeBreakMinutes(this.breaks, asOf);

  if (!this.checkInAt) {
    this.workMinutes = 0;
    return;
  }

  const end =
    this.checkOutAt ||
    ([PUNCH_STATE.WORKING, PUNCH_STATE.ON_BREAK].includes(this.punchState) ? asOf : null);

  if (!end) {
    this.workMinutes = 0;
    return;
  }

  const gross = Math.max(0, end - this.checkInAt);
  const breakMs = this.breakMinutes * 60000;
  this.workMinutes = Math.max(0, Math.round((gross - breakMs) / 60000));
};

attendanceSchema.pre('save', function computeWorkMinutes() {
  this.recalculateMinutes(new Date());
});

const Attendance = mongoose.model('Attendance', attendanceSchema);

export default Attendance;
