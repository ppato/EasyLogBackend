EasyLog Backend – Wiki Técnica

Backend del SaaS EasyLog, desarrollado en Node.js + Express, orientado a ingesta de logs, gestión de incidentes, análisis avanzado (insights) y asistencia con IA (Copilot), con arquitectura multi-tenant y control de cuotas.


Índice

Visión general

Stack tecnológico

Arquitectura general

Estructura del proyecto

Arranque del servidor

Seguridad y middlewares

Autenticación y multi-tenant

Módulos del sistema

Auth

Logs

Incidents

Insights

Runbooks

Copilot IA

Query SQL-like

Quotas

Control de cuotas

Copilot IA (cache y costos)

Manejo de errores

Variables de entorno

Puesta en marcha

Estado actual

Roadmap técnico

1. Visión general

EasyLog Backend es una API REST diseñada como base de un SaaS real, con foco en:

Observabilidad

Seguridad

Multiempresa (multi-tenant)

Costos controlados (cuotas + cache)

Escalabilidad

El backend separa claramente:

Usuarios humanos (frontend)

Sistemas de ingesta (apps, servicios, agentes)

2. Stack tecnológico

Node.js

Express 4

MongoDB

Mongoose

JWT

bcrypt

Helmet

Compression

CORS dinámico

OpenAI API (Copilot)

3. Arquitectura general
[ Apps / Servicios ] ──► ingestAuth ──► Logs
                                   └─► Incidents (auto)

[ Frontend Angular ] ──► auth JWT ──► API protegida
                                   ├─ Logs
                                   ├─ Incidents
                                   ├─ Insights
                                   ├─ Runbooks
                                   └─ Copilot IA

4. Estructura del proyecto
easylog-backend/
│
├── controllers/
├── routes/
├── models/
├── middlewares/
├── services/
├── utils/
├── scripts/
├── docs/
├── collectionsPostMan/
│
├── server.js
├── package.json
├── .env
└── README.md

5. Arranque del servidor (server.js)

Responsabilidades:

Cargar variables de entorno

Inicializar Express

Seguridad HTTP

CORS dinámico

Conexión a MongoDB

Registro de rutas

Manejo global de errores

Healthcheck:

GET /health

6. Seguridad y Middlewares
6.1 auth – Usuarios (JWT)

Protege rutas del frontend

JWT con companyId

Manejo explícito de expiración

Usado en:

Logs (lectura)

Incidents

Insights

Runbooks

Copilot

Users

6.2 ingestAuth – Ingesta de logs

Tokens especiales por sistema

Secret dinámico (kid)

Scope obligatorio logs:write

Claims estrictos

Inyecta:

req.companyId
req.serviceId

6.3 verifyToken

Middleware legacy

Funcionalmente redundante

📌 Recomendado eliminarlo a futuro.

7. Autenticación y multi-tenant

Todo el sistema se rige por:

companyId (NO negociable)


Reglas:

Nunca se confía en companyId del body

Siempre se fuerza desde el token

Aislamiento total entre empresas

8. Módulos del sistema
🔐 Auth

Rutas:

POST /api/login

POST /api/register

POST /api/register-company

Características:

bcrypt

JWT 1h

Creación empresa + usuario inicial

Avatar configurable

🧾 Logs (núcleo)

Rutas:

POST /api/logs

GET /api/logs

GET /api/logs/levels

GET /api/service-status

Features:

Cuota mensual atómica

Rollback si falla inserción

Multi-tenant estricto

Inserción automática de incidentes

🚨 Incidents (tipo Sentry)

Rutas:

GET /api/incidents/active

POST /api/incidents

PATCH /api/incidents/:id/resolve

PATCH /api/incidents/:id/reactivate

Características:

Fingerprint estable

Auto-upsert desde logs

Reactivación automática si reaparece

Orden por severidad

📊 Insights

Ruta:

GET /api/insights

Devuelve:

Summary por nivel

Highlights (spikes / actividad)

Trend normalizado

Tabla de eventos

Técnicas:

Baseline histórico

p95

$facet

Time buckets

📘 Runbooks

Rutas:

POST /api/runbooks

GET /api/runbooks

GET /api/runbooks/:id

Características:

Idempotencia por cacheKey

Auto title / summary

Integración directa con Copilot

🤖 Copilot IA

Ruta:

POST /api/copilot/query

Flujo:

Cache Mongo

Si cache → no consume cuota

Si no cache:

Consume cuota diaria (default 5)

Llama OpenAI

Guarda respuesta

Diseñado para:

Control de costos

Monetización futura

🔎 Query SQL-like

Ruta:

POST /api/query

Permite:

Consultas tipo SQL

Solo lectura

Campos permitidos

Protección tenant hard

📦 Quotas

Ruta:

GET /api/quota/summary

Devuelve:

Plan

Límite

Uso

Restante

Fecha de reset

9. Control de cuotas

Tipos:

Mensual: logs (Usage)

Diaria: Copilot IA

Implementación:

$inc atómico

Protección contra race conditions

Rollback seguro

10. Copilot IA – Diseño de costos

✔ Cache por fingerprint
✔ TTL configurable
✔ Cuota diaria por usuario
✔ Evita llamadas duplicadas

Esto hace el módulo viable económicamente.

11. Manejo de errores

401: Auth

403: CORS / permisos

404: API no encontrada

429: Cuotas

500: Error interno

Error handler centralizado.

12. Variables de entorno
PORT=4000
MONGO_URI=...
JWT_SECRET=...
CORS_ORIGIN=...
OPENAI_API_KEY=...
OPENAI_MODEL=gpt-4.1-mini
COPILOT_DAILY_LIMIT=5
COPILOT_CACHE_TTL_DAYS=7
NODE_ENV=production

13. Puesta en marcha
npm install
npm run dev


Producción:

npm start

14. Estado actual

✔ Backend funcional
✔ Arquitectura SaaS real
✔ Seguridad sólida
✔ IA lista para monetizar

15. Roadmap técnico

Refresh tokens

Rate limit por ingest token

Auditoría de ingesta

OpenAPI / Swagger

Metrics internas

✅ Conclusión

