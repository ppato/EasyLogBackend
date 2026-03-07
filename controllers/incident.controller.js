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

    // Traemos más y luego reordenamos para no perder criticals
    const preLimit = Math.min(limit * 5, 100);

    const incidents = await Incident.find({
      companyId: companyKey,
      status: { $in: ['OPEN', 'ACK'] },
      lastSeenAt: { $gte: since }
    })
      .sort({ lastSeenAt: -1 })
      .limit(preLimit)
      .lean();

    // Orden final: critical primero, luego lastSeenAt desc
    incidents.sort((a, b) => {
      const pa = severityPriority[a.severity] ?? 99;
      const pb = severityPriority[b.severity] ?? 99;
      if (pa !== pb) return pa - pb;
      return new Date(b.lastSeenAt) - new Date(a.lastSeenAt);
    });

    const finalIncidents = incidents.slice(0, limit);

    return res.json({
      window: windowStr,
      count: finalIncidents.length,
      incidents: finalIncidents
    });
  } catch (err) {
    console.error('Error en getActiveIncidents:', err);
    return res.status(500).json({ message: 'Error retrieving incidents' });
  }
};

// ===================== POST /api/incidents =====================
// Crear incidente manual (demo / QA / soporte)
// Recomendación: usar verifyToken (JWT), no ingestAuth.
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
      status = 'OPEN',
      firstSeenAt,
      lastSeenAt,
      occurrences = 1
    } = req.body || {};

    const fp = String(fingerprint || '').trim();
    if (!fp) {
      return res.status(400).json({ message: 'fingerprint es requerido' });
    }

    const sevRaw = String(severity || '').toLowerCase().trim();
    const allowedSev = new Set(['critical', 'warning', 'info']);
    const sev = allowedSev.has(sevRaw) ? sevRaw : 'warning';

    const statusRaw = String(status || '').toUpperCase().trim();
    const allowedStatus = new Set(['OPEN', 'ACK', 'RESOLVED']);
    const st = allowedStatus.has(statusRaw) ? statusRaw : 'OPEN';

    const now = new Date();
    let fs = firstSeenAt ? new Date(firstSeenAt) : now;
    let ls = lastSeenAt ? new Date(lastSeenAt) : now;
    if (isNaN(fs.getTime())) fs = now;
    if (isNaN(ls.getTime())) ls = now;

    let occ = parseInt(occurrences, 10);
    if (!Number.isFinite(occ) || occ < 1) occ = 1;

    const doc = await Incident.create({
      companyId: companyKey,
      fingerprint: fp,
      app: String(app || '').trim(),
      service: String(service || '').trim(),
      severity: sev,
      pattern: String(pattern || '').trim(),
      title: String(title || '').trim(),
      sampleMessage: String(sampleMessage || '').trim(),
      status: st,
      firstSeenAt: fs,
      lastSeenAt: ls,
      occurrences: occ,

      ackAt: null,
      ackBy: null,
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: null
    });

    return res.status(201).json({ message: 'Incident created', incident: doc });
  } catch (err) {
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
          status: 'RESOLVED',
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
// Reabrir manualmente un incidente resuelto
// OJO: esto NO es upsert. Solo cambia estado del incidente existente.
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
          status: 'OPEN',
          lastSeenAt: new Date(), // opcional: lo hace "aparecer" como activo
          ackAt: null,
          ackBy: null,
          resolvedAt: null,
          resolvedBy: null,
          resolutionNote: null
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