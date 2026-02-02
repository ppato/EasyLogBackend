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
    const finalTitle = (title && String(title).trim()) ? String(title).trim() : makeTitle({ pattern, service });
    const finalSummary = (summary && String(summary).trim())
      ? String(summary).trim()
      : makeSummary(content);

    // ✅ Idempotencia: si viene cacheKey, hacemos upsert por companyId+cacheKey
    if (cacheKey && typeof cacheKey === 'string' && cacheKey.trim()) {
      const doc = await Runbook.findOneAndUpdate(
        { companyId, cacheKey: cacheKey.trim() },
        {
          $setOnInsert: {
            companyId,
            userId,
            cacheKey: cacheKey.trim(),
            app,
            service,
            severity: safeSeverity,
            pattern,
            title: finalTitle,
            summary: finalSummary,
            content,
            source: {
              model: source?.model || null,
              cacheHit: !!source?.cacheHit,
              origin: source?.origin || 'unknown'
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
      app,
      service,
      severity: safeSeverity,
      pattern,
      title: finalTitle,
      summary: finalSummary,
      content,
      cacheKey: null,
      source: {
        model: source?.model || null,
        cacheHit: !!source?.cacheHit,
        origin: source?.origin || 'unknown'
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

    const limit = Math.min(parseInt(req.query.limit || '50', 10) || 50, 200);
    const severity = req.query.severity;
    const app = req.query.app;
    const service = req.query.service;
    const q = (req.query.q || '').toString().trim();

    const filter = { companyId };

    if (severity && ['critical', 'warning', 'info'].includes(severity)) filter.severity = severity;
    if (app) filter.app = app;
    if (service) filter.service = service;

    if (q) {
      filter.$or = [
        { title: { $regex: q, $options: 'i' } },
        { summary: { $regex: q, $options: 'i' } },
        { pattern: { $regex: q, $options: 'i' } },
        { app: { $regex: q, $options: 'i' } },
        { service: { $regex: q, $options: 'i' } }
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
