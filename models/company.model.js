const mongoose = require('mongoose');

const companySchema = new mongoose.Schema({
  companyId: { type: String, required: true, unique: true, trim: true, maxlength: 80 },
  name:      { type: String, required: true, trim: true, maxlength: 120 },
  plan:      { type: String, default: 'free', trim: true, maxlength: 40 },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Company', companySchema);
