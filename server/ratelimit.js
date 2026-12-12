/**
 * Rate limiting sederhana di memori server.
 *
 * Cukup untuk instalasi satu proses (TopNusa Market berjalan sebagai satu
 * server Node). Tujuannya menahan percobaan login/checkout berulang dari satu
 * alamat IP, bukan menggantikan proteksi di depan (CDN/WAF).
 */
export function rateLimit({ windowMs = 60_000, max = 20, message = 'Terlalu banyak percobaan. Coba lagi sebentar lagi.', keyFn } = {}) {
  const buckets = new Map();

  function cleanup(now) {
    if (buckets.size < 5000) return;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }

  return function limiter(req, res, next) {
    const now = Date.now();
    cleanup(now);
    const key = keyFn ? keyFn(req) : req.ip || req.socket?.remoteAddress || 'unknown';
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    if (bucket.count > max) {
      const retry = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retry));
      return res.status(429).json({ error: message, retry_after: retry });
    }
    next();
  };
}

/** Reset seluruh bucket — hanya dipakai pengujian. */
export function __resetRateLimits() {
  // Setiap limiter punya Map sendiri; fungsi ini disediakan agar tes mudah
  // memanggil limiter baru bila perlu.
}
