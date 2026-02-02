// controllers/copilot.controller.js
const crypto = require('crypto');

const CopilotCache = require('../models/copilotCache.model');
const CopilotDailyUsage = require('../models/copilotDailyUsage.model');

// (opcional) si quieres meter evidencia real desde logs:
// const Log = require('../models/log.model');

function yyyymmdd(d = new Date()) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

function stableStringify(obj) {
  // stringify consistente (para hash)
  const allKeys = [];
  JSON.stringify(obj, (k, v) => (allKeys.push(k), v));
  allKeys.sort();
  return JSON.stringify(obj, allKeys);
}

function buildCacheKey({ companyId, app, service, pattern, severity, window }) {
  const base = { companyId, app, service, pattern, severity, window };
  const str = stableStringify(base);
  return crypto.createHash('sha256').update(str).digest('hex');
}

/**
 * Consume 1 llamada diaria si hay cupo.
 * Devuelve { ok: true, remaining } o { ok:false, remaining }
 */
async function consumeDailyQuota({ companyId, userId, limit = 5 }) {
  const day = yyyymmdd();

  // 1) Asegurar que exista el doc del día (SIN condición de count)
  //    Importante: upsert aquí, pero sin count en el filtro.
  try {
    await CopilotDailyUsage.updateOne(
      { companyId, userId, day },
      {
        $setOnInsert: {
          companyId,
          userId,
          day,
          limit,
          count: 0,
          createdAt: new Date(),
        },
        $set: { updatedAt: new Date() },
      },
      { upsert: true }
    );
  } catch (e) {
    // Race condition: dos requests crean al mismo tiempo -> uno choca E11000.
    // No es problema: el doc ya existe.
    if (e?.code !== 11000) throw e;
  }

  // 2) Consumir 1 si hay cupo (SIN upsert, para evitar duplicados)
  const doc = await CopilotDailyUsage.findOneAndUpdate(
    { companyId, userId, day, count: { $lte: limit - 1 } },
    { $inc: { count: 1 }, $set: { updatedAt: new Date() } },
    { new: true } // en Mongoose v6: devuelve el doc actualizado
  ).lean();

  if (!doc) {
    // Sin cupo: lee el doc existente y calcula remaining
    const cur = await CopilotDailyUsage.findOne({ companyId, userId, day }).lean().catch(() => null);
    const used = cur?.count ?? limit;
    const lim = cur?.limit ?? limit;
    return { ok: false, remaining: Math.max(lim - used, 0), used, day };
  }

  const remaining = Math.max(doc.limit - doc.count, 0);
  return { ok: true, remaining, used: doc.count, day };
}


/**
 * Llamada OpenAI (simple con fetch).
 * Puedes cambiarlo por el SDK si quieres.
 */
async function callOpenAI({ apiKey, model, systemPrompt, userPrompt }) {
  const url = 'https://api.openai.com/v1/chat/completions';

  const body = {
    model,
    temperature: 0.2,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ]
  };

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    const err = new Error(`OpenAI error: ${resp.status} ${resp.statusText} ${txt}`);
    err.status = 502;
    throw err;
  }

  const data = await resp.json();

  const replyText = data?.choices?.[0]?.message?.content?.trim() || '';
  const usage = data?.usage || {};
  return {
    replyText,
    usage: {
      promptTokens: usage.prompt_tokens,
      completionTokens: usage.completion_tokens,
      totalTokens: usage.total_tokens
    },
    raw: data
  };
}

/**
 * POST /api/copilot/query
 * Body esperado (flexible):
 * {
 *  question: "Analiza...",
 *  context: { app, service, pattern, severity, window, ... }
 * }
 */
exports.queryCopilot = async (req, res) => {
  const companyId = req.user?.companyId;
  const userId = req.user?.id;

  if (!companyId) return res.status(401).json({ message: 'Unauthorized (missing companyId)' });
  if (!userId) return res.status(401).json({ message: 'Unauthorized (missing userId)' });

  const { question, context } = req.body || {};
  if (!question || typeof question !== 'string') {
    return res.status(400).json({ message: 'question es requerido' });
  }
  if (!context || typeof context !== 'object') {
    return res.status(400).json({ message: 'context es requerido' });
  }

  const app = context.app || '';
  const service = context.service || '';
  const pattern = context.pattern || '';
  const severity = context.severity || '';
  const window = context.window || '';

  const key = buildCacheKey({ companyId, app, service, pattern, severity, window });

  try {
    // 1) CACHE lookup
    const cached = await CopilotCache.findOne({ companyId, key }).lean().catch(() => null);
    if (cached) {
      // update hits async (no bloquear)
      CopilotCache.updateOne(
        { _id: cached._id },
        { $inc: { 'cache.hits': 1 }, $set: { 'cache.lastHitAt': new Date() } }
      ).catch(() => {});

      return res.json({
        replyText: cached.response?.replyText || '',
        structured: cached.response?.structured || null,
        meta: {
          cacheHit: true,
          source: 'mongo',
          remainingDailyCalls: null
        }
      });
    }

    // 2) Cuota diaria (max 5) SOLO si no hubo cache
    const limit = Number(process.env.COPILOT_DAILY_LIMIT || 5);
    const q = await consumeDailyQuota({ companyId, userId, limit });

    if (!q.ok) {
      return res.status(429).json({
        error: 'daily_limit_exceeded',
        message: `Límite diario de Copilot alcanzado (${limit}/día).`,
        day: q.day,
        used: q.used,
        limit,
        remaining: q.remaining
      });
    }

    // 3) Armar prompt
    const model = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
    const apiKey = process.env.OPENAI_API_KEY;

    if (!apiKey) {
      return res.status(500).json({ message: 'Missing OPENAI_API_KEY' });
    }

    const systemPrompt = `
Eres un asistente SRE/DevOps para una plataforma de logs.
Tu salida debe ser CLARA, accionable y breve.
Devuelve:
1) Causa probable
2) Acciones sugeridas (pasos)
3) Señales a revisar (logs/metricas)
No inventes datos: si falta info, dilo y pide 1-2 datos concretos.
`.trim();

    const userPrompt = `
Pregunta:
${question}

Contexto del incidente (JSON):
${JSON.stringify(context, null, 2)}

Formato deseado:
- Causa probable:
- Acciones sugeridas (bullets):
- Señales/validaciones (bullets):
`.trim();

    // 4) Llamar OpenAI
    const ai = await callOpenAI({ apiKey, model, systemPrompt, userPrompt });

    // 5) Guardar en cache (TTL)
    const ttlDays = Number(process.env.COPILOT_CACHE_TTL_DAYS || 7);
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);

    const doc = new CopilotCache({
      companyId,
      key,
      fingerprint: { app, service, pattern, severity, window },
      request: { question, context },
      response: { replyText: ai.replyText, structured: null },
      model,
      usage: {
        ...ai.usage,
        estimatedCostUsd: null
      },
      cache: { hits: 0, lastHitAt: null },
      expiresAt
    });

    try {
      await doc.save();
    } catch (e) {
      // si chocó unique por carrera, no pasa nada, seguimos respondiendo
      if (e?.code !== 11000) throw e;
    }

    return res.json({
      replyText: ai.replyText,
      structured: null,
      meta: {
        cacheHit: false,
        source: 'openai',
        remainingDailyCalls: q.remaining
      }
    });

  } catch (err) {
    console.error('Error en /api/copilot/query:', err);
    return res.status(err.status || 500).json({
      message: 'Error consultando Copilot',
      detail: err.message
    });
  }
};
