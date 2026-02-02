// models/copilotDailyUsage.model.js
const mongoose = require('mongoose');

const CopilotDailyUsageSchema = new mongoose.Schema({
  companyId: { type: String, required: true, index: true },
  userId: { type: String, required: true, index: true },
  day: { type: String, required: true, index: true }, // YYYYMMDD

  count: { type: Number, default: 0 },
  limit: { type: Number, default: 5 },

  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
}, { collection: 'copilot_daily_usage' });

CopilotDailyUsageSchema.index({ companyId: 1, userId: 1, day: 1 }, { unique: true });

module.exports = mongoose.model('CopilotDailyUsage', CopilotDailyUsageSchema);
