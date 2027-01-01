import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { WebSocketServer } from 'ws';

import { db, initSchema, safeJsonParse } from './db.js';
import { seedDatabase } from './seed.js';
import {
  hashPassword,
  verifyPassword,
  encryptField,
  decryptField,
  signToken,
  verifyToken,
  calculateAge,
  resolveAgeCohort,
  computeApproxDistanceKm,
  moderateText,
  rateLimit,
} from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const UPLOAD_DIR = process.env.VERCEL ? '/tmp/uploads' : path.join(ROOT, 'uploads');

let dbInitialized = false;
function ensureDbReady() {
  if (dbInitialized) return;
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  initSchema();
  seedDatabase({ force: false });
  dbInitialized = true;
}
ensureDbReady();

const app = express();
app.use(express.json({ limit: '4mb' }));

// Health & diagnostics endpoint
app.get('/api/health', (req, res) => {
  try {
    ensureDbReady();
    const userCount = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
    res.json({
      ok: true,
      nodeVersion: process.version,
      vercel: Boolean(process.env.VERCEL),
      userCount,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message, nodeVersion: process.version });
  }
});

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Serve static assets & uploads
app.use(express.static(PUBLIC_DIR));
app.use('/uploads', express.static(UPLOAD_DIR));

// File uploads (images up to 5MB, voice messages up to 8MB) stored in memory and persisted to SQLite media_blobs
const memoryStorage = multer.memoryStorage();
const uploadImage = multer({
  storage: memoryStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Only JPG, PNG, WebP, or GIF images are allowed.'));
  },
});
const uploadAudio = multer({
  storage: memoryStorage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    if (file.mimetype.startsWith('audio/') || file.mimetype === 'application/octet-stream') cb(null, true);
    else cb(new Error('Only audio files are allowed for voice messages.'));
  },
});

function saveMediaBlob(file) {
  const id = crypto.randomBytes(12).toString('hex');
  const mimeType = file.mimetype || 'application/octet-stream';
  const dataBase64 = file.buffer.toString('base64');
  db.prepare(`INSERT INTO media_blobs (id, mime_type, data_base64) VALUES (?, ?, ?)`).run(id, mimeType, dataBase64);
  return `/api/media/${id}`;
}

app.get('/api/media/:id', (req, res) => {
  const id = String(req.params.id || '').replace(/[^a-f0-9]/gi, '');
  if (!id) return res.status(404).end();
  const row = db.prepare(`SELECT mime_type, data_base64 FROM media_blobs WHERE id = ?`).get(id);
  if (!row) return res.status(404).json({ error: 'Media not found.' });
  const buf = Buffer.from(row.data_base64, 'base64');
  res.setHeader('Content-Type', row.mime_type);
  res.setHeader('Cache-Control', 'public, max-age=31536000');
  res.send(buf);
});

// Helper: parse cookies
function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function getTokenFromReq(req) {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookies = parseCookies(req.headers.cookie);
  return cookies.orbit_token || null;
}

function setAuthCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `orbit_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 7}`
  );
}

function clearAuthCookie(res) {
  res.setHeader('Set-Cookie', 'orbit_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

// Fetch sanitized full profile (NEVER returns password_hash or exact lat/lon)
function getUserBundle(userId, viewer = null) {
  const row = db
    .prepare(
      `SELECT u.id, u.auth_provider, u.email, u.phone, u.dob, u.age_cohort, u.role, u.status,
              u.is_verified, u.guardian_safeguard_ack, u.subscription_tier, u.subscription_expires_at,
              u.boost_until, u.super_likes_remaining, u.online_status, u.last_seen, u.theme_preference, u.created_at,
              p.username, p.display_name, p.gender, p.preferred_genders, p.country, p.country_code, p.city,
              p.approx_lat, p.approx_lon, p.bio, p.interests, p.lifestyle, p.languages,
              p.relationship_intent, p.max_distance_km, p.global_discovery, p.age_min, p.age_max, p.hide_city_minor
       FROM users u
       JOIN profiles p ON p.user_id = u.id
       WHERE u.id = ?`
    )
    .get(userId);
  if (!row) return null;

  const photos = db
    .prepare(
      `SELECT id, url, caption, sort_order, is_primary, moderation_status
       FROM photos WHERE user_id = ? ORDER BY sort_order ASC, id ASC`
    )
    .all(userId);

  const isSelf = viewer && viewer.id === row.id;
  const isMinor = row.age_cohort === 'minor';
  const approxDistanceKm =
    viewer && !isSelf
      ? computeApproxDistanceKm(viewer.approx_lat, viewer.approx_lon, row.approx_lat, row.approx_lon)
      : null;

  const base = {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    age: calculateAge(row.dob),
    ageCohort: row.age_cohort,
    gender: row.gender,
    country: row.country,
    countryCode: row.country_code,
    // Minor privacy safeguard: allow hiding exact city from others
    city: !isSelf && isMinor && row.hide_city_minor ? 'Region protected' : row.city,
    approxDistanceKm,
    bio: row.bio,
    interests: safeJsonParse(row.interests, []),
    lifestyle: safeJsonParse(row.lifestyle, {}),
    languages: safeJsonParse(row.languages, ['English']),
    relationshipIntent: row.relationship_intent,
    isVerified: Boolean(row.is_verified),
    isBoosted: Boolean(row.boost_until && new Date(row.boost_until) > new Date()),
    online: Boolean(row.online_status || onlineUsers.has(row.id)),
    lastSeen: row.last_seen,
    photos,
  };

  if (isSelf) {
    base.email = row.email;
    base.phone = row.phone;
    base.authProvider = row.auth_provider;
    base.dob = row.dob;
    base.role = row.role;
    base.status = row.status;
    base.preferredGenders = safeJsonParse(row.preferred_genders, ['everyone']);
    base.maxDistanceKm = row.max_distance_km;
    base.globalDiscovery = Boolean(row.global_discovery);
    base.ageMin = row.age_min;
    base.ageMax = row.age_max;
    base.hideCityMinor = Boolean(row.hide_city_minor);
    base.guardianSafeguardAck = Boolean(row.guardian_safeguard_ack);
    base.subscriptionTier = row.subscription_tier;
    base.subscriptionExpiresAt = row.subscription_expires_at;
    base.superLikesRemaining = row.super_likes_remaining;
    base.themePreference = row.theme_preference;
    base.city = row.city;
    base.createdAt = row.created_at;
  }
  return base;
}

// Auth middleware
function requireAuth(req, res, next) {
  const token = getTokenFromReq(req);
  const payload = verifyToken(token);
  if (!payload?.sub) return res.status(401).json({ error: 'Authentication required' });

  const row = db
    .prepare(
      `SELECT u.id, u.age_cohort, u.role, u.status, u.subscription_tier, u.super_likes_remaining,
              u.is_verified, u.dob, p.approx_lat, p.approx_lon, p.country, p.city, p.display_name, p.preferred_genders
       FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.id = ?`
    )
    .get(payload.sub);

  if (!row) return res.status(401).json({ error: 'Account not found' });
  if (row.status !== 'active') {
    return res.status(403).json({ error: `Account is ${row.status}. Contact safety support.` });
  }
  req.user = row;
  next();
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    next();
  });
}

function logAudit(actorId, action, targetType, targetId, meta = {}) {
  db.prepare(
    `INSERT INTO audit_logs (actor_id, action, target_type, target_id, meta_json) VALUES (?, ?, ?, ?, ?)`
  ).run(actorId, action, targetType, String(targetId), JSON.stringify(meta));
}

// Helper: check block between two users
function isBlocked(a, b) {
  const row = db
    .prepare(`SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`)
    .get(a, b, b, a);
  return Boolean(row);
}

// Approximate city coords lookup for registrations
const CITY_COORDS = {
  Kathmandu: [27.7172, 85.324, 'Nepal', 'NP'],
  Pokhara: [28.2096, 83.9856, 'Nepal', 'NP'],
  Tokyo: [35.6762, 139.6503, 'Japan', 'JP'],
  Osaka: [34.6937, 135.5023, 'Japan', 'JP'],
  Seoul: [37.5665, 126.978, 'South Korea', 'KR'],
  Bangkok: [13.7563, 100.5018, 'Thailand', 'TH'],
  Singapore: [1.3521, 103.8198, 'Singapore', 'SG'],
  Mumbai: [19.076, 72.8777, 'India', 'IN'],
  'New Delhi': [28.6139, 77.209, 'India', 'IN'],
  Dhaka: [23.8103, 90.4125, 'Bangladesh', 'BD'],
  Colombo: [6.9271, 79.8612, 'Sri Lanka', 'LK'],
  Manila: [14.5995, 120.9842, 'Philippines', 'PH'],
  Jakarta: [-6.2088, 106.8456, 'Indonesia', 'ID'],
  Dubai: [25.2048, 55.2708, 'UAE', 'AE'],
  London: [51.5072, -0.1276, 'United Kingdom', 'GB'],
  Paris: [48.8566, 2.3522, 'France', 'FR'],
  Lisbon: [38.7223, -9.1393, 'Portugal', 'PT'],
  Madrid: [40.4168, -3.7038, 'Spain', 'ES'],
  Berlin: [52.52, 13.405, 'Germany', 'DE'],
  Amsterdam: [52.3676, 4.9041, 'Netherlands', 'NL'],
  Rome: [41.9028, 12.4964, 'Italy', 'IT'],
  Istanbul: [41.0082, 28.9784, 'Turkey', 'TR'],
  Zurich: [47.3769, 8.5417, 'Switzerland', 'CH'],
  'New York': [40.7128, -74.006, 'United States', 'US'],
  'Los Angeles': [34.0522, -118.2437, 'United States', 'US'],
  Miami: [25.7617, -80.1918, 'United States', 'US'],
  Toronto: [43.6532, -79.3832, 'Canada', 'CA'],
  Vancouver: [49.2827, -123.1207, 'Canada', 'CA'],
  'Mexico City': [19.4326, -99.1332, 'Mexico', 'MX'],
  'Rio de Janeiro': [-22.9068, -43.1729, 'Brazil', 'BR'],
  'Buenos Aires': [-34.6037, -58.3816, 'Argentina', 'AR'],
  Cairo: [30.0444, 31.2357, 'Egypt', 'EG'],
  Lagos: [6.5244, 3.3792, 'Nigeria', 'NG'],
  Nairobi: [-1.2921, 36.8219, 'Kenya', 'KE'],
  Sydney: [-33.8688, 151.2093, 'Australia', 'AU'],
  Auckland: [-36.8485, 174.7633, 'New Zealand', 'NZ'],
};

app.get('/api/geo/cities', (req, res) => {
  const cities = Object.entries(CITY_COORDS)
    .map(([city, [, , country, countryCode]]) => ({ city, country, countryCode }))
    .sort((a, b) => a.city.localeCompare(b.city));
  res.json({ cities });
});

// Track live WS connections
const onlineUsers = new Map(); // userId -> Set<ws>
const videoQueue = { minor: [], adult: [] };
const activeRooms = new Map(); // roomId -> { sessionId, userA, userB, cohort, consentA, consentB }

function sendToUser(userId, payload) {
  const conns = onlineUsers.get(Number(userId));
  if (!conns) return false;
  const msg = JSON.stringify(payload);
  for (const ws of conns) {
    if (ws.readyState === 1) ws.send(msg);
  }
  return conns.size > 0;
}

function broadcastPresence(userId, online) {
  const matchRows = db
    .prepare(`SELECT user_a, user_b FROM matches WHERE status = 'active' AND (user_a = ? OR user_b = ?)`)
    .all(userId, userId);
  for (const m of matchRows) {
    const peerId = m.user_a === userId ? m.user_b : m.user_a;
    sendToUser(peerId, { type: 'presence', userId, online });
  }
}

// ---------- AUTH ROUTES ----------
app.post('/api/auth/register', rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'reg' }), (req, res) => {
  try {
    const {
      provider = 'email',
      email,
      phone,
      password,
      dob,
      displayName,
      username,
      gender = 'other',
      preferredGenders = ['everyone'],
      country = 'Japan',
      city = 'Tokyo',
      bio = '',
      interests = ['Travel', 'Music', 'Coffee'],
      languages = ['English'],
      relationshipIntent = 'New friends & dating',
      guardianSafeguardAck = false,
      guardianEmail = '',
    } = req.body || {};

    const { valid, age, cohort } = resolveAgeCohort(dob);
    if (!valid) {
      return res.status(400).json({
        error: 'Orbit requires users to be at least 16 years old. Please enter a valid date of birth.',
      });
    }
    if (cohort === 'minor' && !guardianSafeguardAck) {
      return res.status(400).json({
        error: 'Users aged 16–17 must acknowledge minor safety and guardian safeguard protections.',
      });
    }
    if (provider === 'email' && (!email || !password || String(password).length < 6)) {
      return res.status(400).json({ error: 'Valid email and password (6+ characters) are required.' });
    }
    if (provider === 'phone' && !phone) {
      return res.status(400).json({ error: 'Phone number is required.' });
    }

    const modBio = moderateText(bio, cohort);
    if (!modBio.allowed) return res.status(400).json({ error: modBio.reason });

    const cleanUsername =
      String(username || displayName || 'orbit_user')
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '')
        .slice(0, 22) +
      '_' +
      crypto.randomBytes(2).toString('hex');

    const cityInfo = CITY_COORDS[city] || [20 + Math.random() * 20, Math.random() * 40, country, 'GL'];
    const emailNorm = email ? String(email).trim().toLowerCase() : null;
    const phoneNorm = phone ? String(phone).trim() : null;
    const finalEmail =
      emailNorm || (provider !== 'email' ? `${provider}_${crypto.randomBytes(4).toString('hex')}@orbit.local` : null);

    if (finalEmail && db.prepare('SELECT 1 FROM users WHERE email = ?').get(finalEmail)) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    if (phoneNorm && db.prepare('SELECT 1 FROM users WHERE phone = ?').get(phoneNorm)) {
      return res.status(409).json({ error: 'An account with this phone number already exists.' });
    }

    const uRes = db
      .prepare(
        `INSERT INTO users (
          auth_provider, email, phone, encrypted_contact, password_hash, dob, age_cohort,
          role, status, is_verified, age_verified_at, guardian_safeguard_ack, guardian_email,
          subscription_tier, super_likes_remaining, online_status, last_seen
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'user', 'active', 0, datetime('now'), ?, ?, 'free', 3, 1, datetime('now'))`
      )
      .run(
        ['email', 'phone', 'google', 'apple'].includes(provider) ? provider : 'email',
        finalEmail,
        phoneNorm,
        encryptField(finalEmail || phoneNorm || ''),
        password ? hashPassword(password) : null,
        dob,
        cohort,
        cohort === 'minor' ? 1 : 0,
        guardianEmail || null
      );

    const userId = Number(uRes.lastInsertRowid);
    // Fuzz coords slightly so even internal DB never stores exact home pin
    const jitter = () => (Math.random() - 0.5) * 0.08;
    db.prepare(
      `INSERT INTO profiles (
        user_id, username, display_name, gender, preferred_genders, country, country_code, city,
        approx_lat, approx_lon, bio, interests, languages, relationship_intent,
        age_min, age_max, hide_city_minor
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      cleanUsername,
      String(displayName || 'New Explorer').slice(0, 40),
      gender,
      JSON.stringify(Array.isArray(preferredGenders) ? preferredGenders : ['everyone']),
      cityInfo[2] || country,
      cityInfo[3] || 'GL',
      city,
      cityInfo[0] + jitter(),
      cityInfo[1] + jitter(),
      modBio.sanitized,
      JSON.stringify(Array.isArray(interests) ? interests.slice(0, 12) : []),
      JSON.stringify(Array.isArray(languages) ? languages.slice(0, 8) : ['English']),
      relationshipIntent,
      cohort === 'minor' ? 16 : 18,
      cohort === 'minor' ? 17 : 50,
      cohort === 'minor' ? 1 : 0
    );

    const starterAvatar = cohort === 'minor' ? '/images/youth_noah.svg' : '/images/card_lisbon.svg';
    db.prepare(`INSERT INTO photos (user_id, url, caption, sort_order, is_primary) VALUES (?, ?, ?, 0, 1)`).run(
      userId,
      starterAvatar,
      'Profile starter'
    );

    const token = signToken({ sub: userId, role: 'user', cohort });
    setAuthCookie(res, token);
    const me = getUserBundle(userId, { id: userId, approx_lat: cityInfo[0], approx_lon: cityInfo[1] });
    res.status(201).json({ token, user: me, ageCohortNote: cohort === 'minor' ? '16–17 Protected Experience Enabled' : '18+ Global Experience Enabled' });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Registration failed' });
  }
});

app.post('/api/auth/login', rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'login' }), (req, res) => {
  const { identifier, email, password, demoProvider } = req.body || {};

  // Seamless quick sign-in for federated demo button testing
  if (demoProvider === 'google' || demoProvider === 'apple') {
    const demoUser = db.prepare(`SELECT * FROM users WHERE email = 'demo@orbit.app'`).get();
    if (demoUser) {
      const token = signToken({ sub: demoUser.id, role: demoUser.role, cohort: demoUser.age_cohort });
      setAuthCookie(res, token);
      const profile = db.prepare(`SELECT approx_lat, approx_lon FROM profiles WHERE user_id = ?`).get(demoUser.id);
      return res.json({ token, user: getUserBundle(demoUser.id, { id: demoUser.id, ...profile }) });
    }
  }

  const lookup = String(identifier || email || '').trim().toLowerCase();
  if (!lookup || !password) return res.status(400).json({ error: 'Credentials required.' });

  const user = db.prepare(`SELECT * FROM users WHERE LOWER(email) = ? OR phone = ?`).get(lookup, lookup);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email/phone or password.' });
  }
  if (user.status !== 'active') {
    return res.status(403).json({ error: `Your account has been ${user.status}.` });
  }

  db.prepare(`UPDATE users SET online_status = 1, last_seen = datetime('now') WHERE id = ?`).run(user.id);
  const token = signToken({ sub: user.id, role: user.role, cohort: user.age_cohort });
  setAuthCookie(res, token);
  const profile = db.prepare(`SELECT approx_lat, approx_lon FROM profiles WHERE user_id = ?`).get(user.id);
  res.json({ token, user: getUserBundle(user.id, { id: user.id, ...profile }) });
});

app.post('/api/auth/logout', (req, res) => {
  const payload = verifyToken(getTokenFromReq(req));
  if (payload?.sub) {
    db.prepare(`UPDATE users SET online_status = 0, last_seen = datetime('now') WHERE id = ?`).run(payload.sub);
    broadcastPresence(payload.sub, false);
  }
  clearAuthCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const user = getUserBundle(req.user.id, req.user);
  const unreadMessages = db
    .prepare(
      `SELECT COUNT(*) as c FROM messages msg
       JOIN matches m ON m.id = msg.match_id
       WHERE m.status = 'active' AND (m.user_a = ? OR m.user_b = ?)
         AND msg.sender_id != ? AND msg.is_read = 0`
    )
    .get(req.user.id, req.user.id, req.user.id).c;

  const likesReceivedCount = db
    .prepare(
      `SELECT COUNT(*) as c FROM swipes s
       JOIN users u ON u.id = s.swiper_id
       WHERE s.target_id = ? AND s.action IN ('like', 'superlike')
         AND u.age_cohort = ? AND u.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM swipes me WHERE me.swiper_id = ? AND me.target_id = s.swiper_id)`
    )
    .get(req.user.id, req.user.age_cohort, req.user.id).c;

  const notifications = db
    .prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 15`)
    .all(req.user.id)
    .map(n => ({ ...n, data: safeJsonParse(n.data_json, {}) }));

  res.json({ user, unreadMessages, likesReceivedCount, notifications });
});

// ---------- PROFILE & PHOTOS ----------
app.put('/api/profile', requireAuth, (req, res) => {
  const b = req.body || {};
  const modBio = b.bio !== undefined ? moderateText(b.bio, req.user.age_cohort) : { allowed: true };
  if (!modBio.allowed) return res.status(400).json({ error: modBio.reason });

  const current = db.prepare(`SELECT * FROM profiles WHERE user_id = ?`).get(req.user.id);
  const rawCity = b.city !== undefined ? String(b.city).trim() : current.city;
  const city = rawCity || current.city;
  const matchedCityKey = Object.keys(CITY_COORDS).find(k => k.toLowerCase() === city.toLowerCase());
  const coords = matchedCityKey ? CITY_COORDS[matchedCityKey] : null;
  const rawCountry = b.country !== undefined ? String(b.country).trim() : '';
  const country = rawCountry || (coords ? coords[2] : current.country);
  const countryCode = coords
    ? coords[3]
    : rawCountry && rawCountry !== current.country
      ? 'GL'
      : current.country_code;

  // Minors cannot widen age range into 18+
  const safeAgeMin = req.user.age_cohort === 'minor' ? 16 : Math.max(18, Number(b.ageMin ?? current.age_min));
  const safeAgeMax = req.user.age_cohort === 'minor' ? 17 : Math.min(99, Math.max(safeAgeMin, Number(b.ageMax ?? current.age_max)));

  db.prepare(
    `UPDATE profiles SET
      display_name = ?, gender = ?, preferred_genders = ?, country = ?, country_code = ?, city = ?,
      approx_lat = ?, approx_lon = ?, bio = ?, interests = ?, lifestyle = ?, languages = ?,
      relationship_intent = ?, max_distance_km = ?, global_discovery = ?, age_min = ?, age_max = ?,
      hide_city_minor = ?, updated_at = datetime('now')
     WHERE user_id = ?`
  ).run(
    String(b.displayName ?? current.display_name).slice(0, 40),
    b.gender ?? current.gender,
    JSON.stringify(b.preferredGenders ?? safeJsonParse(current.preferred_genders, ['everyone'])),
    country,
    countryCode,
    city,
    coords ? coords[0] : current.approx_lat,
    coords ? coords[1] : current.approx_lon,
    b.bio !== undefined ? modBio.sanitized : current.bio,
    JSON.stringify(b.interests ?? safeJsonParse(current.interests, [])),
    JSON.stringify(b.lifestyle ?? safeJsonParse(current.lifestyle, {})),
    JSON.stringify(b.languages ?? safeJsonParse(current.languages, ['English'])),
    b.relationshipIntent ?? current.relationship_intent,
    Number(b.maxDistanceKm ?? current.max_distance_km),
    b.globalDiscovery !== undefined ? (b.globalDiscovery ? 1 : 0) : current.global_discovery,
    safeAgeMin,
    safeAgeMax,
    req.user.age_cohort === 'minor' ? (b.hideCityMinor === false ? 0 : 1) : 0,
    req.user.id
  );

  if (b.themePreference && ['light', 'dark'].includes(b.themePreference)) {
    db.prepare(`UPDATE users SET theme_preference = ? WHERE id = ?`).run(b.themePreference, req.user.id);
  }
  res.json({ user: getUserBundle(req.user.id, req.user) });
});

app.post('/api/profile/photos', requireAuth, uploadImage.single('photo'), (req, res) => {
  const count = db.prepare(`SELECT COUNT(*) as c FROM photos WHERE user_id = ?`).get(req.user.id).c;
  if (count >= 5) return res.status(400).json({ error: 'Maximum of 5 profile photos allowed.' });
  if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
    return res.status(400).json({ error: 'Image file required.' });
  }

  const url = saveMediaBlob(req.file);
  const isPrimary = count === 0 ? 1 : 0;
  const r = db
    .prepare(
      `INSERT INTO photos (user_id, url, caption, sort_order, is_primary, moderation_status)
       VALUES (?, ?, ?, ?, ?, 'approved')`
    )
    .run(req.user.id, url, String(req.body.caption || '').slice(0, 80), count, isPrimary);
  res.status(201).json({
    photo: { id: Number(r.lastInsertRowid), url, sort_order: count, is_primary: isPrimary, moderation_status: 'approved' },
    user: getUserBundle(req.user.id, req.user),
  });
});

app.delete('/api/profile/photos/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const p = db.prepare(`SELECT * FROM photos WHERE id = ? AND user_id = ?`).get(id, req.user.id);
  if (!p) return res.status(404).json({ error: 'Photo not found.' });
  db.prepare(`DELETE FROM photos WHERE id = ?`).run(id);
  const rem = db.prepare(`SELECT id FROM photos WHERE user_id = ? ORDER BY sort_order ASC, id ASC`).all(req.user.id);
  rem.forEach((row, i) => {
    db.prepare(`UPDATE photos SET sort_order = ?, is_primary = ? WHERE id = ?`).run(i, i === 0 ? 1 : 0, row.id);
  });
  res.json({ user: getUserBundle(req.user.id, req.user) });
});

app.put('/api/profile/photos/:id/primary', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const rem = db.prepare(`SELECT id FROM photos WHERE user_id = ? ORDER BY sort_order ASC, id ASC`).all(req.user.id);
  if (!rem.some(r => r.id === id)) return res.status(404).json({ error: 'Photo not found.' });
  const ordered = [id, ...rem.filter(r => r.id !== id).map(r => r.id)];
  ordered.forEach((pid, i) => {
    db.prepare(`UPDATE photos SET sort_order = ?, is_primary = ? WHERE id = ?`).run(i, i === 0 ? 1 : 0, pid);
  });
  res.json({ user: getUserBundle(req.user.id, req.user) });
});

app.post('/api/profile/verify', requireAuth, (req, res) => {
  const existing = db
    .prepare(`SELECT id FROM verification_requests WHERE user_id = ? AND status = 'pending'`)
    .get(req.user.id);
  if (existing) return res.json({ status: 'pending', message: 'Verification request already under review.' });

  const method = req.user.age_cohort === 'minor' ? 'guardian_check' : 'selfie_pose';
  db.prepare(`INSERT INTO verification_requests (user_id, method, note, status) VALUES (?, ?, ?, 'pending')`).run(
    req.user.id,
    method,
    String(req.body.note || 'User requested verified profile badge.').slice(0, 200)
  );
  res.status(201).json({ status: 'pending', message: 'Verification submitted! An admin will review it shortly.' });
});

app.post('/api/profile/boost', requireAuth, (req, res) => {
  const until = new Date(Date.now() + 30 * 60_000).toISOString();
  db.prepare(`UPDATE users SET boost_until = ? WHERE id = ?`).run(until, req.user.id);
  res.json({ boostedUntil: until, user: getUserBundle(req.user.id, req.user) });
});

// ---------- GDPR PRIVACY EXPORT & DELETION ----------
app.get('/api/privacy/export', requireAuth, (req, res) => {
  const userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user.id);
  const profile = db.prepare(`SELECT * FROM profiles WHERE user_id = ?`).get(req.user.id);
  const photos = db.prepare(`SELECT id, url, caption, created_at FROM photos WHERE user_id = ?`).all(req.user.id);
  const swipes = db.prepare(`SELECT target_id, action, created_at FROM swipes WHERE swiper_id = ?`).all(req.user.id);
  const matches = db.prepare(`SELECT * FROM matches WHERE user_a = ? OR user_b = ?`).all(req.user.id, req.user.id);
  const messages = db.prepare(`SELECT match_id, type, body, created_at FROM messages WHERE sender_id = ?`).all(req.user.id);
  res.json({
    exportedAt: new Date().toISOString(),
    gdprNotice: 'Orbit personal data archive — precise GPS coordinates are never stored or shared.',
    account: {
      id: userRow.id,
      email: userRow.email,
      phone: userRow.phone,
      decryptedContact: decryptField(userRow.encrypted_contact),
      authProvider: userRow.auth_provider,
      ageCohort: userRow.age_cohort,
      subscriptionTier: userRow.subscription_tier,
      createdAt: userRow.created_at,
    },
    profile: { ...profile, approx_lat: undefined, approx_lon: undefined },
    photos,
    swipes,
    matches,
    messages,
  });
});

app.delete('/api/privacy/account', requireAuth, (req, res) => {
  db.prepare(`DELETE FROM users WHERE id = ?`).run(req.user.id);
  clearAuthCookie(res);
  res.json({ deleted: true });
});

// ---------- DISCOVERY, SWIPES & LIKES ----------
app.get('/api/discover', requireAuth, (req, res) => {
  const { country = '', city = '', language = '', interest = '', maxDistance = '', verifiedOnly = '', global = 'true' } = req.query;

  // HARD SERVER-SIDE AGE COHORT ISOLATION: minors (16-17) ONLY see minors, adults (18+) ONLY see adults!
  const candidates = db
    .prepare(
      `SELECT u.id
       FROM users u
       JOIN profiles p ON p.user_id = u.id
       WHERE u.id != ?
         AND u.role = 'user'
         AND u.status = 'active'
         AND u.age_cohort = ?
         AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.swiper_id = ? AND s.target_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?))
       ORDER BY (CASE WHEN u.boost_until > datetime('now') THEN 1 ELSE 0 END) DESC, u.is_verified DESC, u.online_status DESC, u.id ASC`
    )
    .all(req.user.id, req.user.age_cohort, req.user.id, req.user.id, req.user.id);

  let profiles = candidates.map(c => getUserBundle(c.id, req.user)).filter(Boolean);

  if (country) profiles = profiles.filter(p => p.country.toLowerCase().includes(String(country).toLowerCase()));
  if (city) profiles = profiles.filter(p => p.city.toLowerCase().includes(String(city).toLowerCase()));
  if (language) {
    profiles = profiles.filter(p => p.languages.some(l => l.toLowerCase() === String(language).toLowerCase()));
  }
  if (interest) {
    profiles = profiles.filter(p => p.interests.some(i => i.toLowerCase().includes(String(interest).toLowerCase())));
  }
  if (verifiedOnly === 'true') profiles = profiles.filter(p => p.isVerified);
  if (global === 'false' && maxDistance) {
    const maxKm = Number(maxDistance);
    profiles = profiles.filter(p => p.approxDistanceKm === null || p.approxDistanceKm <= maxKm);
  }

  // Provide filter options across same cohort only
  const filterMeta = db
    .prepare(
      `SELECT DISTINCT p.country, p.city, p.languages, p.interests
       FROM profiles p JOIN users u ON u.id = p.user_id
       WHERE u.age_cohort = ? AND u.role = 'user' AND u.status = 'active'`
    )
    .all(req.user.age_cohort);

  const countries = [...new Set(filterMeta.map(r => r.country))].sort();
  const cities = [...new Set(filterMeta.map(r => r.city))].sort();
  const languages = [...new Set(filterMeta.flatMap(r => safeJsonParse(r.languages, [])))].sort();
  const interests = [...new Set(filterMeta.flatMap(r => safeJsonParse(r.interests, [])))].sort();

  res.json({
    cohort: req.user.age_cohort,
    profiles,
    filters: { countries, cities, languages, interests },
  });
});

app.post('/api/swipe', requireAuth, rateLimit({ windowMs: 60_000, max: 60, keyPrefix: 'swipe' }), (req, res) => {
  const targetId = Number(req.body?.targetId);
  const action = req.body?.action;
  if (!targetId || !['like', 'skip', 'superlike'].includes(action)) {
    return res.status(400).json({ error: 'Invalid swipe request.' });
  }

  // Verify cohort safety isolation on EVERY swipe
  const target = db.prepare(`SELECT id, age_cohort, status FROM users WHERE id = ?`).get(targetId);
  if (!target || target.status !== 'active') return res.status(404).json({ error: 'Profile unavailable.' });
  if (target.age_cohort !== req.user.age_cohort) {
    return res.status(403).json({ error: 'Age safety policy prohibits cross-cohort interactions.' });
  }
  if (isBlocked(req.user.id, targetId)) return res.status(403).json({ error: 'Interaction blocked.' });

  // Unlimited likes & superlikes for all users (no paywall)

  db.prepare(
    `INSERT INTO swipes (swiper_id, target_id, action, created_at) VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(swiper_id, target_id) DO UPDATE SET action = excluded.action, created_at = datetime('now')`
  ).run(req.user.id, targetId, action);

  let matched = false;
  let matchRecord = null;
  if (action === 'like' || action === 'superlike') {
    const reciprocal = db
      .prepare(`SELECT action FROM swipes WHERE swiper_id = ? AND target_id = ? AND action IN ('like', 'superlike')`)
      .get(targetId, req.user.id);

    if (reciprocal) {
      matched = true;
      const [ua, ub] = req.user.id < targetId ? [req.user.id, targetId] : [targetId, req.user.id];
      const isSuper = action === 'superlike' || reciprocal.action === 'superlike' ? 1 : 0;
      db.prepare(
        `INSERT INTO matches (user_a, user_b, is_super, status, matched_at) VALUES (?, ?, ?, 'active', datetime('now'))
         ON CONFLICT(user_a, user_b) DO UPDATE SET status = 'active', is_super = MAX(is_super, excluded.is_super)`
      ).run(ua, ub, isSuper);
      const mRow = db.prepare(`SELECT id FROM matches WHERE user_a = ? AND user_b = ?`).get(ua, ub);
      const partner = getUserBundle(targetId, req.user);
      matchRecord = { matchId: mRow.id, isSuper: Boolean(isSuper), partner };

      db.prepare(`INSERT INTO notifications (user_id, type, title, body, data_json) VALUES (?, 'match', ?, ?, ?)`).run(
        targetId,
        "It's a Match!",
        `You and ${req.user.display_name} liked each other!`,
        JSON.stringify({ matchId: mRow.id })
      );
      sendToUser(targetId, { type: 'new_match', matchId: mRow.id, partner: getUserBundle(req.user.id) });
    } else if (action === 'superlike') {
      db.prepare(`INSERT INTO notifications (user_id, type, title, body, data_json) VALUES (?, 'superlike', ?, ?, ?)`).run(
        targetId,
        'You received a Super Like!',
        `${req.user.display_name} wants to stand out to you.`,
        JSON.stringify({ userId: req.user.id })
      );
    }
  }

  const updated = db.prepare(`SELECT super_likes_remaining FROM users WHERE id = ?`).get(req.user.id);
  res.json({ ok: true, action, matched, match: matchRecord, superLikesRemaining: updated.super_likes_remaining });
});

app.post('/api/swipe/undo', requireAuth, (req, res) => {
  const last = db
    .prepare(`SELECT * FROM swipes WHERE swiper_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`)
    .get(req.user.id);
  if (!last) return res.status(404).json({ error: 'No recent swipe to undo.' });

  db.prepare(`DELETE FROM swipes WHERE id = ?`).run(last.id);
  const [ua, ub] = req.user.id < last.target_id ? [req.user.id, last.target_id] : [last.target_id, req.user.id];
  db.prepare(`UPDATE matches SET status = 'unmatched' WHERE user_a = ? AND user_b = ?`).run(ua, ub);

  res.json({ ok: true, restoredProfile: getUserBundle(last.target_id, req.user) });
});

app.get('/api/likes', requireAuth, (req, res) => {
  const incoming = db
    .prepare(
      `SELECT s.swiper_id, s.action, s.created_at
       FROM swipes s JOIN users u ON u.id = s.swiper_id
       WHERE s.target_id = ? AND s.action IN ('like', 'superlike')
         AND u.age_cohort = ? AND u.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM swipes me WHERE me.swiper_id = ? AND me.target_id = s.swiper_id)
         AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = ? AND b.blocked_id = s.swiper_id) OR (b.blocker_id = s.swiper_id AND b.blocked_id = ?))
       ORDER BY (CASE WHEN s.action = 'superlike' THEN 1 ELSE 0 END) DESC, s.created_at DESC`
    )
    .all(req.user.id, req.user.age_cohort, req.user.id, req.user.id, req.user.id);

  const likesReceived = incoming.map(row => {
    const profile = getUserBundle(row.swiper_id, req.user);
    return { ...profile, likeAction: row.action, likedAt: row.created_at, locked: false };
  });

  const sent = db
    .prepare(
      `SELECT s.target_id, s.action, s.created_at FROM swipes s
       JOIN users u ON u.id = s.target_id
       WHERE s.swiper_id = ? AND s.action IN ('like', 'superlike') AND u.age_cohort = ? AND u.status = 'active'
       ORDER BY s.created_at DESC LIMIT 20`
    )
    .all(req.user.id, req.user.age_cohort)
    .map(r => ({ ...getUserBundle(r.target_id, req.user), likeAction: r.action, likedAt: r.created_at }));

  res.json({ isPremium: true, likesReceived, likesSent: sent, totalReceived: incoming.length });
});

app.post('/api/likes/:userId/skip', requireAuth, (req, res) => {
  const targetId = Number(req.params.userId);
  if (!targetId || targetId === req.user.id) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  const target = db.prepare(`SELECT id, age_cohort, status FROM users WHERE id = ?`).get(targetId);
  if (!target || target.status !== 'active') {
    return res.status(404).json({ error: 'Profile unavailable.' });
  }
  if (target.age_cohort !== req.user.age_cohort) {
    return res.status(403).json({ error: 'Age safety policy prohibits cross-cohort interactions.' });
  }
  db.prepare(
    `INSERT INTO swipes (swiper_id, target_id, action, created_at) VALUES (?, ?, 'skip', datetime('now'))
     ON CONFLICT(swiper_id, target_id) DO UPDATE SET action = 'skip', created_at = datetime('now')`
  ).run(req.user.id, targetId);
  res.json({ ok: true, skippedUserId: targetId });
});

// ---------- MATCHES & MESSAGING ----------
app.get('/api/matches', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT * FROM matches WHERE status = 'active' AND (user_a = ? OR user_b = ?)
       ORDER BY COALESCE((SELECT MAX(id) FROM messages WHERE match_id = matches.id), 0) DESC, matches.matched_at DESC`
    )
    .all(req.user.id, req.user.id);

  const matches = rows
    .map(m => {
      const peerId = m.user_a === req.user.id ? m.user_b : m.user_a;
      const peerRow = db.prepare(`SELECT age_cohort, status FROM users WHERE id = ?`).get(peerId);
      if (!peerRow || peerRow.status !== 'active' || peerRow.age_cohort !== req.user.age_cohort) return null;
      if (isBlocked(req.user.id, peerId)) return null;

      const lastMsg = db
        .prepare(`SELECT * FROM messages WHERE match_id = ? ORDER BY id DESC LIMIT 1`)
        .get(m.id);
      const unread = db
        .prepare(`SELECT COUNT(*) as c FROM messages WHERE match_id = ? AND sender_id != ? AND is_read = 0`)
        .get(m.id, req.user.id).c;

      return {
        id: m.id,
        isSuper: Boolean(m.is_super),
        matchedAt: m.matched_at,
        partner: getUserBundle(peerId, req.user),
        lastMessage: lastMsg || null,
        unreadCount: unread,
      };
    })
    .filter(Boolean);

  res.json({ matches });
});

function verifyMatchAccess(matchId, user) {
  const m = db.prepare(`SELECT * FROM matches WHERE id = ? AND status = 'active'`).get(matchId);
  if (!m) return null;
  if (m.user_a !== user.id && m.user_b !== user.id) return null;
  const peerId = m.user_a === user.id ? m.user_b : m.user_a;
  const peer = db.prepare(`SELECT age_cohort, status FROM users WHERE id = ?`).get(peerId);
  if (!peer || peer.age_cohort !== user.age_cohort || isBlocked(user.id, peerId)) return null;
  return { match: m, peerId };
}

app.get('/api/matches/:matchId/messages', requireAuth, (req, res) => {
  const access = verifyMatchAccess(Number(req.params.matchId), req.user);
  if (!access) return res.status(404).json({ error: 'Match conversation not found.' });

  const messages = db
    .prepare(`SELECT * FROM messages WHERE match_id = ? AND moderation_status != 'blocked' ORDER BY id ASC LIMIT 200`)
    .all(access.match.id);
  res.json({ messages, partner: getUserBundle(access.peerId, req.user) });
});

app.post('/api/matches/:matchId/messages', requireAuth, (req, res) => {
  const access = verifyMatchAccess(Number(req.params.matchId), req.user);
  if (!access) return res.status(404).json({ error: 'Match conversation not found.' });

  const body = String(req.body?.body || '').trim();
  if (!body) return res.status(400).json({ error: 'Message text is required.' });

  const mod = moderateText(body, req.user.age_cohort);
  if (!mod.allowed) {
    db.prepare(`UPDATE users SET risk_score = MIN(100, risk_score + 15) WHERE id = ?`).run(req.user.id);
    return res.status(400).json({ error: mod.reason });
  }
  if (mod.status === 'flagged') {
    db.prepare(`UPDATE users SET risk_score = MIN(100, risk_score + 10) WHERE id = ?`).run(req.user.id);
  }

  const r = db
    .prepare(
      `INSERT INTO messages (match_id, sender_id, type, body, moderation_status, is_read)
       VALUES (?, ?, 'text', ?, ?, 0)`
    )
    .run(access.match.id, req.user.id, mod.sanitized, mod.status);

  const message = db.prepare(`SELECT * FROM messages WHERE id = ?`).get(Number(r.lastInsertRowid));
  sendToUser(access.peerId, { type: 'new_message', matchId: access.match.id, message });
  res.status(201).json({ message, moderationWarning: mod.reason });
});

app.post('/api/matches/:matchId/image', requireAuth, uploadImage.single('image'), (req, res) => {
  const access = verifyMatchAccess(Number(req.params.matchId), req.user);
  if (!access) return res.status(404).json({ error: 'Match conversation not found.' });
  if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
    return res.status(400).json({ error: 'Image file required.' });
  }

  const url = saveMediaBlob(req.file);
  const r = db
    .prepare(
      `INSERT INTO messages (match_id, sender_id, type, body, media_url, moderation_status, is_read)
       VALUES (?, ?, 'image', 'Shared a photo', ?, 'clean', 0)`
    )
    .run(access.match.id, req.user.id, url);
  const message = db.prepare(`SELECT * FROM messages WHERE id = ?`).get(Number(r.lastInsertRowid));
  sendToUser(access.peerId, { type: 'new_message', matchId: access.match.id, message });
  res.status(201).json({ message });
});

app.post('/api/matches/:matchId/voice', requireAuth, uploadAudio.single('audio'), (req, res) => {
  const access = verifyMatchAccess(Number(req.params.matchId), req.user);
  if (!access) return res.status(404).json({ error: 'Match conversation not found.' });
  if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
    return res.status(400).json({ error: 'Audio file required (non-empty).' });
  }

  const url = saveMediaBlob(req.file);
  const duration = Math.max(1, Math.min(300, Math.round(Number(req.body?.durationSec || 1))));
  const r = db
    .prepare(
      `INSERT INTO messages (match_id, sender_id, type, body, media_url, duration_sec, moderation_status, is_read)
       VALUES (?, ?, 'voice', 'Voice message', ?, ?, 'clean', 0)`
    )
    .run(access.match.id, req.user.id, url, duration);
  const message = db.prepare(`SELECT * FROM messages WHERE id = ?`).get(Number(r.lastInsertRowid));
  sendToUser(access.peerId, { type: 'new_message', matchId: access.match.id, message });
  res.status(201).json({ message });
});

app.post('/api/matches/:matchId/read', requireAuth, (req, res) => {
  const access = verifyMatchAccess(Number(req.params.matchId), req.user);
  if (!access) return res.status(404).json({ error: 'Match not found.' });
  db.prepare(`UPDATE messages SET is_read = 1 WHERE match_id = ? AND sender_id != ?`).run(access.match.id, req.user.id);
  sendToUser(access.peerId, { type: 'messages_read', matchId: access.match.id, readerId: req.user.id });
  res.json({ ok: true });
});

app.post('/api/matches/:matchId/unmatch', requireAuth, (req, res) => {
  const access = verifyMatchAccess(Number(req.params.matchId), req.user);
  if (!access) return res.status(404).json({ error: 'Match not found.' });
  db.prepare(`UPDATE matches SET status = 'unmatched' WHERE id = ?`).run(access.match.id);
  sendToUser(access.peerId, { type: 'unmatched', matchId: access.match.id });
  res.json({ ok: true });
});

// ---------- SAFETY: BLOCK & REPORT ----------
app.post('/api/safety/block', requireAuth, (req, res) => {
  const targetId = Number(req.body?.targetUserId);
  if (!targetId || targetId === req.user.id) return res.status(400).json({ error: 'Invalid user.' });
  db.prepare(`INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?, ?)`).run(req.user.id, targetId);
  const [ua, ub] = req.user.id < targetId ? [req.user.id, targetId] : [targetId, req.user.id];
  db.prepare(`UPDATE matches SET status = 'unmatched' WHERE user_a = ? AND user_b = ?`).run(ua, ub);
  res.json({ ok: true, blocked: true });
});

app.post('/api/safety/report', requireAuth, (req, res) => {
  const { targetUserId, source = 'profile', reason = 'Inappropriate behavior', details = '', videoRoomId = '' } = req.body || {};
  const tid = Number(targetUserId);
  if (!tid) return res.status(400).json({ error: 'Reported user ID required.' });

  const r = db
    .prepare(`INSERT INTO reports (reporter_id, reported_user_id, source, reason, details, status) VALUES (?, ?, ?, ?, ?, 'open')`)
    .run(req.user.id, tid, ['profile', 'chat', 'video'].includes(source) ? source : 'profile', String(reason).slice(0, 120), String(details).slice(0, 600));

  db.prepare(`UPDATE users SET risk_score = MIN(100, risk_score + 20) WHERE id = ?`).run(tid);
  if (videoRoomId) {
    db.prepare(`UPDATE video_sessions SET flagged = 1, flag_reason = ? WHERE room_id = ?`).run(
      String(reason).slice(0, 150),
      videoRoomId
    );
  }
  res.status(201).json({ ok: true, reportId: Number(r.lastInsertRowid), message: 'Report submitted to Orbit Trust & Safety.' });
});

// ---------- SUBSCRIPTIONS ----------
app.post('/api/subscription/upgrade', requireAuth, (req, res) => {
  const plan = req.body?.plan === 'yearly' ? 'premium_yearly' : 'premium_monthly';
  const amountCents = plan === 'premium_yearly' ? 11999 : 1499;
  const days = plan === 'premium_yearly' ? 365 : 30;
  const expiresAt = new Date(Date.now() + days * 864e5).toISOString();

  db.prepare(
    `UPDATE users SET subscription_tier = 'premium', subscription_expires_at = ?, super_likes_remaining = MAX(super_likes_remaining, 10) WHERE id = ?`
  ).run(expiresAt, req.user.id);
  db.prepare(`INSERT INTO subscriptions (user_id, plan, amount_cents, currency, status, expires_at) VALUES (?, ?, ?, 'USD', 'active', ?)`).run(
    req.user.id,
    plan,
    amountCents,
    expiresAt
  );
  res.json({ ok: true, plan, expiresAt, user: getUserBundle(req.user.id, req.user) });
});

app.post('/api/subscription/cancel', requireAuth, (req, res) => {
  db.prepare(`UPDATE users SET subscription_tier = 'free', subscription_expires_at = NULL WHERE id = ?`).run(req.user.id);
  db.prepare(`UPDATE subscriptions SET status = 'canceled' WHERE user_id = ? AND status = 'active'`).run(req.user.id);
  res.json({ ok: true, user: getUserBundle(req.user.id, req.user) });
});

// ---------- LIVE VIDEO COHORT PREVIEW ENDPOINT ----------
// Returns a safe, same-cohort preview peer when no second real WebRTC browser tab is queued
app.get('/api/video/preview-peer', requireAuth, (req, res) => {
  const { country = '', language = '', excludeId = '', targetUserId = '' } = req.query;

  let peer = null;
  if (targetUserId) {
    const tid = Number(targetUserId);
    if (!tid || tid === req.user.id) {
      return res.status(400).json({ error: 'Invalid targetUserId.' });
    }
    const targetRow = db
      .prepare(`SELECT id, age_cohort, status FROM users WHERE id = ? AND role = 'user'`)
      .get(tid);
    if (!targetRow || targetRow.status !== 'active') {
      return res.status(404).json({ error: 'Target peer unavailable.' });
    }
    if (targetRow.age_cohort !== req.user.age_cohort) {
      return res.status(403).json({ error: 'Age safety policy prohibits cross-cohort video calls.' });
    }
    if (isBlocked(req.user.id, tid)) {
      return res.status(403).json({ error: 'Interaction blocked.' });
    }
    peer = getUserBundle(tid, req.user);
  } else {
    const rows = db
      .prepare(
        `SELECT u.id FROM users u
         JOIN profiles p ON p.user_id = u.id
         WHERE u.id != ? AND u.role = 'user' AND u.status = 'active' AND u.age_cohort = ?
           AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?))`
      )
      .all(req.user.id, req.user.age_cohort, req.user.id, req.user.id);

    let pool = rows.map(r => getUserBundle(r.id, req.user)).filter(Boolean);
    if (country && country !== 'Global') {
      const filtered = pool.filter(p => p.country.toLowerCase() === String(country).toLowerCase());
      if (filtered.length) pool = filtered;
    }
    if (language && language !== 'Any') {
      const filtered = pool.filter(p => p.languages.some(l => l.toLowerCase() === String(language).toLowerCase()));
      if (filtered.length) pool = filtered;
    }
    if (excludeId && pool.length > 1) pool = pool.filter(p => p.id !== Number(excludeId));

    peer = pool[Math.floor(Math.random() * pool.length)] || null;
  }

  if (!peer) return res.status(404).json({ error: 'No eligible cohort peers available.' });

  const roomId = `sim_${crypto.randomBytes(6).toString('hex')}`;
  const s = db
    .prepare(
      `INSERT INTO video_sessions (room_id, user_a, user_b, cohort, country_filter, language_filter, is_simulated, status)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'active')`
    )
    .run(roomId, req.user.id, peer.id, req.user.age_cohort, String(country || 'Global'), String(language || 'Any'));

  // Minimal public card prior to mutual consent
  res.json({
    sessionId: Number(s.lastInsertRowid),
    roomId,
    isLivePeer: false,
    cohort: req.user.age_cohort,
    peerMinimal: {
      id: peer.id,
      firstName: peer.displayName.split(' ')[0],
      country: peer.country,
      countryCode: peer.countryCode,
      languages: peer.languages,
      isVerified: peer.isVerified,
      avatar: peer.photos[0]?.url,
    },
    peerFull: peer,
  });
});

app.post('/api/video/moderate-message', requireAuth, (req, res) => {
  const { sessionId, body } = req.body || {};
  const text = String(body || '').trim();
  if (!text) return res.status(400).json({ allowed: false, reason: 'Message cannot be empty.' });

  const mod = moderateText(text, req.user.age_cohort);
  if (sessionId) {
    const sid = Number(sessionId);
    const sessionExists =
      Number.isFinite(sid) && sid > 0 ? db.prepare(`SELECT id FROM video_sessions WHERE id = ?`).get(sid) : null;
    if (sessionExists) {
      db.prepare(`INSERT INTO video_messages (session_id, sender_id, body, moderation_status) VALUES (?, ?, ?, ?)`).run(
        sid,
        req.user.id,
        mod.allowed ? mod.sanitized : '[blocked by safety filter]',
        mod.status
      );
      if (mod.status !== 'clean') {
        db.prepare(`UPDATE video_sessions SET flagged = 1, flag_reason = ? WHERE id = ?`).run(
          mod.reason || 'Flagged chat message',
          sid
        );
      }
    }
  }
  if (!mod.allowed) return res.status(400).json({ allowed: false, reason: mod.reason });
  res.json({ allowed: true, body: mod.sanitized, warning: mod.reason });
});

app.post('/api/video/session/:roomId/end', requireAuth, (req, res) => {
  db.prepare(`UPDATE video_sessions SET status = 'ended', ended_at = datetime('now') WHERE room_id = ?`).run(req.params.roomId);
  res.json({ ok: true });
});

// ---------- ADMIN DASHBOARD ROUTES ----------
app.get('/api/admin/overview', requireAdmin, (req, res) => {
  const totalUsers = db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'user'`).get().c;
  const adultUsers = db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'user' AND age_cohort = 'adult'`).get().c;
  const minorUsers = db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'user' AND age_cohort = 'minor'`).get().c;
  const activeMatches = db.prepare(`SELECT COUNT(*) as c FROM matches WHERE status = 'active'`).get().c;
  const totalMessages = db.prepare(`SELECT COUNT(*) as c FROM messages`).get().c;
  const premiumUsers = db.prepare(`SELECT COUNT(*) as c FROM users WHERE subscription_tier = 'premium' AND role = 'user'`).get().c;
  const openReports = db.prepare(`SELECT COUNT(*) as c FROM reports WHERE status IN ('open', 'reviewing')`).get().c;
  const pendingVerifications = db.prepare(`SELECT COUNT(*) as c FROM verification_requests WHERE status = 'pending'`).get().c;
  const suspiciousCount = db.prepare(`SELECT COUNT(*) as c FROM users WHERE risk_score >= 40`).get().c;
  const flaggedVideos = db.prepare(`SELECT COUNT(*) as c FROM video_sessions WHERE flagged = 1`).get().c;
  const revenueCents = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) as s FROM subscriptions WHERE status = 'active'`).get().s;

  const countryBreakdown = db
    .prepare(
      `SELECT p.country, COUNT(*) as count FROM profiles p
       JOIN users u ON u.id = p.user_id WHERE u.role = 'user'
       GROUP BY p.country ORDER BY count DESC LIMIT 8`
    )
    .all();

  res.json({
    metrics: {
      totalUsers,
      adultUsers,
      minorUsers,
      activeMatches,
      totalMessages,
      premiumUsers,
      openReports,
      pendingVerifications,
      suspiciousCount,
      flaggedVideos,
      liveVideoQueue: videoQueue.adult.length + videoQueue.minor.length,
      activeVideoRooms: activeRooms.size,
      revenueUsd: (revenueCents / 100).toFixed(2),
    },
    countryBreakdown,
  });
});

app.get('/api/admin/users', requireAdmin, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const cohort = req.query.cohort || '';
  const status = req.query.status || '';

  const rows = db
    .prepare(
      `SELECT u.id, u.email, u.auth_provider, u.age_cohort, u.dob, u.role, u.status, u.is_verified,
              u.subscription_tier, u.risk_score, u.online_status, u.created_at,
              p.username, p.display_name, p.country, p.city,
              (SELECT COUNT(*) FROM reports r WHERE r.reported_user_id = u.id) as report_count,
              (SELECT url FROM photos ph WHERE ph.user_id = u.id ORDER BY sort_order ASC LIMIT 1) as avatar
       FROM users u JOIN profiles p ON p.user_id = u.id
       ORDER BY u.risk_score DESC, u.id DESC`
    )
    .all()
    .map(u => ({ ...u, age: calculateAge(u.dob) }))
    .filter(u => {
      if (cohort && u.age_cohort !== cohort) return false;
      if (status && u.status !== status) return false;
      if (q && !`${u.display_name} ${u.username} ${u.email} ${u.country}`.toLowerCase().includes(q)) return false;
      return true;
    });
  res.json({ users: rows });
});

app.patch('/api/admin/users/:id/status', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body || {};
  if (!['active', 'suspended', 'banned'].includes(status)) return res.status(400).json({ error: 'Invalid status.' });
  db.prepare(`UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, id);
  logAudit(req.user.id, `user_status_${status}`, 'user', id);
  res.json({ ok: true });
});

app.patch('/api/admin/users/:id/subscription', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const tier = req.body?.tier === 'premium' ? 'premium' : 'free';
  db.prepare(`UPDATE users SET subscription_tier = ?, subscription_expires_at = ? WHERE id = ?`).run(
    tier,
    tier === 'premium' ? new Date(Date.now() + 30 * 864e5).toISOString() : null,
    id
  );
  logAudit(req.user.id, `subscription_set_${tier}`, 'user', id);
  res.json({ ok: true });
});

app.get('/api/admin/verifications', requireAdmin, (req, res) => {
  const rows = db
    .prepare(
      `SELECT v.*, p.display_name, p.username, p.country, u.age_cohort, u.dob,
              (SELECT url FROM photos ph WHERE ph.user_id = u.id ORDER BY sort_order ASC LIMIT 1) as avatar
       FROM verification_requests v
       JOIN users u ON u.id = v.user_id
       JOIN profiles p ON p.user_id = v.user_id
       ORDER BY (CASE WHEN v.status = 'pending' THEN 0 ELSE 1 END), v.created_at DESC`
    )
    .all()
    .map(r => ({ ...r, age: calculateAge(r.dob) }));
  res.json({ verifications: rows });
});

app.post('/api/admin/verifications/:id/review', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const decision = req.body?.decision === 'approved' ? 'approved' : 'rejected';
  const vr = db.prepare(`SELECT * FROM verification_requests WHERE id = ?`).get(id);
  if (!vr) return res.status(404).json({ error: 'Verification request not found.' });

  db.prepare(`UPDATE verification_requests SET status = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`).run(
    decision,
    req.user.id,
    id
  );
  db.prepare(`UPDATE users SET is_verified = ? WHERE id = ?`).run(decision === 'approved' ? 1 : 0, vr.user_id);
  logAudit(req.user.id, `verification_${decision}`, 'user', vr.user_id);
  res.json({ ok: true });
});

app.get('/api/admin/reports', requireAdmin, (req, res) => {
  const rows = db
    .prepare(
      `SELECT r.*, rp.display_name as reporter_name, tp.display_name as target_name,
              tu.age_cohort as target_cohort, tu.status as target_status, tu.risk_score as target_risk
       FROM reports r
       JOIN profiles rp ON rp.user_id = r.reporter_id
       JOIN profiles tp ON tp.user_id = r.reported_user_id
       JOIN users tu ON tu.id = r.reported_user_id
       ORDER BY (CASE WHEN r.status = 'open' THEN 0 WHEN r.status = 'reviewing' THEN 1 ELSE 2 END), r.created_at DESC`
    )
    .all();
  res.json({ reports: rows });
});

app.patch('/api/admin/reports/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const { status = 'resolved', adminNotes = '', banTarget = false } = req.body || {};
  const rep = db.prepare(`SELECT * FROM reports WHERE id = ?`).get(id);
  if (!rep) return res.status(404).json({ error: 'Report not found.' });

  db.prepare(`UPDATE reports SET status = ?, admin_notes = ?, resolved_at = datetime('now') WHERE id = ?`).run(
    status,
    String(adminNotes).slice(0, 300),
    id
  );
  if (banTarget) {
    db.prepare(`UPDATE users SET status = 'banned' WHERE id = ?`).run(rep.reported_user_id);
  }
  logAudit(req.user.id, `report_${status}`, 'report', id, { banTarget });
  res.json({ ok: true });
});

app.get('/api/admin/suspicious', requireAdmin, (req, res) => {
  const rows = db
    .prepare(
      `SELECT u.id, u.email, u.age_cohort, u.status, u.risk_score, p.display_name, p.username, p.country, p.bio,
              (SELECT COUNT(*) FROM reports r WHERE r.reported_user_id = u.id) as report_count
       FROM users u JOIN profiles p ON p.user_id = u.id
       WHERE u.risk_score >= 10
       ORDER BY u.risk_score DESC`
    )
    .all();
  res.json({ accounts: rows });
});

app.get('/api/admin/video-sessions', requireAdmin, (req, res) => {
  const rows = db
    .prepare(
      `SELECT vs.*, pa.display_name as user_a_name, pb.display_name as user_b_name
       FROM video_sessions vs
       JOIN profiles pa ON pa.user_id = vs.user_a
       LEFT JOIN profiles pb ON pb.user_id = vs.user_b
       ORDER BY vs.flagged DESC, vs.started_at DESC LIMIT 50`
    )
    .all();
  res.json({ sessions: rows });
});

app.post('/api/admin/video-sessions/:id/terminate', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const vs = db.prepare(`SELECT * FROM video_sessions WHERE id = ?`).get(id);
  if (!vs) return res.status(404).json({ error: 'Session not found.' });
  db.prepare(`UPDATE video_sessions SET status = 'terminated', flagged = 1, ended_at = datetime('now') WHERE id = ?`).run(id);
  sendToUser(vs.user_a, { type: 'video_terminated', reason: 'Session ended by safety moderation.' });
  if (vs.user_b) sendToUser(vs.user_b, { type: 'video_terminated', reason: 'Session ended by safety moderation.' });
  activeRooms.delete(vs.room_id);
  logAudit(req.user.id, 'video_terminate', 'video_session', id);
  res.json({ ok: true });
});

app.get('/api/admin/subscriptions', requireAdmin, (req, res) => {
  const rows = db
    .prepare(
      `SELECT s.*, p.display_name, u.email, u.age_cohort
       FROM subscriptions s JOIN users u ON u.id = s.user_id JOIN profiles p ON p.user_id = s.user_id
       ORDER BY s.started_at DESC LIMIT 50`
    )
    .all();
  res.json({ subscriptions: rows });
});

app.get('/api/admin/audit-logs', requireAdmin, (req, res) => {
  const rows = db
    .prepare(
      `SELECT a.*, p.display_name as actor_name FROM audit_logs a
       LEFT JOIN profiles p ON p.user_id = a.actor_id
       ORDER BY a.created_at DESC LIMIT 60`
    )
    .all();
  res.json({ logs: rows });
});

// SPA routes
app.get('/admin', (_, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));

// Error handler (including Multer limits)
app.use((err, req, res, next) => {
  if (err) return res.status(400).json({ error: err.message || 'Bad request' });
  next();
});

// ---------- HTTP & WEBSOCKET SERVER (REAL-TIME CHAT + WEBRTC SIGNALING) ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function removeFromQueue(userId) {
  for (const cohort of ['minor', 'adult']) {
    const idx = videoQueue[cohort].findIndex(entry => entry.userId === userId);
    if (idx !== -1) videoQueue[cohort].splice(idx, 1);
  }
}

wss.on('connection', (ws, req) => {
  let authedUser = null;

  ws.on('message', raw => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (data.type === 'auth') {
      const cookies = parseCookies(req.headers.cookie);
      const token = data.token || cookies.orbit_token;
      const payload = verifyToken(token);
      if (!payload?.sub) return ws.send(JSON.stringify({ type: 'auth_error', error: 'Invalid token' }));

      const row = db
        .prepare(`SELECT u.id, u.age_cohort, u.status, p.display_name, p.country, p.languages FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.id = ?`)
        .get(payload.sub);
      if (!row || row.status !== 'active') return ws.close();

      authedUser = row;
      if (!onlineUsers.has(row.id)) onlineUsers.set(row.id, new Set());
      onlineUsers.get(row.id).add(ws);
      db.prepare(`UPDATE users SET online_status = 1, last_seen = datetime('now') WHERE id = ?`).run(row.id);
      ws.send(JSON.stringify({ type: 'auth_ok', userId: row.id, cohort: row.age_cohort }));
      broadcastPresence(row.id, true);
      return;
    }

    if (!authedUser) return;

    // Typing indicator for 1-to-1 match chat
    if (data.type === 'typing' && data.matchId) {
      const access = verifyMatchAccess(Number(data.matchId), authedUser);
      if (access) {
        sendToUser(access.peerId, { type: 'typing', matchId: access.match.id, userId: authedUser.id, isTyping: Boolean(data.isTyping) });
      }
      return;
    }

    // Random OmeTV-style video queue (STRICT COHORT ISOLATION)
    if (data.type === 'video_find') {
      removeFromQueue(authedUser.id);
      const cohort = authedUser.age_cohort; // ONLY searches same cohort!
      const q = videoQueue[cohort];
      const wantCountry = String(data.country || 'Global');
      const wantLang = String(data.language || 'Any');

      const matchIdx = q.findIndex(cand => {
        if (cand.userId === authedUser.id) return false;
        if (isBlocked(authedUser.id, cand.userId)) return false;
        const countryOk = wantCountry === 'Global' || cand.wantCountry === 'Global' || cand.country === wantCountry;
        const langOk = wantLang === 'Any' || cand.wantLang === 'Any' || cand.languages.includes(wantLang);
        return countryOk && langOk;
      });

      if (matchIdx !== -1) {
        const peer = q.splice(matchIdx, 1)[0];
        const roomId = `live_${crypto.randomBytes(6).toString('hex')}`;
        const s = db
          .prepare(`INSERT INTO video_sessions (room_id, user_a, user_b, cohort, country_filter, language_filter, is_simulated, status) VALUES (?, ?, ?, ?, ?, ?, 0, 'active')`)
          .run(roomId, peer.userId, authedUser.id, cohort, wantCountry, wantLang);

        activeRooms.set(roomId, {
          sessionId: Number(s.lastInsertRowid),
          userA: peer.userId,
          userB: authedUser.id,
          cohort,
          consentA: false,
          consentB: false,
        });

        const profileA = getUserBundle(peer.userId);
        const profileB = getUserBundle(authedUser.id);
        sendToUser(peer.userId, {
          type: 'video_matched',
          roomId,
          sessionId: Number(s.lastInsertRowid),
          initiator: true,
          peerMinimal: { id: profileB.id, firstName: profileB.displayName.split(' ')[0], country: profileB.country, languages: profileB.languages, isVerified: profileB.isVerified, avatar: profileB.photos[0]?.url },
        });
        sendToUser(authedUser.id, {
          type: 'video_matched',
          roomId,
          sessionId: Number(s.lastInsertRowid),
          initiator: false,
          peerMinimal: { id: profileA.id, firstName: profileA.displayName.split(' ')[0], country: profileA.country, languages: profileA.languages, isVerified: profileA.isVerified, avatar: profileA.photos[0]?.url },
        });
      } else {
        q.push({
          userId: authedUser.id,
          country: authedUser.country,
          languages: safeJsonParse(authedUser.languages, ['English']),
          wantCountry,
          wantLang,
        });
        ws.send(JSON.stringify({ type: 'video_waiting', cohort, queueSize: q.length }));
      }
      return;
    }

    if (data.type === 'video_leave') {
      removeFromQueue(authedUser.id);
      if (data.roomId && activeRooms.has(data.roomId)) {
        const room = activeRooms.get(data.roomId);
        const peerId = room.userA === authedUser.id ? room.userB : room.userA;
        sendToUser(peerId, { type: 'video_peer_left', roomId: data.roomId });
        db.prepare(`UPDATE video_sessions SET status = 'ended', ended_at = datetime('now') WHERE room_id = ?`).run(data.roomId);
        activeRooms.delete(data.roomId);
      }
      return;
    }

    // Mutual consent profile reveal during random video chat
    if (data.type === 'video_consent' && data.roomId && activeRooms.has(data.roomId)) {
      const room = activeRooms.get(data.roomId);
      if (room.userA === authedUser.id) room.consentA = true;
      if (room.userB === authedUser.id) room.consentB = true;
      db.prepare(`UPDATE video_sessions SET consent_a = ?, consent_b = ? WHERE room_id = ?`).run(
        room.consentA ? 1 : 0,
        room.consentB ? 1 : 0,
        data.roomId
      );
      if (room.consentA && room.consentB) {
        sendToUser(room.userA, { type: 'video_profile_revealed', roomId: data.roomId, peerFull: getUserBundle(room.userB) });
        sendToUser(room.userB, { type: 'video_profile_revealed', roomId: data.roomId, peerFull: getUserBundle(room.userA) });
      } else {
        const peerId = room.userA === authedUser.id ? room.userB : room.userA;
        sendToUser(peerId, { type: 'video_consent_requested', roomId: data.roomId });
      }
      return;
    }

    // In-call text chat during live random video
    if (data.type === 'video_chat_msg' && data.roomId && activeRooms.has(data.roomId)) {
      const room = activeRooms.get(data.roomId);
      const peerId = room.userA === authedUser.id ? room.userB : room.userA;
      const mod = moderateText(data.body, room.cohort);
      if (!mod.allowed) {
        ws.send(JSON.stringify({ type: 'video_chat_blocked', reason: mod.reason }));
        return;
      }
      db.prepare(`INSERT INTO video_messages (session_id, sender_id, body, moderation_status) VALUES (?, ?, ?, ?)`).run(
        room.sessionId,
        authedUser.id,
        mod.sanitized,
        mod.status
      );
      sendToUser(peerId, { type: 'video_chat_msg', roomId: data.roomId, from: authedUser.display_name.split(' ')[0], body: mod.sanitized });
      return;
    }

    // WebRTC signaling relay (SDP offer/answer + ICE candidates) — strictly same cohort
    if (['webrtc_offer', 'webrtc_answer', 'webrtc_ice', 'call_invite', 'call_decline'].includes(data.type) && data.targetUserId) {
      const target = db.prepare(`SELECT id, age_cohort, status FROM users WHERE id = ?`).get(Number(data.targetUserId));
      if (target && target.status === 'active' && target.age_cohort === authedUser.age_cohort && !isBlocked(authedUser.id, target.id)) {
        sendToUser(target.id, { ...data, fromUserId: authedUser.id, fromName: authedUser.display_name });
      }
    }
  });

  ws.on('close', () => {
    if (!authedUser) return;
    removeFromQueue(authedUser.id);
    const conns = onlineUsers.get(authedUser.id);
    if (conns) {
      conns.delete(ws);
      if (conns.size === 0) {
        onlineUsers.delete(authedUser.id);
        db.prepare(`UPDATE users SET online_status = 0, last_seen = datetime('now') WHERE id = ?`).run(authedUser.id);
        broadcastPresence(authedUser.id, false);
      }
    }
  });
});

export default app;
export { app };

if (!process.env.VERCEL) {
  const PORT = Number(process.env.PORT || 3000);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Orbit server listening at http://localhost:${PORT}`);
    console.log(`Admin dashboard at http://localhost:${PORT}/admin`);
  });
}
