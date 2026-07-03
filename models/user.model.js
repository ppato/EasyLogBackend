const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  email:     { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
  password:  { type: String, required: true },
  companyId: { type: String, required: true, trim: true, index: true },
  name:      { type: String, trim: true, maxlength: 120 },
  phone:     { type: String, trim: true, maxlength: 40 },
  photoUrl:  { type: String, trim: true, maxlength: 500 }
});

userSchema.index({ companyId: 1, email: 1 });

module.exports = mongoose.model('User', userSchema);
