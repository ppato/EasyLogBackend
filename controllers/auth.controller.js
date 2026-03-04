// auth.controller.js (corregido)
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/user.model');
const Company = require('../models/company.model');

const DEFAULT_AVATAR = 'assets/images/users/default.jpg'; // cámbialo si quieres

// Helpers
function buildSafeUser(userDoc) {
  const { password, __v, ...rest } = userDoc.toObject();
  return rest;
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function slugifyCompanyId(str = '') {
  return String(str)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // quita acentos
    .replace(/[^a-z0-9]+/g, '-')     // no alfanum -> -
    .replace(/(^-|-$)/g, '')         // trim -
    .slice(0, 40);
}

function signToken(user) {
  if (!process.env.JWT_SECRET) {
    // Mejor fallar explícitamente en vez de dejarte con tokens inválidos.
    throw new Error('JWT_SECRET no está configurado');
  }
  return jwt.sign(
    { id: user._id, companyId: user.companyId },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

/**
 * POST /api/register
 * Crea usuario dentro de una empresa existente
 */
exports.register = async (req, res) => {
  try {
    let { email, password, companyId, name, phone, photoUrl, photo } = req.body;

    email = normalizeEmail(email);
    companyId = String(companyId || '').trim();

    if (!email || !password || !companyId) {
      return res.status(400).json({ message: 'Faltan datos obligatorios' });
    }

    // 1) Email único global
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: 'El usuario ya existe' });
    }

    // 2) Empresa debe existir
    const company = await Company.findOne({ companyId });
    if (!company) {
      return res.status(400).json({ message: 'La empresa no existe' });
    }

    // 3) Crea user
    const hashedPassword = await bcrypt.hash(password, 10);
    const user = new User({
      email,
      password: hashedPassword,
      companyId,
      name,
      phone,
      // acepta photoUrl o "photo" (por compatibilidad con tu curl)
      photoUrl: photoUrl || photo || DEFAULT_AVATAR,
    });

    await user.save();

    const token = signToken(user);

    return res.status(201).json({
      message: 'Usuario registrado',
      token,
      user: buildSafeUser(user),
    });
  } catch (err) {
    console.error('REGISTER_ERROR', err);
    return res.status(500).json({ message: 'Error interno' });
  }
};

/**
 * POST /api/login
 */
exports.login = async (req, res) => {
  try {
    let { email, password } = req.body;
    email = normalizeEmail(email);

    if (!email || !password) {
      return res.status(400).json({ message: 'Faltan datos obligatorios' });
    }

    const user = await User.findOne({ email });
    if (!user) return res.status(400).json({ message: 'Credenciales inválidas' });

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(400).json({ message: 'Credenciales inválidas' });

    const token = signToken(user);

    return res.json({
      message: 'Login exitoso',
      token,
      user: buildSafeUser(user),
    });
  } catch (err) {
    console.error('LOGIN_ERROR', err);
    return res.status(500).json({ message: 'Error interno' });
  }
};

/**
 * POST /api/register-company
 * Crea empresa + usuario admin inicial
 *
 * Soporta:
 * - companyName (obligatorio)
 * - companyId (opcional): si no viene, se genera con slugify(companyName)
 */
exports.registerCompany = async (req, res) => {
  const session = await Company.startSession();
  session.startTransaction();

  try {
    let { companyId, companyName, email, password, name, phone, photoUrl, photo } = req.body;

    email = normalizeEmail(email);
    companyName = String(companyName || '').trim();
    companyId = companyId ? String(companyId).trim() : slugifyCompanyId(companyName);

    if (!companyName || !email || !password) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Faltan datos obligatorios' });
    }

    if (!companyId) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'No se pudo generar companyId' });
    }

    const existingCompany = await Company.findOne({ companyId }).session(session);
    if (existingCompany) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'La empresa ya existe' });
    }

    const existingUser = await User.findOne({ email }).session(session);
    if (existingUser) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'El usuario ya existe' });
    }

    // Crear empresa con plan free por defecto
    const company = new Company({
      companyId,
      name: companyName,
      plan: 'free'
    });

    await company.save({ session });

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = new User({
      email,
      password: hashedPassword,
      companyId,
      name: name || companyName,
      phone,
      photoUrl: photoUrl || photo || DEFAULT_AVATAR,
    });

    await user.save({ session });

    await session.commitTransaction();
    session.endSession();

    const token = signToken(user);

    return res.status(201).json({
      message: 'Empresa y usuario creados',
      token,
      user: buildSafeUser(user),
      company: { companyId, name: companyName, plan: 'free' }
    });

  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    console.error('REGISTER_COMPANY_ERROR', err);
    return res.status(500).json({ message: 'Error interno' });
  }
};

/**
 * PUT /api/users/:userId/photo
 * Body: { photoUrl: "https://..." }
 * Auth: Bearer <token>
 *
 * REQUIERE middleware auth que setee req.user = { id, companyId }
 * (abajo te dejo el check, pero la ruta debe estar protegida)
 */
exports.updatePhotoUrl = async (req, res) => {
  try {
    const { userId } = req.params;
    const { photoUrl } = req.body;

    if (!photoUrl) {
      return res.status(400).json({ message: 'Falta la URL de la foto' });
    }

    // Si no tienes middleware auth todavía, esto no funcionará.
    // Pero es lo correcto: evita que cualquiera cambie fotos de otros.
    if (!req.user || !req.user.id) {
      return res.status(401).json({ message: 'No autorizado' });
    }

    // Solo el mismo usuario (o luego un admin) puede cambiar su foto
    if (String(req.user.id) !== String(userId)) {
      return res.status(403).json({ message: 'No autorizado' });
    }

    // Además asegura mismo tenant
    const updated = await User.findOneAndUpdate(
      { _id: userId, companyId: req.user.companyId },
      { photoUrl },
      { new: true }
    );

    if (!updated) return res.status(404).json({ message: 'Usuario no encontrado' });

    return res.json({ message: 'Foto actualizada', user: buildSafeUser(updated) });
  } catch (err) {
    console.error('UPDATE_PHOTO_ERROR', err);
    return res.status(500).json({ message: 'Error interno' });
  }
};