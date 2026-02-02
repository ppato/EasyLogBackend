// models/runbook.model.js
const mongoose = require('mongoose');

const RunbookSchema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, index: true },
    userId: { type: String, default: null },

    app: { type: String, default: '' },
    service: { type: String, default: '' },
    severity: { type: String, enum: ['critical', 'warning', 'info'], default: 'critical' },
    pattern: { type: String, default: '' },

    title: { type: String, required: true },
    summary: { type: String, required: true },

    // texto completo (respuesta del Copilot)
    content: { type: String, required: true },

    // para evitar duplicados (idempotencia)
    cacheKey: { type: String, default: null },

    // metadatos opcionales
    source: {
      model: { type: String, default: null },
      cacheHit: { type: Boolean, default: false },
      origin: { type: String, enum: ['mongo', 'openai', 'unknown'], default: 'unknown' }
    }
  },
  { timestamps: true }
);

// evita duplicados por compañía + cacheKey (si cacheKey viene)
RunbookSchema.index(
  { companyId: 1, cacheKey: 1 },
  { unique: true, partialFilterExpression: { cacheKey: { $type: 'string' } } }
);

// listados rápidos
RunbookSchema.index({ companyId: 1, createdAt: -1 });

module.exports = mongoose.model('Runbook', RunbookSchema);
