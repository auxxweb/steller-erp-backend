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
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

const OrganizationSetting = mongoose.model('OrganizationSetting', organizationSettingSchema);

export default OrganizationSetting;
