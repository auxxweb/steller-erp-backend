/** Map a Mongoose doc or lean plain object to public JSON via schema method. */
export const toPublicJson = (Model, doc) => {
  if (!doc) return null;
  if (typeof doc.toPublicJSON === 'function') return doc.toPublicJSON();
  return Model.prototype.toPublicJSON.call(doc);
};
