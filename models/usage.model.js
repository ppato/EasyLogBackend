// models/usage.model.js
const mongoose = require('mongoose');

const UsageSchema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, index: true },

    // Periodo "YYYYMM"
    period: {
      type: String,
      required: true,
      match: /^\d{6}$/,
      index: true,
    },

    // Contador mensual
    logsIngested: {
      type: Number,
      default: 0,
      min: 0,
      set: (v) => Math.max(0, Math.trunc(v)), // fuerza entero y >= 0
    },
  },
  {
    collection: 'usages',
    versionKey: false,
    timestamps: { createdAt: true, updatedAt: true },
  }
);

// ✅ Un registro por (companyId, period)
UsageSchema.index({ companyId: 1, period: 1 }, { unique: true });

// ✅ Para listados recientes por empresa
UsageSchema.index({ companyId: 1, updatedAt: -1 });

// Helper: periodo actual (UTC)
UsageSchema.statics.currentPeriodYYYYMM = function (date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}${m}`;
};

/**
 * Helper simple (SIN límite): incrementa uso con upsert.
 * Útil para métricas donde no necesitas hard-limit.
 */
UsageSchema.statics.incUsage = async function ({ companyId, period, incBy = 1 }) {
  if (!period) period = this.currentPeriodYYYYMM();
  return this.findOneAndUpdate(
    { companyId, period },
    {
      $setOnInsert: { companyId, period, logsIngested: 0 },
      $inc: { logsIngested: incBy },
    },
    { upsert: true, new: true }
  ).lean();
};

/**
 * ✅ Consumo de cuota ATÓMICO (HARD-LIMIT).
 * - Crea el doc si no existe
 * - Incrementa solo si logsIngested <= (limit - incBy)
 * - Si no hay cupo, devuelve null
 * - Retry 1 vez en caso de E11000 por carrera de upsert
 */
UsageSchema.statics.consumeMonthlyQuota = async function ({
  companyId,
  period,
  limit,
  incBy = 1,
}) {
  if (!period) period = this.currentPeriodYYYYMM();

  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) {
    throw new Error('consumeMonthlyQuota: invalid limit');
  }

  const maxBefore = limit - incBy;

  const run = () =>
    this.findOneAndUpdate(
      {
        companyId,
        period,
        $or: [
          { logsIngested: { $exists: false } },
          { logsIngested: { $lte: maxBefore } },
        ],
      },
      {
        $setOnInsert: { companyId, period, logsIngested: 0 },
        $inc: { logsIngested: incBy },
      },
      { upsert: true, new: true }
    ).lean();

  try {
    const doc = await run();
    return doc || null;
  } catch (e) {
    // carrera de upsert
    if (e?.code === 11000) {
      const doc = await run();
      return doc || null;
    }
    throw e;
  }
};

/**
 * ✅ Rollback seguro:
 * - decrementa incBy
 * - clamp: evita negativos
 */
UsageSchema.statics.rollbackMonthlyQuota = async function ({
  companyId,
  period,
  incBy = 1,
}) {
  if (!period) period = this.currentPeriodYYYYMM();

  try {
    await this.updateOne(
      { companyId, period },
      { $inc: { logsIngested: -incBy } }
    );

    await this.updateOne(
      { companyId, period, logsIngested: { $lt: 0 } },
      { $set: { logsIngested: 0 } }
    );
  } catch (_) {
    // no rompas la ingesta por rollback
  }
};

module.exports = mongoose.model('Usage', UsageSchema);