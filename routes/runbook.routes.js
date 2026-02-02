// routes/runbook.routes.js
const express = require('express');
const router = express.Router();

const {
  createRunbook,
  listRunbooks,
  getRunbookById
} = require('../controllers/runbook.controller');

// ✅ Protegido por auth en server.js
// POST /api/runbooks
router.post('/', createRunbook);

// GET /api/runbooks?limit=50&severity=critical&q=timeout
router.get('/', listRunbooks);

// GET /api/runbooks/:id
router.get('/:id', getRunbookById);

module.exports = router;
