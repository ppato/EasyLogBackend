EasyLog Backend – Onboarding Rápido

Backend del SaaS EasyLog, construido en Node.js + Express + MongoDB, para ingesta de logs, gestión de incidentes, insights y asistencia con IA (Copilot).

🧱 Stack Tecnológico (con versiones)
Runtime

Node.js: ≥ 18.x (recomendado LTS)

Backend

Express: 4.18.2

Mongoose: 7.0.4

JWT (jsonwebtoken): 9.0.0

bcryptjs: 2.4.3

Seguridad / Performance

Helmet: 8.1.0

CORS: 2.8.5

Compression: 1.8.1

dotenv: 16.6.1

Base de Datos

MongoDB: ≥ 5.x (Atlas o local)

IA

OpenAI API: REST (chat/completions)

Modelo por defecto: gpt-4.1-mini (configurable)

Desarrollo

nodemon: 3.0.0

npm: ≥ 9.x

📦 Requisitos

Node.js ≥ 18

MongoDB (local o Atlas)

npm

⚙️ Configuración

Crear archivo .env en la raíz:

PORT=4000
MONGO_URI=mongodb+srv://<user>:<pass>@cluster/db
JWT_SECRET=super-secret
NODE_ENV=development

# Copilot IA
OPENAI_API_KEY=sk-xxxxx
OPENAI_MODEL=gpt-4.1-mini
COPILOT_DAILY_LIMIT=5
COPILOT_CACHE_TTL_DAYS=7

# CORS (opcional)
CORS_ORIGIN=http://localhost:4200

▶️ Levantar el proyecto
npm install
npm run dev


Servidor disponible en:

http://localhost:4000


Healthcheck:

GET /health

🔐 Autenticación (2 flujos)
1️⃣ Usuarios (Frontend)

JWT estándar (jsonwebtoken@9)

Header:

Authorization: Bearer <token>


Usado para:

Logs (lectura)

Incidents

Insights

Runbooks

Copilot

2️⃣ Ingesta de logs (Servicios)

JWT dedicado con:

kid

scope: logs:write

sub = companyId

Usado solo en:

POST /api/logs

📚 Endpoints principales
Método	Ruta	Descripción
POST	/api/logs	Ingesta de logs
GET	/api/logs	Últimos logs
GET	/api/incidents/active	Incidentes activos
GET	/api/insights	Insights y spikes
POST	/api/copilot/query	Copilot IA
GET	/api/quota/summary	Uso y cuotas
🧠 Conceptos clave

Multi-tenant por companyId

Cuota mensual para logs

Cuota diaria para Copilot

Incidentes se crean automáticamente desde logs

Copilot usa cache para reducir costos

🧪 Testing rápido

Incluye:

/collectionsPostMan


Importa la colección en Postman y prueba los flujos.

📂 Estructura rápida
controllers/   → lógica HTTP
routes/        → endpoints
middlewares/   → auth / ingestAuth
models/        → schemas Mongo
services/      → lógica de negocio
utils/         → helpers

🚦 Estado

✔ Funcional
✔ Seguro
✔ Escalable
✔ Listo para desarrollo y demo
