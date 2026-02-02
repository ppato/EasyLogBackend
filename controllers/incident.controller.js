// controllers/incident.controller.js
const Incident = require('../models/incident.model');

// =====================
// Helpers
// =====================
function parseWindowToMs(windowStr = '60m') {
  const m = /^(\d+)(m|h|d)$/.exec(String(windowStr || '').trim());
  if (!m) return 60 * 60 * 1000; // default 60m

  const value = parseInt(m[1], 10);
  const unit = m[2];

  if (unit === 'm') return value * 60 * 1000;
  if (unit === 'h') return value * 60 * 60 * 1000;
  if (unit === 'd') return value * 24 * 60 * 60 * 1000;

  return 60 * 60 * 1000;
}

function getCompanyKey(req) {
  // Consistente con tu log.controller:
  // - ingestAuth => req.companyId
  // - verifyToken => req.user?.companyId
  return req.companyId || req.user?.companyId;
}

function getUserId(req) {
  // Consistente con tu log.controller: req.user?.id
  return req.user?.id || null;
}

// Orden tipo “Sentry style”: critical primero
const severityPriority = { critical: 0, warning: 1, info: 2 };

// ===================== GET /api/incidents/active =====================
// Devuelve incidentes activos dentro de una ventana por lastSeenAt
exports.getActiveIncidents = async (req, res) => {
  try {
    const companyKey = getCompanyKey(req);
    if (!companyKey || typeof companyKey !== 'string') {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const windowStr = req.query.window || '60m';
    const windowMs = parseWindowToMs(windowStr);
    const since = new Date(Date.now() - windowMs);

    const limitRaw = parseInt(req.query.limit || '20', 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 20;

    const incidents = await Incident.find({
      companyId: companyKey,
      status: 'active',
      lastSeenAt: { $gte: since }
    })
      .sort({ lastSeenAt: -1 }) // luego reordenamos por severidad
      .limit(limit)
      .lean();

    // Orden final: critical primero, luego lastSeenAt desc
    incidents.sort((a, b) => {
      const pa = severityPriority[a.severity] ?? 99;
      const pb = severityPriority[b.severity] ?? 99;
      if (pa !== pb) return pa - pb;
      return new Date(b.lastSeenAt) - new Date(a.lastSeenAt);
    });

    return res.json({
      window: windowStr,
      count: incidents.length,
      incidents
    });
  } catch (err) {
    console.error('Error en getActiveIncidents:', err);
    return res.status(500).json({ message: 'Error retrieving incidents' });
  }
};

// ===================== POST /api/incidents =====================
// Crear incidente manual (demo / QA / soporte)
// OJO: requiere fingerprint
exports.createIncident = async (req, res) => {
  try {
    const companyKey = getCompanyKey(req);
    if (!companyKey || typeof companyKey !== 'string') {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const {
      fingerprint,
      app = '',
      service = '',
      severity = 'warning',
      pattern = '',
      title = '',
      sampleMessage = '',
      status = 'active',
      firstSeenAt,
      lastSeenAt,
      occurrences = 1
    } = req.body || {};

    if (!fingerprint || typeof fingerprint !== 'string') {
      return res.status(400).json({ message: 'fingerprint es requerido' });
    }

    const now = new Date();
    let fs = firstSeenAt ? new Date(firstSeenAt) : now;
    let ls = lastSeenAt ? new Date(lastSeenAt) : now;
    if (isNaN(fs.getTime())) fs = now;
    if (isNaN(ls.getTime())) ls = now;

    const doc = await Incident.create({
      companyId: companyKey,
      fingerprint,
      app,
      service,
      severity,
      pattern,
      title,
      sampleMessage,
      status,
      firstSeenAt: fs,
      lastSeenAt: ls,
      occurrences: Number.isFinite(+occurrences) ? +occurrences : 1
    });

    return res.status(201).json({ message: 'Incident created', incident: doc });
  } catch (err) {
    // Unique index: { companyId, fingerprint }
    if (err?.code === 11000) {
      return res.status(409).json({
        error: 'duplicate_incident',
        message: 'Ya existe un incidente con ese fingerprint para esta empresa'
      });
    }
    console.error('Error en createIncident:', err);
    return res.status(500).json({ message: 'Error creating incident' });
  }
};

// ===================== PATCH /api/incidents/:id/resolve =====================
// Resolver manualmente (sale del listado active)
exports.resolveIncident = async (req, res) => {
  try {
    const companyKey = getCompanyKey(req);
    if (!companyKey || typeof companyKey !== 'string') {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const userId = getUserId(req);
    const { id } = req.params;
    const { resolutionNote = '' } = req.body || {};

    const updated = await Incident.findOneAndUpdate(
      { _id: id, companyId: companyKey },
      {
        $set: {
          status: 'resolved',
          resolvedAt: new Date(),
          resolvedBy: userId,
          resolutionNote: String(resolutionNote || '')
        }
      },
      { new: true }
    ).lean();

    if (!updated) {
      return res.status(404).json({ message: 'Incident not found' });
    }

    return res.json({ message: 'Incident resolved', incident: updated });
  } catch (err) {
    console.error('Error en resolveIncident:', err);
    return res.status(500).json({ message: 'Error resolving incident' });
  }
};

// ===================== PATCH /api/incidents/:id/reactivate =====================
// (opcional) reactivar manualmente un incidente resuelto
exports.reactivateIncident = async (req, res) => {
  try {
    const companyKey = getCompanyKey(req);
    if (!companyKey || typeof companyKey !== 'string') {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const { id } = req.params;

    const updated = await Incident.findOneAndUpdate(
      { _id: id, companyId: companyKey },
      {
        $set: {
          status: 'active',
          resolvedAt: null,
          resolvedBy: null
        }
      },
      { new: true }
    ).lean();

    if (!updated) {
      return res.status(404).json({ message: 'Incident not found' });
    }

    return res.json({ message: 'Incident reactivated', incident: updated });
  } catch (err) {
    console.error('Error en reactivateIncident:', err);
    return res.status(500).json({ message: 'Error reactivating incident' });
  }
};
