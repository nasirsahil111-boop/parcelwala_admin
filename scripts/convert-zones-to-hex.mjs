/**
 * Existing service zones (line/polygon ya radius) ko hex cells me convert karo.
 *
 * Default DRY-RUN hai — kuch save nahi hota, sirf report aati hai ki kitne
 * zone, kitne cells banenge. Asli conversion ke liye --apply lagao, aur
 * pehle purana data backup file me save hota hai.
 *
 * Usage:
 *   PW_ADMIN_TOKEN=<admin token> node scripts/convert-zones-to-hex.mjs
 *   PW_ADMIN_TOKEN=<admin token> node scripts/convert-zones-to-hex.mjs --apply
 *   node scripts/convert-zones-to-hex.mjs --fixture zones.json   (offline test)
 *
 * API: PW_API_URL (default https://api.parcelwalah.in)
 * Hex math lib/hexGrid.ts jaisa hi hai, taaki editor me cells line-up rahen.
 */
import { writeFileSync, readFileSync } from 'node:fs';

const API = process.env.PW_API_URL || 'https://api.parcelwalah.in';
const TOKEN = process.env.PW_ADMIN_TOKEN || '';
const APPLY = process.argv.includes('--apply');
const fixtureIdx = process.argv.indexOf('--fixture');
const FIXTURE = fixtureIdx >= 0 ? process.argv[fixtureIdx + 1] : null;
const HEX_SIZES = [0.6, 1.2, 2, 3.5];
const MAX_CELLS = 400;

// --- hex math (lib/hexGrid.ts mirror) ---
const KM_PER_DEG_LAT = 110.574;
const KM_PER_DEG_LON = 111.32 * Math.cos((23 * Math.PI) / 180);
const toKm = (p) => ({ x: p.lon * KM_PER_DEG_LON, y: p.lat * KM_PER_DEG_LAT });
const toLatLon = (x, y) => ({ lat: y / KM_PER_DEG_LAT, lon: x / KM_PER_DEG_LON });

function roundHex(qf, rf) {
  const xf = qf, zf = rf, yf = -xf - zf;
  let x = Math.round(xf), y = Math.round(yf), z = Math.round(zf);
  const dx = Math.abs(x - xf), dy = Math.abs(y - yf), dz = Math.abs(z - zf);
  if (dx > dy && dx > dz) x = -y - z;
  else if (dy > dz) y = -x - z;
  else z = -x - y;
  return { q: x, r: z };
}
function pointToHex(p, sizeKm) {
  const { x, y } = toKm(p);
  return roundHex(((Math.sqrt(3) / 3) * x - y / 3) / sizeKm, ((2 / 3) * y) / sizeKm);
}
function hexCentre(h, sizeKm) {
  return toLatLon(sizeKm * Math.sqrt(3) * (h.q + h.r / 2), sizeKm * 1.5 * h.r);
}
function hexRing(h, sizeKm) {
  const c = toKm(hexCentre(h, sizeKm));
  const ring = [];
  for (let i = 0; i < 6; i++) {
    const a = ((60 * i - 30) * Math.PI) / 180;
    ring.push(toLatLon(c.x + sizeKm * Math.cos(a), c.y + sizeKm * Math.sin(a)));
  }
  return ring;
}
function hexesInBounds(sw, ne, sizeKm, limit = 100000) {
  const corners = [pointToHex(sw, sizeKm), pointToHex(ne, sizeKm),
    pointToHex({ lat: sw.lat, lon: ne.lon }, sizeKm), pointToHex({ lat: ne.lat, lon: sw.lon }, sizeKm)];
  const qs = corners.map((c) => c.q), rs = corners.map((c) => c.r);
  const out = [];
  for (let r = Math.min(...rs) - 2; r <= Math.max(...rs) + 2; r++)
    for (let q = Math.min(...qs) - 2; q <= Math.max(...qs) + 2; q++) {
      const c = hexCentre({ q, r }, sizeKm);
      if (c.lat >= sw.lat && c.lat <= ne.lat && c.lon >= sw.lon && c.lon <= ne.lon) {
        out.push({ q, r });
        if (out.length >= limit) return out;
      }
    }
  return out;
}
function pointInPolygon(p, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lon, yi = polygon[i].lat;
    const xj = polygon[j].lon, yj = polygon[j].lat;
    if (yi > p.lat === yj > p.lat) continue;
    if (p.lon < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function polygonToHexes(polygon, sizeKm) {
  const lats = polygon.map((p) => p.lat), lons = polygon.map((p) => p.lon);
  const padLat = sizeKm / KM_PER_DEG_LAT, padLon = sizeKm / KM_PER_DEG_LON;
  return hexesInBounds(
    { lat: Math.min(...lats) - padLat, lon: Math.min(...lons) - padLon },
    { lat: Math.max(...lats) + padLat, lon: Math.max(...lons) + padLon }, sizeKm
  ).filter((h) => pointInPolygon(hexCentre(h, sizeKm), polygon) ||
    hexRing(h, sizeKm).some((c) => pointInPolygon(c, polygon)));
}
function circleToHexes(centre, radiusKm, sizeKm) {
  const reach = radiusKm + sizeKm;
  const padLat = reach / KM_PER_DEG_LAT, padLon = reach / KM_PER_DEG_LON;
  const c = toKm(centre);
  return hexesInBounds(
    { lat: centre.lat - padLat, lon: centre.lon - padLon },
    { lat: centre.lat + padLat, lon: centre.lon + padLon }, sizeKm
  ).filter((h) => {
    const hc = toKm(hexCentre(h, sizeKm));
    return Math.hypot(hc.x - c.x, hc.y - c.y) <= radiusKm + sizeKm * 0.5;
  });
}
function convert(area) {
  let fallback = null;
  for (const sizeKm of HEX_SIZES) {
    const hexes = area.type === 'polygon' && area.polygon?.length
      ? polygonToHexes(area.polygon, sizeKm)
      : circleToHexes({ lat: area.lat, lon: area.lon }, area.radiusKm || 0, sizeKm);
    fallback = { hexes, hexSizeKm: sizeKm };
    if (hexes.length > 0 && hexes.length <= MAX_CELLS) return fallback;
  }
  return fallback;
}

// --- main ---
async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${json?.message || ''}`);
  return json.data ?? json;
}

const areas = FIXTURE
  ? JSON.parse(readFileSync(FIXTURE, 'utf8')).areas
  : (await api('/admin/service-areas')).areas || [];

console.log(`Kul zone: ${areas.length}`);
const todo = areas.filter((a) => a.type !== 'hexes');
console.log(`Hex me convert karne wale: ${todo.length} (pehle se hex: ${areas.length - todo.length})`);

const plan = [];
for (const a of todo) {
  const { hexes, hexSizeKm } = convert(a);
  console.log(`- ${a.name} (${a.city || '?'}) type=${a.type || 'circle'} -> ${hexes.length} cells @ ${hexSizeKm}km`);
  if (hexes.length) plan.push({ area: a, hexes, hexSizeKm });
  else console.log('  !! cells nahi bane, skip');
}

if (!APPLY) {
  console.log('\nDRY-RUN: kuch save nahi hua. Asli conversion: --apply (Sahil ki approval ke baad)');
  process.exit(0);
}
if (FIXTURE) { console.log('Fixture mode me --apply nahi chalta'); process.exit(1); }

const backup = `zones-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(backup, JSON.stringify({ areas }, null, 2));
console.log(`Backup save: ${backup}`);

for (const { area, hexes, hexSizeKm } of plan) {
  await api(`/admin/service-areas/${area.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      type: 'hexes',
      cells: hexes.map((h) => ({ points: hexRing(h, hexSizeKm) })),
      hexes,
      hexSizeKm,
      polygon: null,
      radiusKm: 0,
    }),
  });
  console.log(`Convert ho gaya: ${area.name} (${hexes.length} cells, purani line hat gayi)`);
}

// Verify
const after = (await api('/admin/service-areas')).areas || [];
const left = after.filter((a) => a.type !== 'hexes' || a.polygon);
console.log(`Verify: kul ${after.length} zone, hex ke alawa/line bache: ${left.length}`);
