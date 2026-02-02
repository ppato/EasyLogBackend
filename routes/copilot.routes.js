// routes/copilot.routes.js
const express = require('express');
const router = express.Router();

const copilotController = require('../controllers/copilot.controller');

// POST /api/copilot/query
router.post('/query', copilotController.queryCopilot);

module.exports = router;
