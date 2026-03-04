EasyLog – Diagramas de Arquitectura (ASCII)

Nivel 1 – Vista General (System)

+-------------------+           +-----------------------------+
|                   |  JWT      |                             |
|  Frontend Angular +---------->+   EasyLog Backend (Node)    |
|                   |           |     Express REST API        |
+-------------------+           +-------------+---------------+
                                              |
                                              |
                                              v
                                   +----------------------+
                                   |      MongoDB         |
                                   |   (Logs / Incidents)|
                                   +----------------------+

+-------------------+
| Apps / Servicios  |
| (Log Producers)   |
+---------+---------+
          |
          | Ingest JWT
          v
+-----------------------------+
|   EasyLog Backend (Node)    |
|     Express REST API        |
+-----------------------------+


Nivel 2 – Backend por Capas

                         +-------------------+
                         |  Angular Front   |
                         +---------+---------+
                                   |
                                   | JWT
                                   v
                          +--------------------+
                          | auth middleware    |
                          | (usuarios)         |
                          +---------+----------+
                                    |
                                    v
        +---------------------------------------------------+
        |                 Express API                      |
        |                                                   |
        |  +-----------+   +-------------+   +-----------+|
        |  |  Routes   +-->| Controllers +-->| Services  ||
        |  +-----------+   +-------------+   +-----------+|
        |                                           |
        |                                           v
        |                                   +---------------+
        |                                   |    Utils      |
        |                                   +---------------+
        |                                           |
        |                                           v
        |                                   +---------------+
        |                                   |   Models      |
        |                                   |  (Mongoose)   |
        |                                   +-------+-------+
        +-------------------------------------------|
                                                    |
                                                    v
                                            +---------------+
                                            |   MongoDB     |
                                            +---------------+

+-------------------+
| Apps / Servicios  |
+---------+---------+
          |
          | Ingest JWT
          v
+--------------------+
| ingestAuth         |
| (logs:write)      |
+---------+----------+
          |
          v
   (entra al mismo Express API)


Nivel 3 – Flujo Crítico: Ingesta de Logs → Incidentes

App / Servicio
     |
     |  POST /api/logs
     |  (Ingest JWT)
     v
+---------------------+
| ingestAuth          |
| - valida kid        |
| - valida scope      |
| - extrae companyId  |
+----------+----------+
           |
           v
+---------------------+
| log.controller      |
|                     |
| 1) consume cuota    |
| 2) insert log       |
| 3) upsert incident  |
+----------+----------+
           |
           v
+---------------------+
| MongoDB             |
| Logs / Incidents    |
+---------------------+


Nivel 3 – Flujo: Incidentes (Frontend)

Frontend Angular
       |
       | GET /api/incidents/active
       | JWT
       v
+---------------------+
| auth middleware     |
+----------+----------+
           |
           v
+---------------------+
| incident.controller |
| - filtra activos    |
| - ordena severidad  |
+----------+----------+
           |
           v
+---------------------+
| MongoDB             |
| Incidents           |
+---------------------+

Nivel 3 – Flujo Copilot IA (Cache + Cuota)

Frontend Angular
       |
       | POST /api/copilot/query
       | JWT
       v
+---------------------+
| auth middleware     |
+----------+----------+
           |
           v
+---------------------+
| copilot.controller  |
|                     |
| 1) buscar cache     |
|                     |
|  ┌───────────────┐ |
|  | cache hit     |----> devuelve respuesta
|  └───────────────┘ |
|                     |
|  ┌───────────────┐ |
|  | cache miss    |----> consume cuota diaria
|  └──────+────────┘
|         |
|         v
|   llamada OpenAI
|         |
|         v
|   guardar cache
+----------+----------+
           |
           v
+---------------------+
| MongoDB             |
| Copilot Cache       |
+---------------------+


Diagrama de Seguridad (clave)

           +---------+
           | Usuario |
           +----+----+
                |
                | JWT (auth)
                v
        +------------------+
        | auth middleware  |
        +--------+---------+
                 |
                 v
           +-----------+
           |   API     |
           +-----------+


        +-----------------+
        | App / Servicio  |
        +--------+--------+
                 |
                 | Ingest JWT (kid + scope)
                 v
        +---------------------+
        | ingestAuth          |
        | logs:write          |
        +---------+-----------+
                  |
                  v
            +-----------+
            |   API     |
            +-----------+



Resumen corto (para Wiki)

- Dos flujos de autenticación:
  * Usuarios (JWT)
  * Sistemas (Ingest JWT)

- Multi-tenant forzado por companyId
- Cuotas:
  * Mensual (logs)
  * Diaria (Copilot)

- Incidentes se crean automáticamente desde logs
- Copilot usa cache para reducir costos


