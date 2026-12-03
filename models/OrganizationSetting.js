import mongoose from 'mongoose';
import { defaultSchemaOptions } from './plugins/schemaOptions.js';

const organizationSettingSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    risk: {
      prebookCancellationLimit: {
        type: Number,
        min: 0,
        default: 2,
      },
    },
    gst: {
      gstNumber: { type: String, trim: true, uppercase: true, default: '' },
      gstPercentage: { type: Number, min: 0, max: 100, default: 18 },
      pricesIncludeGst: { type: Boolean, default: false },
    },
    attendance: {
      geoFenceEnabled: { type: Boolean, default: false },
      latitude: { type: Number, default: null },
      longitude: { type: Number, default: null },
      radiusMeters: { type: Number, min: 10, max: 50000, default: 100 },
      locationLabel: { type: String, trim: true, maxlength: 200, default: '' },
    },
    invoiceShare: {
      /** WhatsApp message template; placeholders like {customerName}, {invoiceLink}. */
      whatsappMessage: { type: String, trim: true, maxlength: 1000, default: '' },
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  defaultSchemaOptions,
);

organizationSettingSchema.methods.toPublicJSON = function toPublicJSON() {
  return {
    id: this._id,
    key: this.key,
    risk: {
      prebookCancellationLimit: this.risk?.prebookCancellationLimit ?? 2,
    },
    gst: {
      gstNumber: this.gst?.gstNumber ?? '',
      gstPercentage: this.gst?.gstPercentage ?? 18,
      pricesIncludeGst: Boolean(this.gst?.pricesIncludeGst),
    },
    attendance: {
      geoFenceEnabled: Boolean(this.attendance?.geoFenceEnabled),
      latitude: this.attendance?.latitude ?? null,
      longitude: this.attendance?.longitude ?? null,
      radiusMeters: this.attendance?.radiusMeters ?? 100,
      locationLabel: this.attendance?.locationLabel ?? '',
    },
    invoiceShare: {
      whatsappMessage: this.invoiceShare?.whatsappMessage ?? '',
    },
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

const OrganizationSetting = mongoose.model('OrganizationSetting', organizationSettingSchema);

export default OrganizationSetting;
