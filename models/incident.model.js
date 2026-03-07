// models/incident.model.js
const mongoose = require('mongoose');

const IncidentSchema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, index: true },

    // clave determinística para agrupar logs en un mismo incidente
    fingerprint: { type: String, required: true },

    app: { type: String, default: '' },
    service: { type: String, default: '' },

    severity: {
      type: String,
      enum: ['critical', 'warning', 'info'],
      default: 'critical'
    },

    // “qué pasó”
    pattern: { type: String, default: '' },       // message normalizado / patrón
    title: { type: String, default: '' },         // título amigable (para UI)
    sampleMessage: { type: String, default: '' }, // último message visto

    // estado
    status: {
      type: String,
      enum: ['OPEN', 'ACK', 'RESOLVED'],
      default: 'OPEN',
      index: true
    },

    // time window
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true, index: true },

    // tracking
    occurrences: { type: Number, default: 1, min: 1 },
    lastLogId: { type: mongoose.Schema.Types.ObjectId, ref: 'Log', default: null },

    // acknowledge manual
    ackAt: { type: Date, default: null },
    ackBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

    // resolución manual
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    resolutionNote: { type: String, default: '' }
  },
  { timestamps: true }
);

// Un incidente por company + fingerprint
IncidentSchema.index({ companyId: 1, fingerprint: 1 }, { unique: true });

// listados rápidos
IncidentSchema.index({ companyId: 1, status: 1, lastSeenAt: -1 });

module.exports = mongoose.model('Incident', IncidentSchema);