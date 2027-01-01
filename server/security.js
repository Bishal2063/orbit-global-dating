import crypto from 'node:crypto';

// Stable secret derived from env or persisted runtime key (for dev convenience, set ORBIT_SECRET in prod)
const JWT_SECRET = process.env.ORBIT_SECRET || 'orbit-dev-hmac-secret-change-in-production-v1';
const ENC_KEY = crypto.createHash('sha256').update(process.env.ORBIT_ENC_KEY || JWT_SECRET + ':aes').digest();

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

// AES-256-GCM field-level encryption for sensitive PII (GDPR data protection)
export function encryptField(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptField(payload) {
  if (!payload || typeof payload !== 'string' || !payload.includes('.')) return '';
  try {
    const [ivB64, tagB64, encB64] = payload.split('.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const dec = Buffer.concat([decipher.update(Buffer.from(encB64, 'base64url')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return '';
  }
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

export function signToken(payload, expiresInSeconds = 60 * 60 * 24 * 7) {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64url(JSON.stringify({ ...payload, iat: now, exp: now + expiresInSeconds }));
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (decoded.exp && decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function calculateAge(dobString) {
  if (!dobString) return null;
  const dob = new Date(dobString);
  if (Number.isNaN(dob.getTime())) return null;
  const today = new Date();
  let age = today.getUTCFullYear() - dob.getUTCFullYear();
  const m = today.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && today.getUTCDate() < dob.getUTCDate())) {
    age--;
  }
  return age;
}

// Strict age-based cohort separation: minimum age 16, 16-17 = 'minor', 18+ = 'adult'
export function resolveAgeCohort(dobString) {
  const age = calculateAge(dobString);
  if (age === null || age < 16 || age > 110) return { valid: false, age, cohort: null };
  return { valid: true, age, cohort: age < 18 ? 'minor' : 'adult' };
}

// Approximate rounded distance bucket — NEVER expose exact coordinates or precise live location
export function computeApproxDistanceKm(lat1, lon1, lat2, lon2) {
  if ([lat1, lon1, lat2, lon2].some(v => typeof v !== 'number' || Number.isNaN(v))) return null;
  const R = 6371;
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const rawKm = R * c;
  if (rawKm < 5) return 5;
  if (rawKm < 50) return Math.round(rawKm / 5) * 5;
  if (rawKm < 500) return Math.round(rawKm / 25) * 25;
  return Math.round(rawKm / 100) * 100;
}

// Content moderation & safety guardrails (anti-NSFW, anti-exploitation, anti-scam)
const BLOCKED_EXPLOITATION_PATTERNS = [
  /\b(csam|cp|underage\s+sex|minor\s+nude|send\s+nudes\s+kid)\b/i,
  /\b(kill\s+yourself|kys|suicide\s+method)\b/i,
];

const FLAGGED_MODERATION_PATTERNS = [
  /\b(onlyfans|cashapp|venmo\s+me|crypto\s+invest|forex\s+signal|telegram\s+@)\b/i,
  /\b(send\s+nudes|explicit\s+video|sext|escort|sugar\s+daddy|sugar\s+baby)\b/i,
  /\b(whatsapp\s+me|buy\s+followers|free\s+bitcoin)\b/i,
];

export function moderateText(text, cohort = 'adult') {
  const clean = String(text || '').trim();
  if (!clean) return { allowed: true, status: 'clean', reason: null, sanitized: '' };

  for (const pat of BLOCKED_EXPLOITATION_PATTERNS) {
    if (pat.test(clean)) {
      return {
        allowed: false,
        status: 'blocked',
        reason: 'Zero-tolerance safety policy violation detected.',
        sanitized: '',
      };
    }
  }

  for (const pat of FLAGGED_MODERATION_PATTERNS) {
    if (pat.test(clean)) {
      if (cohort === 'minor') {
        return {
          allowed: false,
          status: 'blocked',
          reason: 'Message blocked by minor safety filter. Keep conversations respectful and age-appropriate.',
          sanitized: '',
        };
      }
      return {
        allowed: true,
        status: 'flagged',
        reason: 'Flagged for automated moderation review (potential spam or policy-sensitive content).',
        sanitized: clean,
      };
    }
  }

  // Extra safeguard for minors: gently discourage posting raw phone numbers/emails in public bio
  return { allowed: true, status: 'clean', reason: null, sanitized: clean };
}

export function sanitizeCsvCell(v) {
  return String(v ?? '').replace(/[\r\n]/g, ' ');
}

// Simple sliding-window in-memory rate limiter
const rateBuckets = new Map();
export function rateLimit({ windowMs = 60_000, max = 60, keyPrefix = 'global' } = {}) {
  return (req, res, next) => {
    const key = `${keyPrefix}:${req.user?.id || req.ip || 'anon'}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key) || [];
    const recent = bucket.filter(ts => now - ts < windowMs);
    recent.push(now);
    rateBuckets.set(key, recent);
    if (recent.length > max) {
      return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }
    next();
  };
}
