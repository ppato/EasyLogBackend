// controllers/query.controller.js
const Log = require('../models/log.model');
const { parseSqlQuery, ALLOWED_FIELDS } = require('../utils/sql-to-mongo');

const TENANT_FIELDS = ['companyId'];
const MAX_LIMIT = 1000;
const DEFAULT_LIMIT = 500;
const MAX_OFFSET = 5000;

// Campos permitidos para ordenar
const ALLOWED_SORT_FIELDS = ['timestamp', 'level', 'service', 'app', 'message'];

// Campos permitidos para proyectar
const ALLOWED_SELECT_FIELDS = ['timestamp', 'level', 'service', 'app', 'message'];

function stripTenantFields(obj) {
  if (!obj || typeof obj !== 'object') return obj;

  if (Array.isArray(obj)) return obj.map(stripTenantFields);

  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (TENANT_FIELDS.includes(k)) continue;
    clean[k] = (typeof v === 'object' && v !== null) ? stripTenantFields(v) : v;
  }
  return clean;
}

function sanitizeProjection(projection) {
  if (!projection || typeof projection !== 'object') return null;

  const clean = {};
  for (const key of Object.keys(projection)) {
    if (ALLOWED_SELECT_FIELDS.includes(key)) {
      clean[key] = projection[key];
    }
  }

  // si no quedó nada válido, usa null para traer campos por defecto del modelo
  return Object.keys(clean).length ? clean : null;
}

function sanitizeSort(sort) {
  if (!sort || typeof sort !== 'object') return { timestamp: -1 };

  const clean = {};
  for (const [key, value] of Object.entries(sort)) {
    if (ALLOWED_SORT_FIELDS.includes(key) && (value === 1 || value === -1)) {
      clean[key] = value;
    }
  }

  return Object.keys(clean).length ? clean : { timestamp: -1 };
}

exports.queryLogs = async (req, res) => {
  try {
    const { query } = req.body;

    if (!query || typeof query !== 'string') {
      return res.status(400).json({ ok: false, message: 'Falta "query"' });
    }

    const normalizedQuery = query.trim();
    if (!normalizedQuery.toUpperCase().startsWith('SELECT')) {
      return res.status(400).json({
        ok: false,
        message: 'Solo se permiten consultas SELECT'
      });
    }

    const tenantCompanyId = req.user?.companyId;
    if (!tenantCompanyId) {
      return res.status(401).json({
        ok: false,
        message: 'Token sin companyId'
      });
    }

    const parsed = parseSqlQuery(normalizedQuery);
    const {
      projection,
      filter,
      sort,
      limit,
      offset
    } = parsed;

    const userFilter = stripTenantFields(filter || {});
    const finalFilter = {
      $and: [
        { companyId: tenantCompanyId },
        userFilter
      ]
    };

    const safeProjection = sanitizeProjection(projection);
    const safeSort = sanitizeSort(sort);
    const safeLimit = Math.min(
      Math.max(Number(limit) || DEFAULT_LIMIT, 1),
      MAX_LIMIT
    );
    const safeOffset = Math.min(
      Math.max(Number(offset) || 0, 0),
      MAX_OFFSET
    );

    const cursor = Log.find(finalFilter, safeProjection || undefined)
      .sort(safeSort)
      .skip(safeOffset)
      .limit(safeLimit);

    const [rows, total] = await Promise.all([
      cursor.lean(),
      Log.countDocuments(finalFilter)
    ]);

    return res.json({
      ok: true,
      total,
      count: rows.length,
      limit: safeLimit,
      offset: safeOffset,
      sort: safeSort,
      filter: finalFilter,
      columns: safeProjection ? Object.keys(safeProjection) : ALLOWED_SELECT_FIELDS,
      rows
    });
  } catch (err) {
    console.error('❌ queryLogs error:', err.message);
    return res.status(400).json({
      ok: false,
      message: err.message || 'Consulta inválida'
    });
  }
};