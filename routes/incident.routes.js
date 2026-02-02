// routes/incident.routes.js
const express = require('express');
const router = express.Router();

const incidentController = require('../controllers/incident.controller');

// GET /api/incidents/active?window=60m&limit=20
router.get('/active', incidentController.getActiveIncidents);

// POST /api/incidents (manual/demo)
router.post('/', incidentController.createIncident);

// PATCH /api/incidents/:id/resolve
router.patch('/:id/resolve', incidentController.resolveIncident);

// (opcional) PATCH /api/incidents/:id/reactivate
router.patch('/:id/reactivate', incidentController.reactivateIncident);

module.exports = router;
