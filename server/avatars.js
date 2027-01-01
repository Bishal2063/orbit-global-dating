import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMG_DIR = path.join(__dirname, '..', 'public', 'images');

// Generates high-craft editorial SVG cards for secondary lifestyle gallery slots & safe illustrated avatars for the 16-17 cohort
function writeSvg(filename, svg) {
  fs.writeFileSync(path.join(IMG_DIR, filename), svg.trim(), 'utf8');
}

export function generateAssets() {
  if (process.env.VERCEL) return;
  fs.mkdirSync(IMG_DIR, { recursive: true });

  const lifestyleCards = [
    { file: 'card_lisbon.svg', c1: '#F29F67', c2: '#E06C75', c3: '#2C2137', title: 'Alfama Dusk', sub: 'Lisbon · Architecture & Espresso' },
    { file: 'card_tokyo.svg', c1: '#3AAFA9', c2: '#2B7A78', c3: '#17252A', title: 'Shinjuku Rain', sub: 'Tokyo · Jazz Bars & Film Cameras' },
    { file: 'card_rio.svg', c1: '#FF7E5F', c2: '#FEB47B', c3: '#3A2322', title: 'Ipanema Surf', sub: 'Rio · Morning Runs & Samba' },
    { file: 'card_london.svg', c1: '#5C7AEA', c2: '#3D56B2', c3: '#14274E', title: 'Tate Modern', sub: 'London · Contemporary Art & Vinyl' },
    { file: 'card_mumbai.svg', c1: '#F4A261', c2: '#E76F51', c3: '#264653', title: 'Marine Drive', sub: 'Mumbai · Chai, Books & Sunsets' },
    { file: 'card_paris.svg', c1: '#7B90B8', c2: '#E6B8A2', c3: '#222831', title: 'Saint-Germain', sub: 'Paris · Croissants & Photography' },
  ];

  for (const c of lifestyleCards) {
    writeSvg(c.file, `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c.c1}"/>
      <stop offset="52%" stop-color="${c.c2}"/>
      <stop offset="100%" stop-color="${c.c3}"/>
    </linearGradient>
    <radialGradient id="glow" cx="72%" cy="28%" r="55%">
      <stop offset="0%" stop-color="#FFF5EA" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#FFF5EA" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="600" height="800" fill="url(#bg)"/>
  <circle cx="430" cy="210" r="240" fill="url(#glow)"/>
  <circle cx="150" cy="490" r="190" fill="#FFFFFF" fill-opacity="0.08"/>
  <path d="M0 570 Q170 490 320 560 T600 510 L600 800 L0 800 Z" fill="#000000" fill-opacity="0.18"/>
  <path d="M0 640 Q220 580 410 645 T600 600 L600 800 L0 800 Z" fill="#000000" fill-opacity="0.22"/>
  <rect x="44" y="54" width="128" height="36" rx="18" fill="#FFFFFF" fill-opacity="0.2"/>
  <text x="108" y="77" font-family="Inter,system-ui,sans-serif" font-size="14" font-weight="600" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.06em">MOMENT</text>
  <text x="48" y="690" font-family="Plus Jakarta Sans,system-ui,sans-serif" font-size="44" font-weight="700" fill="#FFFFFF" letter-spacing="-0.02em">${c.title}</text>
  <text x="48" y="732" font-family="Inter,system-ui,sans-serif" font-size="20" font-weight="500" fill="#FFFFFF" fill-opacity="0.88">${c.sub}</text>
</svg>`);
  }

  // Stylized warm illustrated avatars for the 16-17 minor demo cohort (strictly no photorealistic images of minors)
  const youthAvatars = [
    { file: 'youth_maya.svg', bg1: '#FF9A8B', bg2: '#FF6A88', accent: '#FFF1E6', hair: '#3B2820', init: 'M', label: 'Music & Sketching' },
    { file: 'youth_teo.svg', bg1: '#43CBFF', bg2: '#2B7A78', accent: '#E8F7F6', hair: '#252836', init: 'T', label: 'Coding & Basketball' },
    { file: 'youth_hana.svg', bg1: '#F6D365', bg2: '#FDA085', accent: '#FFF9ED', hair: '#2D1E2F', init: 'H', label: 'Anime & Guitar' },
    { file: 'youth_noah.svg', bg1: '#56AB2F', bg2: '#2A9D8F', accent: '#F0FAF5', hair: '#4A3728', init: 'N', label: 'Photography & Hiking' },
  ];

  for (const a of youthAvatars) {
    writeSvg(a.file, `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${a.bg1}"/>
      <stop offset="100%" stop-color="${a.bg2}"/>
    </linearGradient>
  </defs>
  <rect width="600" height="800" fill="url(#g)"/>
  <circle cx="300" cy="300" r="150" fill="${a.accent}" fill-opacity="0.22"/>
  <circle cx="300" cy="300" r="112" fill="${a.accent}"/>
  <text x="300" y="340" font-family="Plus Jakarta Sans,system-ui,sans-serif" font-size="112" font-weight="800" fill="${a.hair}" text-anchor="middle">${a.init}</text>
  <rect x="170" y="450" width="260" height="44" rx="22" fill="#000000" fill-opacity="0.22"/>
  <text x="300" y="478" font-family="Inter,system-ui,sans-serif" font-size="17" font-weight="600" fill="#FFFFFF" text-anchor="middle">16–17 SAFE SPACE</text>
  <text x="300" y="540" font-family="Inter,system-ui,sans-serif" font-size="22" font-weight="500" fill="#FFFFFF" fill-opacity="0.92" text-anchor="middle">${a.label}</text>
</svg>`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  generateAssets();
  console.log('Generated editorial lifestyle & safe cohort SVG assets.');
}
