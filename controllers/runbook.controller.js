// controllers/runbook.controller.js
const mongoose = require('mongoose');
const Runbook = require('../models/runbook.model');

function makeSummary(text = '', max = 180) {
  const t = String(text).replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return t.length <= max ? t : t.slice(0, max - 1) + '…';
}

function makeTitle({ pattern, service } = {}) {
  if (pattern && String(pattern).trim()) return `Runbook: ${String(pattern).trim()}`;
  if (service && String(service).trim()) return `Runbook: ${String(service).trim()}`;
  return 'Runbook: incidente';
}

function cleanString(value, max = 500) {
  if (value == null) return '';
  return String(value).trim().slice(0, max);
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * POST /api/runbooks
 * Guarda runbook (idempotente por companyId+cacheKey).
 */
exports.createRunbook = async (req, res) => {
  try {
    const companyId = req.user?.companyId;
    if (!companyId) return res.status(401).json({ message: 'Unauthorized' });

    const userId = req.user?.id || req.user?._id || req.user?.userId || null;

    const {
      app = '',
      service = '',
      severity = 'critical',
      pattern = '',
      title,
      summary,
      content,
      cacheKey = null,
      source
    } = req.body || {};

    if (!content || typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ message: 'content es requerido' });
    }

    const safeSeverity = ['critical', 'warning', 'info'].includes(severity) ? severity : 'critical';
    const safeApp = cleanString(app, 120);
    const safeService = cleanString(service, 120);
    const safePattern = cleanString(pattern, 300);
    const safeContent = cleanString(content, 20000);
    const safeCacheKey = cacheKey && typeof cacheKey === 'string' ? cleanString(cacheKey, 256) : null;
    const finalTitle = (title && String(title).trim())
      ? cleanString(title, 200)
      : makeTitle({ pattern: safePattern, service: safeService });
    const finalSummary = (summary && String(summary).trim())
      ? cleanString(summary, 500)
      : makeSummary(safeContent);

    // ✅ Idempotencia: si viene cacheKey, hacemos upsert por companyId+cacheKey
    if (safeCacheKey) {
      const doc = await Runbook.findOneAndUpdate(
        { companyId, cacheKey: safeCacheKey },
        {
          $setOnInsert: {
            companyId,
            userId,
            cacheKey: safeCacheKey,
            app: safeApp,
            service: safeService,
            severity: safeSeverity,
            pattern: safePattern,
            title: finalTitle,
            summary: finalSummary,
            content: safeContent,
            source: {
              model: cleanString(source?.model, 120) || null,
              cacheHit: !!source?.cacheHit,
              origin: ['mongo', 'openai', 'unknown'].includes(source?.origin) ? source.origin : 'unknown'
            }
          },
          // si el usuario vuelve a “guardar”, no lo duplicamos; solo refrescamos updatedAt
          $set: { updatedAt: new Date() }
        },
        { upsert: true, new: true }
      );

      return res.status(201).json({ runbook: doc, created: doc.createdAt?.getTime?.() === doc.updatedAt?.getTime?.() });
    }

    // Si NO hay cacheKey, guardamos normal (puede duplicar; es esperado)
    const rb = new Runbook({
      companyId,
      userId,
      app: safeApp,
      service: safeService,
      severity: safeSeverity,
      pattern: safePattern,
      title: finalTitle,
      summary: finalSummary,
      content: safeContent,
      cacheKey: null,
      source: {
        model: cleanString(source?.model, 120) || null,
        cacheHit: !!source?.cacheHit,
        origin: ['mongo', 'openai', 'unknown'].includes(source?.origin) ? source.origin : 'unknown'
      }
    });

    await rb.save();
    return res.status(201).json({ runbook: rb, created: true });
  } catch (err) {
    // Duplicado por índice (companyId+cacheKey)
    if (err?.code === 11000) {
      const companyId = req.user?.companyId;
      const cacheKey = req.body?.cacheKey;
      const existing = await Runbook.findOne({ companyId, cacheKey }).lean().catch(() => null);
      return res.status(200).json({ runbook: existing, created: false });
    }
    console.error('Error en createRunbook:', err);
    return res.status(500).json({ message: 'Error saving runbook' });
  }
};

/**
 * GET /api/runbooks
 * Lista runbooks (para tabla).
 * query params: limit, severity, app, service, q
 */
exports.listRunbooks = async (req, res) => {
  try {
    const companyId = req.user?.companyId;
    if (!companyId) return res.status(401).json({ message: 'Unauthorized' });

    const limit = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200);
    const severity = cleanString(req.query.severity, 40);
    const app = cleanString(req.query.app, 120);
    const service = cleanString(req.query.service, 120);
    const q = cleanString(req.query.q, 120);

    const filter = { companyId };

    if (severity && ['critical', 'warning', 'info'].includes(severity)) filter.severity = severity;
    if (app) filter.app = app;
    if (service) filter.service = service;

    if (q) {
      const safeQ = escapeRegex(q);
      filter.$or = [
        { title: { $regex: safeQ, $options: 'i' } },
        { summary: { $regex: safeQ, $options: 'i' } },
        { pattern: { $regex: safeQ, $options: 'i' } },
        { app: { $regex: safeQ, $options: 'i' } },
        { service: { $regex: safeQ, $options: 'i' } }
      ];
    }

    const rows = await Runbook.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .select('_id createdAt app service title summary severity pattern')
      .lean();

    // devolvemos id “amigable” para front
    const mapped = rows.map(r => ({
      id: String(r._id),
      createdAt: r.createdAt,
      app: r.app,
      service: r.service,
      title: r.title,
      summary: r.summary,
      severity: r.severity,
      pattern: r.pattern
    }));

    return res.json(mapped);
  } catch (err) {
    console.error('Error en listRunbooks:', err);
    return res.status(500).json({ message: 'Error retrieving runbooks' });
  }
};

/**
 * GET /api/runbooks/:id
 * Obtiene runbook completo (para Abrir).
 */
exports.getRunbookById = async (req, res) => {
  try {
    const companyId = req.user?.companyId;
    if (!companyId) return res.status(401).json({ message: 'Unauthorized' });

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid id' });
    }

    const doc = await Runbook.findOne({ _id: id, companyId }).lean();
    if (!doc) return res.status(404).json({ message: 'Runbook not found' });

    return res.json({
      id: String(doc._id),
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      app: doc.app,
      service: doc.service,
      severity: doc.severity,
      pattern: doc.pattern,
      title: doc.title,
      summary: doc.summary,
      content: doc.content,
      cacheKey: doc.cacheKey,
      source: doc.source
    });
  } catch (err) {
    console.error('Error en getRunbookById:', err);
    return res.status(500).json({ message: 'Error retrieving runbook' });
  }
};
