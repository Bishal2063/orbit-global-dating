import { db, initSchema } from './db.js';
import { hashPassword, encryptField, resolveAgeCohort } from './security.js';
import { generateAssets } from './avatars.js';

export function seedDatabase({ force = false } = {}) {
  initSchema();
  generateAssets();

  const existing = db.prepare('SELECT COUNT(*) as c FROM users').get();
  if (existing.c > 0 && !force) {
    return false;
  }

  if (force) {
    db.exec(`
      DELETE FROM audit_logs; DELETE FROM notifications; DELETE FROM subscriptions;
      DELETE FROM video_messages; DELETE FROM video_sessions; DELETE FROM verification_requests;
      DELETE FROM reports; DELETE FROM blocks; DELETE FROM messages; DELETE FROM matches;
      DELETE FROM swipes; DELETE FROM photos; DELETE FROM profiles; DELETE FROM users;
    `);
  }

  const insertUser = db.prepare(`
    INSERT INTO users (
      auth_provider, email, phone, encrypted_contact, password_hash, dob, age_cohort,
      role, status, is_verified, age_verified_at, guardian_safeguard_ack, guardian_email,
      subscription_tier, subscription_expires_at, super_likes_remaining, risk_score,
      online_status, last_seen, theme_preference
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
  `);

  const insertProfile = db.prepare(`
    INSERT INTO profiles (
      user_id, username, display_name, gender, preferred_genders, country, country_code, city,
      approx_lat, approx_lon, bio, interests, lifestyle, languages, relationship_intent,
      max_distance_km, global_discovery, age_min, age_max, hide_city_minor
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertPhoto = db.prepare(`
    INSERT INTO photos (user_id, url, caption, sort_order, is_primary, moderation_status)
    VALUES (?, ?, ?, ?, ?, 'approved')
  `);

  function addAccount(u) {
    const { cohort } = resolveAgeCohort(u.dob);
    const res = insertUser.run(
      u.provider || 'email',
      u.email || null,
      u.phone || null,
      encryptField(u.email || u.phone || ''),
      hashPassword(u.password || 'OrbitDemo2026!'),
      u.dob,
      cohort,
      u.role || 'user',
      u.status || 'active',
      u.verified ? 1 : 0,
      u.guardianAck ? 1 : 0,
      u.guardianEmail || null,
      u.tier || 'free',
      u.tier === 'premium' ? new Date(Date.now() + 30 * 864e5).toISOString() : null,
      u.tier === 'premium' ? 10 : 3,
      u.riskScore || 0,
      u.online ? 1 : 0,
      u.theme || 'light'
    );
    const userId = Number(res.lastInsertRowid);
    insertProfile.run(
      userId,
      u.username,
      u.displayName,
      u.gender,
      JSON.stringify(u.preferredGenders || ['everyone']),
      u.country,
      u.countryCode,
      u.city,
      u.lat,
      u.lon,
      u.bio,
      JSON.stringify(u.interests || []),
      JSON.stringify(u.lifestyle || {}),
      JSON.stringify(u.languages || ['English']),
      u.intent || 'Long-term or new friends',
      u.maxDist || 20000,
      1,
      cohort === 'minor' ? 16 : 18,
      cohort === 'minor' ? 17 : 45,
      cohort === 'minor' ? 1 : 0
    );
    (u.photos || []).forEach((p, idx) => {
      insertPhoto.run(userId, p.url, p.caption || '', idx, idx === 0 ? 1 : 0);
    });
    return userId;
  }

  // Primary Demo Adult User (Tokyo)
  const alexId = addAccount({
    email: 'demo@orbit.app',
    phone: '+819012345678',
    password: 'OrbitDemo2026!',
    username: 'alex_global',
    displayName: 'Alex Rivera',
    gender: 'nonbinary',
    dob: '1999-05-14',
    country: 'Japan',
    countryCode: 'JP',
    city: 'Tokyo',
    lat: 35.6762,
    lon: 139.6503,
    bio: 'Product designer hopping between coffee shops in Shibuya and coastal trails. Always down for language exchange or spontaneous live chats.',
    interests: ['Coffee', 'Design', 'Travel', 'Photography', 'Indie Music', 'Hiking'],
    lifestyle: { smoking: 'Never', fitness: 'Active', pets: 'Dog lover', education: 'BFA Design' },
    languages: ['English', 'Japanese', 'Spanish'],
    intent: 'New friends & dating',
    verified: true,
    tier: 'free',
    online: true,
    photos: [
      { url: '/images/kenji.jpg', caption: 'Golden hour stroll in Daikanyama' },
      { url: '/images/card_tokyo.svg', caption: 'Favorite rainy jazz street' },
      { url: '/images/card_lisbon.svg', caption: 'Last autumn trip to Lisbon' },
    ],
  });

  // Admin Account
  const adminId = addAccount({
    email: 'admin@orbit.app',
    password: 'OrbitAdmin2026!',
    role: 'admin',
    username: 'orbit_admin',
    displayName: 'Orbit Safety Admin',
    gender: 'other',
    dob: '1992-01-10',
    country: 'Switzerland',
    countryCode: 'CH',
    city: 'Zurich',
    lat: 47.3769,
    lon: 8.5417,
    bio: 'Trust, safety, and global community operations lead.',
    interests: ['Safety', 'Community', 'Technology'],
    languages: ['English', 'German', 'French'],
    verified: true,
    tier: 'premium',
    online: true,
    photos: [{ url: '/images/card_london.svg', caption: 'Safety Operations' }],
  });

  // Adult Discovery Deck Profiles (6 globally diverse adults with real generated portraits)
  const elenaId = addAccount({
    email: 'elena@orbit.app',
    username: 'elena_lisbon',
    displayName: 'Elena Costa',
    gender: 'woman',
    dob: '2000-03-22',
    country: 'Portugal',
    countryCode: 'PT',
    city: 'Lisbon',
    lat: 38.7223,
    lon: -9.1393,
    bio: 'Architect sketching tiled alleys over morning espresso. Looking for curious minds, long walks by the Tagus, and honest conversations.',
    interests: ['Architecture', 'Espresso', 'Art Museums', 'Surfing', 'Travel', 'Cooking'],
    lifestyle: { smoking: 'Never', fitness: 'Yoga & surf', pets: 'Cat', education: 'M.Arch' },
    languages: ['Portuguese', 'English', 'French'],
    intent: 'Serious relationship',
    verified: true,
    tier: 'premium',
    online: true,
    photos: [
      { url: '/images/elena.jpg', caption: 'Morning espresso in Alfama' },
      { url: '/images/card_lisbon.svg', caption: 'Sunset views above the river' },
      { url: '/images/card_paris.svg', caption: 'Weekend gallery hop' },
    ],
  });

  const sofiaId = addAccount({
    email: 'sofia@orbit.app',
    username: 'sofia_rio',
    displayName: 'Sofia Almeida',
    gender: 'woman',
    dob: '2001-08-19',
    country: 'Brazil',
    countryCode: 'BR',
    city: 'Rio de Janeiro',
    lat: -22.9068,
    lon: -43.1729,
    bio: 'Marine biologist & weekend samba dancer. Big fan of spontaneous road trips, sunset beaches, and learning new recipes from around the world.',
    interests: ['Ocean', 'Samba', 'Cooking', 'Photography', 'Running', 'Nature'],
    lifestyle: { smoking: 'Never', fitness: 'Daily', pets: 'Two rescues', education: 'MSc Biology' },
    languages: ['Portuguese', 'English', 'Spanish'],
    intent: 'Dating & cultural exchange',
    verified: true,
    tier: 'free',
    online: true,
    photos: [
      { url: '/images/sofia.jpg', caption: 'Coastline golden hour' },
      { url: '/images/card_rio.svg', caption: 'Ipanema after morning swim' },
    ],
  });

  const marcusId = addAccount({
    email: 'marcus@orbit.app',
    username: 'marcus_ldn',
    displayName: 'Marcus Bennett',
    gender: 'man',
    dob: '1997-11-04',
    country: 'United Kingdom',
    countryCode: 'GB',
    city: 'London',
    lat: 51.5072,
    lon: -0.1276,
    bio: 'Curator at a modern gallery, vinyl collector, and amateur ramen chef. Tell me the last album that completely changed your mood.',
    interests: ['Art Museums', 'Vinyl Records', 'Cooking', 'Coffee', 'Film', 'Travel'],
    lifestyle: { smoking: 'Never', fitness: 'Running', pets: 'None yet', education: 'MA Curating' },
    languages: ['English', 'French'],
    intent: 'Long-term relationship',
    verified: true,
    tier: 'premium',
    online: false,
    photos: [
      { url: '/images/marcus.jpg', caption: 'Atrium opening night' },
      { url: '/images/card_london.svg', caption: 'Sunday Tate wander' },
    ],
  });

  const amaraId = addAccount({
    email: 'amara@orbit.app',
    username: 'amara_bom',
    displayName: 'Amara Kapoor',
    gender: 'woman',
    dob: '2002-02-11',
    country: 'India',
    countryCode: 'IN',
    city: 'Mumbai',
    lat: 19.076,
    lon: 72.8777,
    bio: 'Sound designer and rooftop chai enthusiast. Building cozy indie podcasts by day and hunting for street food gems by night.',
    interests: ['Indie Music', 'Podcasts', 'Foodie', 'Books', 'Travel', 'Yoga'],
    lifestyle: { smoking: 'Never', fitness: 'Yoga', pets: 'Dog', education: 'BSc Media' },
    languages: ['English', 'Hindi', 'Marathi'],
    intent: 'New friends & dating',
    verified: true,
    tier: 'free',
    online: true,
    photos: [
      { url: '/images/amara.jpg', caption: 'Mumbai rooftop breeze' },
      { url: '/images/card_mumbai.svg', caption: 'Marine Drive sunset' },
    ],
  });

  const lucasId = addAccount({
    email: 'lucas@orbit.app',
    username: 'lucas_paris',
    displayName: 'Lucas Moreau',
    gender: 'man',
    dob: '1999-09-29',
    country: 'France',
    countryCode: 'FR',
    city: 'Paris',
    lat: 48.8566,
    lon: 2.3522,
    bio: 'Documentary photographer chasing blue hour across Europe. Equally happy debating cinema over wine or hiking without cell service.',
    interests: ['Photography', 'Film', 'Hiking', 'Cycling', 'Travel', 'Coffee'],
    lifestyle: { smoking: 'Never', fitness: 'Cyclist', pets: 'None', education: 'BA Cinema' },
    languages: ['French', 'English', 'Italian'],
    intent: 'Dating & adventure',
    verified: false,
    tier: 'free',
    online: true,
    riskScore: 12,
    photos: [
      { url: '/images/lucas.jpg', caption: 'Seine walk before dusk' },
      { url: '/images/card_paris.svg', caption: 'Left Bank mornings' },
    ],
  });

  // One flagged suspicious account for the Admin Dashboard demo
  const spamDemoId = addAccount({
    email: 'promo_watch@example.com',
    username: 'fast_crypto_global',
    displayName: 'Quick Investor',
    gender: 'man',
    dob: '1995-07-01',
    country: 'United States',
    countryCode: 'US',
    city: 'Miami',
    lat: 25.7617,
    lon: -80.1918,
    bio: 'Message me on Telegram @fast_crypto for daily signals!',
    interests: ['Finance', 'Travel'],
    languages: ['English'],
    verified: false,
    status: 'active',
    riskScore: 86,
    photos: [{ url: '/images/card_rio.svg', caption: 'Lifestyle' }],
  });

  // STRICTLY SEPARATED 16–17 MINOR COHORT (illustrated safe avatars, guardian safeguards enabled)
  const mayaId = addAccount({
    email: 'teen@orbit.app',
    password: 'OrbitTeen2026!',
    username: 'maya_sketches',
    displayName: 'Maya Chen',
    gender: 'woman',
    dob: '2009-04-12', // 17 years old as of Dec 2026
    country: 'Canada',
    countryCode: 'CA',
    city: 'Vancouver',
    lat: 49.2827,
    lon: -123.1207,
    bio: 'High school art club captain who loves digital illustration, cozy lo-fi playlists, and making study buddies across time zones.',
    interests: ['Drawing', 'Music', 'Gaming', 'Books', 'Languages'],
    lifestyle: { study: 'Grade 12', vibe: 'Creative' },
    languages: ['English', 'Mandarin'],
    intent: 'Safe friendships & study exchange',
    verified: true,
    guardianAck: true,
    guardianEmail: 'parent.chen@example.com',
    online: true,
    photos: [{ url: '/images/youth_maya.svg', caption: 'Sketch & Lo-fi' }],
  });

  const teoId = addAccount({
    email: 'teo@orbit.app',
    username: 'teo_codes',
    displayName: 'Teo Morales',
    gender: 'man',
    dob: '2010-03-08', // 16 years old
    country: 'Spain',
    countryCode: 'ES',
    city: 'Madrid',
    lat: 40.4168,
    lon: -3.7038,
    bio: 'Learning Python & game dev, playing pickup basketball, and practicing English with friends worldwide.',
    interests: ['Coding', 'Basketball', 'Gaming', 'Music'],
    languages: ['Spanish', 'English'],
    intent: 'New friends worldwide',
    verified: true,
    guardianAck: true,
    online: true,
    photos: [{ url: '/images/youth_teo.svg', caption: 'Code & Hoops' }],
  });

  const hanaId = addAccount({
    email: 'hana@orbit.app',
    username: 'hana_guitar',
    displayName: 'Hana Sato',
    gender: 'woman',
    dob: '2009-09-21', // 17 years old
    country: 'Japan',
    countryCode: 'JP',
    city: 'Osaka',
    lat: 34.6937,
    lon: 135.5023,
    bio: 'Acoustic guitar beginner, anime fan, and baking enthusiast looking for wholesome international pen pals.',
    interests: ['Guitar', 'Anime', 'Baking', 'Languages', 'Music'],
    languages: ['Japanese', 'English'],
    intent: 'Pen pals & language exchange',
    verified: true,
    guardianAck: true,
    online: true,
    photos: [{ url: '/images/youth_hana.svg', caption: 'Guitar club' }],
  });

  const noahId = addAccount({
    email: 'noah@orbit.app',
    username: 'noah_trails',
    displayName: 'Noah Weber',
    gender: 'man',
    dob: '2010-01-19', // 16 years old
    country: 'Germany',
    countryCode: 'DE',
    city: 'Berlin',
    lat: 52.52,
    lon: 13.405,
    bio: 'Amateur nature photographer, chess club member, and hiking enthusiast.',
    interests: ['Photography', 'Hiking', 'Chess', 'Science'],
    languages: ['German', 'English'],
    intent: 'Safe friendships',
    verified: false,
    guardianAck: true,
    online: false,
    photos: [{ url: '/images/youth_noah.svg', caption: 'Forest trails' }],
  });

  // Seed Swipes & Likes (Elena & Sofia already liked Alex so the Likes tab pops immediately!)
  const insertSwipe = db.prepare('INSERT OR IGNORE INTO swipes (swiper_id, target_id, action) VALUES (?, ?, ?)');
  insertSwipe.run(elenaId, alexId, 'superlike');
  insertSwipe.run(sofiaId, alexId, 'like');
  insertSwipe.run(amaraId, alexId, 'like');
  insertSwipe.run(alexId, amaraId, 'like');
  insertSwipe.run(marcusId, alexId, 'like');
  insertSwipe.run(alexId, marcusId, 'like');

  // Seed Teen Cohort Match (Maya <-> Hana, strictly inside minor cohort)
  insertSwipe.run(hanaId, mayaId, 'like');
  insertSwipe.run(mayaId, hanaId, 'like');
  insertSwipe.run(teoId, mayaId, 'like');

  // Seed Matches (canonical pair order)
  const insertMatch = db.prepare("INSERT OR IGNORE INTO matches (user_a, user_b, is_super, status) VALUES (?, ?, ?, 'active')");
  const pair = (a, b) => (a < b ? [a, b] : [b, a]);

  const [m1a, m1b] = pair(alexId, amaraId);
  const matchAmara = Number(insertMatch.run(m1a, m1b, 0).lastInsertRowid);

  const [m2a, m2b] = pair(alexId, marcusId);
  const matchMarcus = Number(insertMatch.run(m2a, m2b, 0).lastInsertRowid);

  const [m3a, m3b] = pair(mayaId, hanaId);
  const matchTeen = Number(insertMatch.run(m3a, m3b, 0).lastInsertRowid);

  // Seed Messages
  const insertMsg = db.prepare(`
    INSERT INTO messages (match_id, sender_id, type, body, moderation_status, is_read, created_at)
    VALUES (?, ?, ?, ?, 'clean', ?, datetime('now', ?))
  `);
  insertMsg.run(matchAmara, amaraId, 'text', 'Hey Alex! Love the photo from Daikanyama — have you been to any good indie coffee spots lately?', 1, '-45 minutes');
  insertMsg.run(matchAmara, alexId, 'text', 'Hi Amara! Yes, found a tiny pour-over bar hidden behind Nakameguro station. How is Mumbai rooftop season?', 1, '-32 minutes');
  insertMsg.run(matchAmara, amaraId, 'text', 'Golden hour has been unreal this week! Want to hop on a quick video call sometime?', 0, '-8 minutes');

  insertMsg.run(matchMarcus, marcusId, 'text', 'Great matching with you! What record has been on repeat for you this month?', 0, '-3 hours');

  insertMsg.run(matchTeen, hanaId, 'text', 'Hi Maya! I saw you love lo-fi playlists and sketching — what are you drawing right now?', 1, '-20 minutes');
  insertMsg.run(matchTeen, mayaId, 'text', 'Hey Hana! Working on a cozy rainy café scene. Would love to hear what song you are learning on guitar!', 0, '-5 minutes');

  // Seed Subscriptions
  const insertSub = db.prepare(`
    INSERT INTO subscriptions (user_id, plan, amount_cents, currency, status, expires_at)
    VALUES (?, ?, ?, 'USD', 'active', ?)
  `);
  insertSub.run(elenaId, 'premium_monthly', 1499, new Date(Date.now() + 22 * 864e5).toISOString());
  insertSub.run(marcusId, 'premium_yearly', 11999, new Date(Date.now() + 280 * 864e5).toISOString());

  // Seed Verification Requests
  db.prepare(`
    INSERT INTO verification_requests (user_id, method, note, status)
    VALUES (?, 'selfie_pose', 'Submitted live verification selfie holding peace sign.', 'pending')
  `).run(lucasId);
  db.prepare(`
    INSERT INTO verification_requests (user_id, method, note, status)
    VALUES (?, 'guardian_check', 'School-safe profile verification with guardian acknowledgement.', 'pending')
  `).run(noahId);

  // Seed Reports for Admin Moderation Queue
  db.prepare(`
    INSERT INTO reports (reporter_id, reported_user_id, source, reason, details, status)
    VALUES (?, ?, 'profile', 'Spam or external scam link', 'Bio promotes external Telegram crypto signals.', 'open')
  `).run(elenaId, spamDemoId);
  db.prepare(`
    INSERT INTO reports (reporter_id, reported_user_id, source, reason, details, status)
    VALUES (?, ?, 'video', 'Abrupt inappropriate behavior', 'User seemed suspicious during random chat intro.', 'reviewing')
  `).run(sofiaId, spamDemoId);

  // Seed Video Sessions for Admin Logs
  db.prepare(`
    INSERT INTO video_sessions (room_id, user_a, user_b, cohort, country_filter, language_filter, consent_a, consent_b, is_simulated, status, flagged, flag_reason)
    VALUES ('room_demo_adult_1', ?, ?, 'adult', 'Global', 'English', 1, 1, 1, 'ended', 0, '')
  `).run(alexId, elenaId);
  db.prepare(`
    INSERT INTO video_sessions (room_id, user_a, user_b, cohort, country_filter, language_filter, consent_a, consent_b, is_simulated, status, flagged, flag_reason)
    VALUES ('room_demo_flagged_2', ?, ?, 'adult', 'US', 'English', 0, 0, 0, 'terminated', 1, 'Auto-detected promo link spam in live chat')
  `).run(sofiaId, spamDemoId);
  db.prepare(`
    INSERT INTO video_sessions (room_id, user_a, user_b, cohort, country_filter, language_filter, consent_a, consent_b, is_simulated, status, flagged, flag_reason)
    VALUES ('room_demo_minor_1', ?, ?, 'minor', 'Global', 'English', 1, 0, 1, 'ended', 0, '')
  `).run(mayaId, hanaId);

  // Seed Notifications
  db.prepare(`
    INSERT INTO notifications (user_id, type, title, body, data_json)
    VALUES (?, 'superlike', 'New Super Like!', 'Elena from Lisbon sent you a Super Like.', ?)
  `).run(alexId, JSON.stringify({ userId: elenaId }));
  db.prepare(`
    INSERT INTO notifications (user_id, type, title, body, data_json)
    VALUES (?, 'match', 'It''s a Match!', 'You matched with Amara from Mumbai.', ?)
  `).run(alexId, JSON.stringify({ matchId: matchAmara }));

  // Audit Log
  db.prepare(`
    INSERT INTO audit_logs (actor_id, action, target_type, target_id, meta_json)
    VALUES (?, 'system_seed', 'database', 'orbit', '{"cohorts":["minor","adult"]}')
  `).run(adminId);

  return true;
}

if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  const force = process.argv.includes('--force');
  const seeded = seedDatabase({ force });
  console.log(seeded ? 'Orbit database seeded successfully.' : 'Database already seeded (use --force to reset).');
}
