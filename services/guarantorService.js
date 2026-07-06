import Guarantor from '../models/Guarantor.js';
import AppError from '../utils/AppError.js';
import { uploadGuarantorDocumentFiles } from './uploadService.js';
import { getCustomerById } from './customerService.js';

const formatGuarantor = (doc) => doc.toPublicJSON();

export const listGuarantors = async (customerId, actor) => {
  const customer = await getCustomerById(customerId, actor);
  const guarantors = await Guarantor.find({ customer: customer._id }).sort({
    isPrimary: -1,
    name: 1,
  });
  return guarantors.map(formatGuarantor);
};

export const getGuarantorById = async (customerId, guarantorId, actor) => {
  await getCustomerById(customerId, actor);
  const guarantor = await Guarantor.findOne({ _id: guarantorId, customer: customerId });
  if (!guarantor) throw new AppError('Guarantor not found', 404);
  return guarantor;
};

export const createGuarantor = async (customerId, payload, actor) => {
  const customer = await getCustomerById(customerId, actor);

  if (payload.isPrimary) {
    await Guarantor.updateMany({ customer: customer._id }, { isPrimary: false });
  }

  const guarantor = await Guarantor.create({
    customer: customer._id,
    branch: customer.branch?._id || customer.branch,
    name: payload.name.trim(),
    phone: payload.phone.trim(),
    email: payload.email?.toLowerCase().trim(),
    relationship: payload.relationship?.trim(),
    address: payload.address,
    idProof: payload.idProof,
    isPrimary: Boolean(payload.isPrimary),
    notes: payload.notes?.trim(),
    createdBy: actor._id,
  });

  return guarantor;
};

export const updateGuarantor = async (customerId, guarantorId, payload, actor) => {
  const guarantor = await getGuarantorById(customerId, guarantorId, actor);

  if (payload.isPrimary) {
    await Guarantor.updateMany(
      { customer: customerId, _id: { $ne: guarantor._id } },
      { isPrimary: false },
    );
  }

  if (payload.name !== undefined) guarantor.name = payload.name.trim();
  if (payload.phone !== undefined) guarantor.phone = payload.phone.trim();
  if (payload.email !== undefined) guarantor.email = payload.email?.toLowerCase().trim();
  if (payload.relationship !== undefined) guarantor.relationship = payload.relationship?.trim();
  if (payload.address !== undefined) guarantor.address = payload.address;
  if (payload.idProof !== undefined) {
    guarantor.idProof = payload.idProof
      ? {
          ...(guarantor.idProof?.toObject?.() || guarantor.idProof || {}),
          ...payload.idProof,
        }
      : undefined;
  }
  if (payload.documents !== undefined) {
    guarantor.documents = (payload.documents || []).map((d) => ({
      name: d.name || 'document',
      url: d.url,
      publicId: d.publicId,
      mimeType: d.mimeType,
      uploadedAt: d.uploadedAt ? new Date(d.uploadedAt) : new Date(),
    }));
  }
  if (payload.isPrimary !== undefined) guarantor.isPrimary = payload.isPrimary;
  if (payload.notes !== undefined) guarantor.notes = payload.notes?.trim();

  await guarantor.save();
  return guarantor;
};

export const deleteGuarantor = async (customerId, guarantorId, actor) => {
  const guarantor = await getGuarantorById(customerId, guarantorId, actor);
  await Guarantor.findByIdAndDelete(guarantor._id);
  return formatGuarantor(guarantor);
};

export const uploadGuarantorDocuments = async (customerId, guarantorId, files, meta, actor) => {
  const guarantor = await getGuarantorById(customerId, guarantorId, actor);
  const uploadResult = await uploadGuarantorDocumentFiles(files, actor, {
    branchId: guarantor.branch,
    customerId: guarantor.customer,
    guarantorId: guarantor._id,
  });

  const newDocs = uploadResult.uploaded.map((file, i) => ({
    name: meta.name || files[i]?.originalname || 'Guarantor document',
    url: file.url,
    publicId: file.publicId,
    mimeType: file.mimeType || files[i]?.mimetype,
    uploadedAt: new Date(),
  }));

  if (!guarantor.documents) guarantor.documents = [];
  guarantor.documents.push(...newDocs);

  if (meta.type && meta.number?.trim()) {
    guarantor.idProof = {
      ...(guarantor.idProof?.toObject?.() || guarantor.idProof || {}),
      type: meta.type,
      number: meta.number.trim(),
      documentUrl: newDocs[0]?.url || guarantor.idProof?.documentUrl,
    };
  } else if (newDocs[0]?.url && !guarantor.idProof?.documentUrl) {
    guarantor.idProof = {
      ...(guarantor.idProof?.toObject?.() || guarantor.idProof || {}),
      documentUrl: newDocs[0].url,
    };
  }

  await guarantor.save();
  return { guarantor, uploaded: newDocs, failed: uploadResult.failed };
};
