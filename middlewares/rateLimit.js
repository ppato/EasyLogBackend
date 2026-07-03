function createRateLimit({ windowMs, max, keyPrefix = 'rl' }) {
  const buckets = new Map();

  return function rateLimit(req, res, next) {
    const now = Date.now();
    const ip = req.ip || req.connection?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const current = buckets.get(key);

    if (!current || current.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    current.count += 1;
    if (current.count > max) {
      const retryAfter = Math.ceil((current.resetAt - now) / 1000);
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        code: 'RATE_LIMITED',
        message: 'Too many requests'
      });
    }

    return next();
  };
}

module.exports = { createRateLimit };
