// models/copilotCache.model.js
const mongoose = require('mongoose');

const CopilotCacheSchema = new mongoose.Schema({
  companyId: { type: String, required: true, index: true },
  key: { type: String, required: true }, // cache key (hash o string normalizada)

  fingerprint: {
    app: String,
    service: String,
    pattern: String,
    severity: String,
    window: String
  },

  request: {
    question: String,
    context: mongoose.Schema.Types.Mixed
  },

  response: {
    replyText: String,
    structured: mongoose.Schema.Types.Mixed
  },

  model: { type: String, default: 'unknown' },

  usage: {
    promptTokens: Number,
    completionTokens: Number,
    totalTokens: Number,
    estimatedCostUsd: Number
  },

  cache: {
    hits: { type: Number, default: 0 },
    lastHitAt: { type: Date, default: null }
  },

  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, index: true } // TTL
}, { collection: 'copilot_cache' });

CopilotCacheSchema.index({ companyId: 1, key: 1 }, { unique: true });
// TTL (Mongo expira cuando expiresAt < now)
CopilotCacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('CopilotCache', CopilotCacheSchema);
