// controllers/log.controller.js
const Log     = require('../models/log.model');
const Usage   = require('../models/usage.model');
const Company = require('../models/company.model');
const Plan    = require('../models/plan.model');

// ✅ NUEVO: Incident model
const Incident = require('../models/incident.model');

const crypto = require('crypto');

function yyyymm(d = new Date()) {
  return d.toISOString().slice(0, 7).replace('-', ''); // "YYYYMM"
}

/**
 * Consume cupo mensual usando $inc atómico.
 * Maneja la carrera del primer upsert (E11000) con retry sin upsert.
 * @returns {Promise<object|null>} Documento de Usage actualizado, o null si no hay cupo.
 */
async function consumeMonthlyQuota({ companyId, limit, incBy }) {
  const period = yyyymm();

  // 1er intento: con upsert (crea doc si no existe)
  try {
    const doc = await Usage.findOneAndUpdate(
      { companyId, period, logsIngested: { $lte: limit - incBy } },
      {
        $setOnInsert: { companyId, period }, // <— SIN logsIngested aquí
        $inc: { logsIngested: incBy },       // <— $inc crea/incrementa
        $set: { updatedAt: new Date() }
      },
      { upsert: true, new: true }
    );
    return doc; // puede ser null si no matcheó condición
  } catch (e) {
    if (e?.code !== 11000) throw e; // otro request creó el doc primero
  }

  // 2do intento: sin upsert (el doc ya existe)
  const doc2 = await Usage.findOneAndUpdate(
    { companyId, period, logsIngested: { $lte: limit - incBy } },
    { $inc: { logsIngested: incBy }, $set: { updatedAt: new Date() } },
    { new: true }
  );
  return doc2; // null => sin cupo
}

// =====================
// ✅ Helpers Incidents
// =====================

// Normaliza mensajes para agrupar “mismo problema” aunque cambien detalles
function normalizeMessage(msg = '') {
  let s = String(msg || '').trim().toLowerCase();

  // eliminar ids/hex largos, uuids, números largos
  s = s.replace(/\b[0-9a-f]{16,}\b/gi, '<id>');
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>');
  s = s.replace(/\b\d{4,}\b/g, '<n>');

  // compacta whitespace
  s = s.replace(/\s+/g, ' ').trim();

  // limita largo para fingerprint estable
  if (s.length > 180) s = s.slice(0, 180);

  return s;
}

function buildFingerprint({ companyId, app, service, message, context }) {
  const errCode =
    (context && (context.errorCode ?? context.code ?? context.status)) ?? '';

  const base = [
    companyId || '',
    app || '',
    service || '',
    String(errCode || ''),
    normalizeMessage(message || '')
  ].join('|');

  return crypto.createHash('sha1').update(base).digest('hex');
}

function makeTitle({ app, service, level, message }) {
  const msg = String(message || '').trim();
  const short = msg.length > 80 ? msg.slice(0, 79) + '…' : msg;
  const sev = level === 'critical' ? 'CRÍTICO' : level === 'warning' ? 'WARNING' : 'INFO';
  return `${sev}: ${service || 'service'} · ${app || 'app'} · ${short || 'incidente'}`;
}

/**
 * ✅ Upsert de incidente desde un log ya guardado.
 * - Solo para critical|warning (por defecto)
 * - Si el incidente estaba resuelto y vuelve a ocurrir, lo re-activa.
 */
async function upsertIncidentFromLog(savedLog, { resolvedByUserId = null } = {}) {
  if (!savedLog) return;

  const level = String(savedLog.level || '').toLowerCase();
  if (level !== 'critical' && level !== 'warning') return; // MVP

  const companyId = savedLog.companyId;
  const app = savedLog.app || '';
  const service = savedLog.service || '';
  const message = savedLog.message || '';
  const context = savedLog.context || {};
  const ts = savedLog.timestamp instanceof Date ? savedLog.timestamp : new Date(savedLog.timestamp || Date.now());

  const fingerprint = buildFingerprint({ companyId, app, service, message, context });
  const pattern = normalizeMessage(message);
  const title = makeTitle({ app, service, level, message });

  // Upsert idempotente: companyId + fingerprint (unique index)
 // Upsert idempotente: companyId + fingerprint (unique index)
await Incident.findOneAndUpdate(
  { companyId, fingerprint },
  {
    $setOnInsert: {
      companyId,
      fingerprint,
      app,
      service,
      severity: level,
      pattern,
      title,
      sampleMessage: message,
      status: 'OPEN',
      firstSeenAt: ts,
      lastSeenAt: ts,
      occurrences: 0,          // ✅ clave
      lastLogId: savedLog._id,
      ackAt: null,
      ackBy: null,
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: null
    },
    $set: {
      app,
      service,
      severity: level,
      sampleMessage: message,
      lastSeenAt: ts,
      lastLogId: savedLog._id
      // no pisamos status acá
    },
    $inc: { occurrences: 1 }  // ✅ en el primer insert queda 1
  },
  { upsert: true, new: true }
);

}

// ===================== POST /api/logs =====================
// Guarda log aplicando hard-limit por plan.
// Soporta dos flujos de auth:
//  - Ingesta (middleware ingestAuth):   req.companyId  (preferido)
//  - App/usuario (middleware verifyToken): req.user?.companyId
// ===================== POST /api/logs =====================
// Guarda log aplicando hard-limit por plan.
// Soporta dos flujos de auth:
//  - Ingesta (middleware ingestAuth):      req.companyId  (preferido)
//  - App/usuario (middleware verifyToken): req.user?.companyId
exports.createLog = async (req, res) => {
  const companyKey = req.companyId || req.user?.companyId;

  if (!companyKey || typeof companyKey !== 'string') {
    return res.status(400).json({ message: 'Missing companyId in token' });
  }

  const userId = req.user?.id || req.body?.userId || null;

  try {
    // ✅ Periodo mensual (mes calendario) → resetea solo al cambiar YYYYMM
    const period = yyyymm();

    // 1) Límite mensual: override en Company > Plan.monthlyLogLimit (TODO dinámico)
    const company = await Company.findOne({ companyId: companyKey }).lean().catch(() => null);
    if (!company) {
      return res.status(404).json({
        code: 'COMPANY_NOT_FOUND',
        message: `Company not found: ${companyKey}`,
      });
    }

    const planCode = company.plan || 'free';

    const plan = await Plan.findOne({ code: planCode }).lean().catch(() => null);
    const limit = company.overrideMonthlyLogLimit ?? plan?.monthlyLogLimit;

    // ✅ Si falta config del plan, FALLA (no adivina con 1000)
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) {
      return res.status(500).json({
        code: 'PLAN_CONFIG_ERROR',
        message: `Plan configuration error: monthlyLogLimit not defined for plan "${planCode}".`,
        details: {
          planCode,
          companyId: companyKey,
          overrideMonthlyLogLimit: company.overrideMonthlyLogLimit ?? null,
          planMonthlyLogLimit: plan?.monthlyLogLimit ?? null,
        },
      });
    }

    // 2) Consumir cupo ATÓMICO (blindado con retry E11000)
    const incBy = 1; // este endpoint inserta 1 log por request
    const usageDoc = await consumeMonthlyQuota({
      companyId: companyKey,
      period,
      limit,
      incBy,
    });

    if (!usageDoc) {
      const cur = await Usage.findOne({ companyId: companyKey, period }).lean().catch(() => null);
      const used = cur?.logsIngested ?? 0;

      return res.status(429).json({
        code: 'QUOTA_EXCEEDED',
        message: `Cupo mensual (${limit.toLocaleString()}) alcanzado para ${period}.`,
        period,
        used,
        limit,
        remaining: Math.max(limit - used, 0),
      });
    }

    // 3) Construir el log
    const { level, service, app, message, url, context, timestamp } = req.body;

    // Validaciones mínimas
    if (!level || !message) {
      await rollbackMonthlyQuota({ companyId: companyKey, period, incBy });
      return res.status(400).json({ message: 'level y message son requeridos' });
    }

    let ts = timestamp ? new Date(timestamp) : new Date();
    if (isNaN(ts.getTime())) ts = new Date();

    const log = new Log({
      level,
      service,
      app,
      message,
      url,
      context,
      timestamp: ts,
      userId,
      // ⚠️ Ignora cualquier companyId del body y fuerza el del token
      companyId: companyKey,
    });

    try {
      await log.save();

      // Upsert incidente (no rompas la ingesta si falla)
      try {
        await upsertIncidentFromLog(log, { resolvedByUserId: req.user?.id || null });
      } catch (e) {
        console.warn('[incidents] upsert failed:', e?.message || e);
      }

      return res.status(201).json({
        message: 'Log saved',
        log,
        quota: {
          period,
          used: usageDoc?.logsIngested ?? null,
          limit,
          remaining: usageDoc?.logsIngested != null ? Math.max(limit - usageDoc.logsIngested, 0) : null,
        },
      });
    } catch (saveErr) {
      // 4) Rollback del cupo si falló el insert del log
      await rollbackMonthlyQuota({ companyId: companyKey, period, incBy });
      throw saveErr;
    }
  } catch (err) {
    console.error('Error al guardar log:', err);
    return res.status(500).json({ message: 'Error saving log' });
  }
};

/**
 * Consume cuota mensual de forma ATÓMICA.
 * - Si no hay doc para (companyId, period) lo crea
 * - Si existe y hay cupo, incrementa
 * - Si NO hay cupo, devuelve null
 *
 * IMPORTANTE: requiere índice único:
 *   UsageSchema.index({ companyId: 1, period: 1 }, { unique: true })
 */
async function consumeMonthlyQuota({ companyId, period, limit, incBy }) {
  // retry 1 vez por carrera de upsert (E11000)
  try {
    return await _consumeMonthlyQuota({ companyId, period, limit, incBy });
  } catch (e) {
    if (e?.code === 11000) {
      return await _consumeMonthlyQuota({ companyId, period, limit, incBy });
    }
    throw e;
  }
}

async function _consumeMonthlyQuota({ companyId, period, limit, incBy }) {
  const maxBefore = limit - incBy;

  const doc = await Usage.findOneAndUpdate(
    {
      companyId,
      period,
      $or: [
        { logsIngested: { $exists: false } },
        { logsIngested: { $lte: maxBefore } },
      ],
    },
    {
      $setOnInsert: { companyId, period, createdAt: new Date() },
      $inc: { logsIngested: incBy },
      $set: { updatedAt: new Date() },
    },
    { new: true, upsert: true }
  ).lean();

  // Si no calzó el filtro (no hay cupo), devuelve null
  return doc || null;
}

/**
 * Rollback seguro del cupo:
 * - decrementa incBy
 * - clamp: evita que logsIngested quede negativo
 */
async function rollbackMonthlyQuota({ companyId, period, incBy }) {
  try {
    // decrementa
    await Usage.updateOne(
      { companyId, period },
      { $inc: { logsIngested: -incBy }, $set: { updatedAt: new Date() } }
    );

    // clamp a 0 por seguridad (evita negativos por dobles rollbacks)
    await Usage.updateOne(
      { companyId, period, logsIngested: { $lt: 0 } },
      { $set: { logsIngested: 0, updatedAt: new Date() } }
    );
  } catch (_) {
    // no rompas la ingesta por rollback
  }
}

// ===================== GET /api/logs =====================
exports.getLogs = async (req, res) => {
  try {
    const companyKey = req.user?.companyId;
    if (!companyKey) return res.status(401).json({ message: 'Unauthorized' });

    const logs = await Log.find({ companyId: companyKey })
      .sort({ timestamp: -1 })
      .limit(1000);
    return res.json(logs);
  } catch (err) {
    console.error('Error al obtener logs:', err);
    return res.status(500).json({ message: 'Error retrieving logs' });
  }
};

// ===================== GET /api/logs/levels =====================
exports.getLogLevels = async (req, res) => {
  try {
    const companyKey = req.user?.companyId;
    if (!companyKey) return res.status(401).json({ message: 'Unauthorized' });

    const levels = await Log.distinct('level', { companyId: companyKey });
    return res.json(levels);
  } catch (err) {
    console.error('Error al obtener niveles:', err);
    return res.status(500).json({ message: 'Error al obtener niveles de criticidad' });
  }
};

// ===================== GET /api/service-status =====================
exports.getServiceStatus = async (req, res) => {
  try {
    const companyKey = req.user?.companyId;
    if (!companyKey) return res.status(401).json({ message: 'Unauthorized' });

   // const logs = await Log.find({ companyId: companyKey }).sort({ timestamp: -1 });
   const logs = await Log.find({ companyId: companyKey })
  .sort({ timestamp: -1 })  // más recientes primero
  .limit(5000);             // solo los últimos 5000

    const servicioMap = new Map();
    for (const log of logs) {
      const key = `${log.app}|${log.service}`;
      if (!servicioMap.has(key)) {
        servicioMap.set(key, {
          app: log.app,
          service: log.service,
          url: log.url,
          message: log.message,
          level: log.level,
          timestamp: log.timestamp
        });
      }
    }

    const estados = Array.from(servicioMap.values());
    const summary = {
      total: estados.length,
      critical: estados.filter(s => s.level === 'critical').length,
      warning: estados.filter(s => s.level === 'warning').length,
      info: estados.filter(s => s.level === 'info').length
    };

    return res.json({ summary, alerts: estados });
  } catch (err) {
    console.error('Error en /api/service-status:', err);
    return res.status(500).json({ message: 'Error obteniendo estado de servicios' });
  }
};
