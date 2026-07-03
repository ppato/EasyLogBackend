// controllers/log.controller.js
const Log     = require('../models/log.model');
const Usage   = require('../models/usage.model');
const Company = require('../models/company.model');
const Plan    = require('../models/plan.model');
const Incident = require('../models/incident.model');

const crypto = require('crypto');
const MAX_CONTEXT_BYTES = 32 * 1024;
const MAX_MESSAGE_LENGTH = 5000;
const MAX_FIELD_LENGTH = 300;
const ALLOWED_LEVELS = new Set(['info', 'warning', 'critical']);

function yyyymm(d = new Date()) {
  return d.toISOString().slice(0, 7).replace('-', '');
}

// =====================
// Helpers INCIDENTS
// =====================

function normalizeMessage(msg = '') {
  let s = String(msg || '').trim().toLowerCase();

  s = s.replace(/\b[0-9a-f]{16,}\b/gi, '<id>');
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>');
  s = s.replace(/\b\d{4,}\b/g, '<n>');
  s = s.replace(/\s+/g, ' ').trim();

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

function toSafeString(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();

  if (typeof v === 'object') {
    if (v.name) return String(v.name).trim();
    if (v.id) return String(v.id).trim();
    try {
      const s = JSON.stringify(v);
      return s.slice(0, 120);
    } catch {
      return '';
    }
  }

  return String(v).trim();
}

function cleanString(value, max = MAX_FIELD_LENGTH) {
  if (value == null) return '';
  return String(value).trim().slice(0, max);
}

function safeContext(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > MAX_CONTEXT_BYTES) {
    const err = new Error('context too large');
    err.status = 400;
    throw err;
  }
  return value;
}

/**
 * Upsert incidente desde log
 */
async function upsertIncidentFromLog(savedLog) {

  const level = String(savedLog.level || '').toLowerCase();

  if (level !== 'critical' && level !== 'warning') return;

  const companyId = savedLog.companyId;

  const app = toSafeString(savedLog.app);
  const service = toSafeString(savedLog.service);
  const message = String(savedLog.message || '');

  const context = savedLog.context || {};

  const ts = savedLog.timestamp instanceof Date
    ? savedLog.timestamp
    : new Date(savedLog.timestamp || Date.now());

  const fingerprint = buildFingerprint({ companyId, app, service, message, context });

  const pattern = normalizeMessage(message);

  const title = makeTitle({ app, service, level, message });

const updateDoc = {
  $setOnInsert: {
    companyId,
    fingerprint,
    firstSeenAt: ts
  },
  $set: {
    app,
    service,
    severity: level,
    pattern,
    title,
    sampleMessage: message,
    lastSeenAt: ts,
    lastLogId: savedLog._id,

    // ✅ cada nuevo log lo deja activo (reabre)
    status: 'OPEN',
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: ''
  },
  $inc: { occurrences: 1 }
};

await Incident.findOneAndUpdate(
  { companyId, fingerprint },
  updateDoc,
  { upsert: true, new: true, runValidators: true }
).lean();
}

// =====================
// QUOTA HELPERS
// =====================

async function consumeMonthlyQuota({ companyId, period, limit, incBy }) {

  const maxBefore = limit - incBy;

  const doc = await Usage.findOneAndUpdate(
    {
      companyId,
      period,
      $or: [
        { logsIngested: { $exists: false } },
        { logsIngested: { $lte: maxBefore } }
      ]
    },
    {
      $setOnInsert: { companyId, period, createdAt: new Date() },
      $inc: { logsIngested: incBy },
      $set: { updatedAt: new Date() }
    },
    { new: true, upsert: true }
  ).lean();

  return doc || null;
}

async function rollbackMonthlyQuota({ companyId, period, incBy }) {
  try {

    await Usage.updateOne(
      { companyId, period },
      { $inc: { logsIngested: -incBy }, $set: { updatedAt: new Date() } }
    );

    await Usage.updateOne(
      { companyId, period, logsIngested: { $lt: 0 } },
      { $set: { logsIngested: 0 } }
    );

  } catch (_) {}
}

// =====================
// POST /api/logs
// =====================

exports.createLog = async (req, res) => {

  const companyKey = req.companyId || req.user?.companyId;

  if (!companyKey) {
    return res.status(400).json({ message: 'Missing companyId in token' });
  }

  const userId = req.user?.id || null;

  try {

    const period = yyyymm();

    const company = await Company.findOne({ companyId: companyKey }).lean();

    if (!company) {
      return res.status(404).json({
        code: 'COMPANY_NOT_FOUND',
        message: `Company not found: ${companyKey}`
      });
    }

    const planCode = company.plan || 'free';

    const plan = await Plan.findOne({ code: planCode }).lean();

    const limit = company.overrideMonthlyLogLimit ?? plan?.monthlyLogLimit;

    if (typeof limit !== 'number') {
      return res.status(500).json({
        code: 'PLAN_CONFIG_ERROR',
        message: `monthlyLogLimit not defined`
      });
    }

    const incBy = 1;

    const usageDoc = await consumeMonthlyQuota({
      companyId: companyKey,
      period,
      limit,
      incBy
    });

    if (!usageDoc) {

      const cur = await Usage.findOne({ companyId: companyKey, period }).lean();

      const used = cur?.logsIngested ?? 0;

      return res.status(429).json({
        code: 'QUOTA_EXCEEDED',
        period,
        used,
        limit
      });
    }

    const { level, service, app, message, url, context, timestamp } = req.body;

    if (!level || !message) {

      await rollbackMonthlyQuota({ companyId: companyKey, period, incBy });

      return res.status(400).json({
        message: 'level y message son requeridos'
      });
    }

    const normalizedLevel = cleanString(level, 20).toLowerCase();
    const safeMessage = cleanString(message, MAX_MESSAGE_LENGTH);

    if (!ALLOWED_LEVELS.has(normalizedLevel) || !safeMessage) {
      await rollbackMonthlyQuota({ companyId: companyKey, period, incBy });
      return res.status(400).json({ message: 'level o message inválidos' });
    }

    let safeLogContext;
    try {
      safeLogContext = safeContext(context);
    } catch (e) {
      await rollbackMonthlyQuota({ companyId: companyKey, period, incBy });
      return res.status(e.status || 400).json({ message: e.message });
    }

    let ts = timestamp ? new Date(timestamp) : new Date();

    if (isNaN(ts.getTime())) ts = new Date();

    const log = new Log({
      level: normalizedLevel,
      service: cleanString(service, 120),
      app: cleanString(app, 120),
      message: safeMessage,
      url: cleanString(url, 1000),
      context: safeLogContext,
      timestamp: ts,
      userId,
      companyId: companyKey
    });

    try {

      await log.save();

      try {
        await upsertIncidentFromLog(log);
      } catch (e) {
        console.warn('[incidents] upsert failed:', e.message);
      }

      return res.status(201).json({
        message: 'Log saved',
        log,
        quota: {
          period,
          used: usageDoc.logsIngested,
          limit,
          remaining: Math.max(limit - usageDoc.logsIngested, 0)
        }
      });

    } catch (saveErr) {

      await rollbackMonthlyQuota({ companyId: companyKey, period, incBy });

      throw saveErr;
    }

  } catch (err) {

    console.error('Error al guardar log:', err);

    return res.status(500).json({
      message: 'Error saving log'
    });
  }
};

// =====================
// GET /api/logs
// =====================

exports.getLogs = async (req, res) => {

  try {

    const companyKey = req.user?.companyId;

    if (!companyKey) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const logs = await Log.find({ companyId: companyKey })
      .sort({ timestamp: -1 })
      .limit(5000)
      .lean();

    return res.json(logs);

  } catch (err) {

    console.error('Error al obtener logs:', err);

    return res.status(500).json({
      message: 'Error retrieving logs'
    });
  }
};

// =====================
// GET /api/logs/levels
// =====================

exports.getLogLevels = async (req, res) => {

  try {

    const companyKey = req.user?.companyId;

    if (!companyKey) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const levels = await Log.distinct('level', { companyId: companyKey });

    return res.json(levels);

  } catch (err) {

    console.error('Error al obtener niveles:', err);

    return res.status(500).json({
      message: 'Error al obtener niveles'
    });
  }
};

// =====================
// GET /api/service-status
// =====================

exports.getServiceStatus = async (req, res) => {

  try {

    const companyKey = req.user?.companyId;

    if (!companyKey) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const logs = await Log.find({ companyId: companyKey })
      .sort({ timestamp: -1 })
      .limit(5000)
      .lean();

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

    return res.status(500).json({
      message: 'Error obteniendo estado de servicios'
    });
  }
};
