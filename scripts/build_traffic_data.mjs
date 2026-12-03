/**
 * Builds data/traffic-data.js for shade355 Traffic & SCATS mode:
 *  - Projects real OSM road centrelines (Coronation Dr, Lang Pde, Dunmore Tce, Chasely St,
 *    and side-street arms at all 7 SCATS intersections) into SCENE_DATA.meta local (X, Z) coords.
 *  - Fetches official BCC 2019-2026 monthly Key Corridor Performance telemetry (Coronation Dr ID 1,
 *    Milton Rd ID 10, Moggill Rd ID 11).
 *  - Snapshots live vegcover.com SCATS JSONs (realtime, 24h, archive-summary) for offline/file:// fallback.
 *  - Embeds exact, verified empirical tables & statutory DA A006954430 geometry from
 *    Traffic_Impact_Technical_Review_355_Coronation_Drive.pdf.
 */
import fs from 'fs';
import path from 'path';

const SCENE_PATH = 'c:/Scratch/dev3d/data/scene-data.js';
const OUT_PATH = 'c:/Scratch/dev3d/data/traffic-data.js';

// Load SCENE_DATA.meta & SCENE_DATA.proposed
const sceneRaw = fs.readFileSync(SCENE_PATH, 'utf-8');
const sceneJson = JSON.parse(sceneRaw.replace(/^window\.SCENE_DATA\s*=\s*/, '').replace(/;\s*$/, ''));
const META = sceneJson.meta;
const PROPOSED = sceneJson.proposed;

function lonLatToXZ(lon, lat) {
  const x = (lon - META.centerLon) * META.mPerDegLon;
  const z = -(lat - META.centerLat) * META.mPerDegLat;
  return [Math.round(x * 100) / 100, Math.round(z * 100) / 100];
}

function dist2D(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

// Stitch OSM ways sharing endpoints (or within tolM) into ordered polylines
function stitchWays(ways, tolM = 4.0) {
  const segs = ways.map((w) => w.slice()).filter((w) => w.length >= 2);
  const chains = [];
  while (segs.length) {
    let chain = segs.shift();
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const cStart = chain[0], cEnd = chain[chain.length - 1];
        const sStart = s[0], sEnd = s[s.length - 1];
        if (dist2D(cEnd, sStart) <= tolM) {
          chain = chain.concat(s.slice(1));
          segs.splice(i, 1); merged = true; break;
        } else if (dist2D(cEnd, sEnd) <= tolM) {
          chain = chain.concat(s.slice(0, -1).reverse());
          segs.splice(i, 1); merged = true; break;
        } else if (dist2D(cStart, sEnd) <= tolM) {
          chain = s.slice(0, -1).concat(chain);
          segs.splice(i, 1); merged = true; break;
        } else if (dist2D(cStart, sStart) <= tolM) {
          chain = s.slice(1).reverse().concat(chain);
          segs.splice(i, 1); merged = true; break;
        }
      }
    }
    chains.push(chain);
  }
  return chains;
}

function polylineLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist2D(pts[i - 1], pts[i]);
  return len;
}

function orientPolyline(pts, startNear, endNear) {
  if (pts.length < 2) return pts;
  const dNormal = dist2D(pts[0], startNear) + dist2D(pts[pts.length - 1], endNear);
  const dRev = dist2D(pts[0], endNear) + dist2D(pts[pts.length - 1], startNear);
  return dRev < dNormal ? pts.slice().reverse() : pts;
}

// Clip a polyline to the sub-segment between closest projections of ptA and ptB
function projectPointOnPolyline(pts, p) {
  let best = { dist: Infinity, s: 0, pt: pts[0], segIdx: 0 };
  let cum = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz;
    const len = Math.sqrt(l2);
    let t = l2 > 1e-9 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const q = [a[0] + dx * t, a[1] + dz * t];
    const d = dist2D(p, q);
    if (d < best.dist) {
      best = { dist: d, s: cum + t * len, pt: [Math.round(q[0] * 100) / 100, Math.round(q[1] * 100) / 100], segIdx: i };
    }
    cum += len;
  }
  return best;
}

function samplePolylineAtS(pts, targetS) {
  if (targetS <= 0) return pts[0];
  let cum = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const len = dist2D(a, b);
    if (cum + len >= targetS && len > 1e-6) {
      const t = (targetS - cum) / len;
      return [
        Math.round((a[0] + (b[0] - a[0]) * t) * 100) / 100,
        Math.round((a[1] + (b[1] - a[1]) * t) * 100) / 100
      ];
    }
    cum += len;
  }
  return pts[pts.length - 1];
}

function slicePolylineByS(pts, s0, s1) {
  const forward = s1 >= s0;
  const lo = Math.min(s0, s1);
  const hi = Math.max(s0, s1);
  const out = [samplePolylineAtS(pts, lo)];
  let cum = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    cum += dist2D(pts[i - 1], pts[i]);
    if (cum > lo + 0.3 && cum < hi - 0.3) out.push(pts[i]);
  }
  out.push(samplePolylineAtS(pts, hi));
  return forward ? out : out.reverse();
}

function simplifyPolyline(pts, minStep = 2.0) {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    if (dist2D(out[out.length - 1], pts[i]) >= minStep) out.push(pts[i]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// Fetch official Brisbane City Council Single Digital Road Network (BCC_SDRN_roads) centrelines
async function fetchBCCRoads() {
  const [lonMin, latMin, lonMax, latMax] = META.bbox;
  const pad = 0.0005;
  const params = new URLSearchParams({
    geometry: `${lonMin - pad},${latMin - pad},${lonMax + pad},${latMax + pad}`,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: 'STREET,ROADTYPE,DEF_ROADTYPE,SUBURB_NAM',
    outSR: '4326',
    returnGeometry: 'true',
    resultRecordCount: '1000',
    f: 'json'
  });
  const url = `https://services2.arcgis.com/dEKgZETqwmDAh1rP/arcgis/rest/services/BCC_SDRN_roads/FeatureServer/0/query?${params.toString()}`;
  console.log('  Querying BCC_SDRN_roads FeatureServer...');
  const r = await fetch(url);
  if (!r.ok) throw new Error(`BCC_SDRN_roads HTTP ${r.status}`);
  const data = await r.json();
  if (data.error) throw new Error(JSON.stringify(data.error));

  const byStreet = {};
  for (const feat of (data.features || [])) {
    const rawName = String(feat.attributes?.STREET || '').trim();
    if (!rawName || !feat.geometry || !feat.geometry.paths) continue;
    const key = rawName.toLowerCase();
    if (!byStreet[key]) byStreet[key] = { name: rawName, ways: [] };
    for (const pathCoords of feat.geometry.paths) {
      const pts = pathCoords.map(([lon, lat]) => lonLatToXZ(lon, lat));
      if (pts.length >= 2) {
        byStreet[key].ways.push({
          pts,
          roadType: feat.attributes.ROADTYPE,
          defRoadType: feat.attributes.DEF_ROADTYPE
        });
      }
    }
  }
  return byStreet;
}

// Merge parallel NB & SB ways of Coronation Drive into the TRUE median centreline SW -> NE
function buildCoronationCentreline(ways, tscList) {
  const mainWays = ways.filter((w) => !/link/.test(w.highway || ''));
  const chains = stitchWays(mainWays.map((w) => w.pts), 8.0);
  const tsc88 = tscList.find((t) => t.tsc === '88').xz;
  const tsc221 = tscList.find((t) => t.tsc === '221').xz;

  // Subdivide every SDRN Coronation Dr way every 12m so curved & parallel carriageways have uniform dense samples
  const densePts = [];
  for (const ch of chains) {
    if (polylineLength(ch) < 60) continue;
    for (let i = 1; i < ch.length; i++) {
      const a = ch[i - 1], b = ch[i];
      const d = dist2D(a, b);
      const n = Math.max(1, Math.ceil(d / 12));
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        densePts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
  }

  // Average NB & SB samples in 22m bins along the Sylvan->Hale axis to get the exact median between both carriageways!
  const vx = tsc221[0] - tsc88[0], vz = tsc221[1] - tsc88[1];
  const vlen = Math.hypot(vx, vz);
  const ux = vx / vlen, uz = vz / vlen;
  const bins = new Map();
  for (const p of densePts) {
    const s = (p[0] - tsc88[0]) * ux + (p[1] - tsc88[1]) * uz;
    const perp = Math.abs((p[0] - tsc88[0]) * (-uz) + (p[1] - tsc88[1]) * ux);
    if (s < -160 || s > vlen + 160 || perp > 120) continue;
    const b = Math.round(s / 22);
    if (!bins.has(b)) bins.set(b, []);
    bins.get(b).push(p);
  }
  const merged = Array.from(bins.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, arr]) => {
      const sx = arr.reduce((acc, p) => acc + p[0], 0) / arr.length;
      const sz = arr.reduce((acc, p) => acc + p[1], 0) / arr.length;
      return [Math.round(sx * 100) / 100, Math.round(sz * 100) / 100];
    });
  return merged;
}

function buildBestStreetChain(byStreet, pattern, startNear, endNear) {
  const matched = [];
  for (const [k, v] of Object.entries(byStreet)) {
    if (pattern.test(k)) {
      for (const w of v.ways) matched.push(w.pts);
    }
  }
  if (!matched.length) return [];
  const chains = stitchWays(matched, 8.0);
  chains.sort((a, b) => polylineLength(b) - polylineLength(a));
  let best = chains[0];
  if (startNear && endNear) best = orientPolyline(best, startNear, endNear);
  return simplifyPolyline(best, 2.0);
}

// Fetch BCC Monthly Key Corridor Performance (2019-2026+) for Coronation Dr (1), Milton Rd (10), Moggill Rd (11)
async function fetchBCCMonthlyCorridors() {
  const base = 'https://data.brisbane.qld.gov.au/api/explore/v2.1/catalog/datasets/traffic-management-key-corridor-monthly-performance-report/records';
  const rows = [];
  let offset = 0;
  while (true) {
    const params = new URLSearchParams({
      where: 'site_id in (1, 10, 11)',
      order_by: 'year asc, month asc, site_id asc',
      limit: '100',
      offset: String(offset)
    });
    const r = await fetch(`${base}?${params.toString()}`);
    if (!r.ok) throw new Error(`BCC corridor API HTTP ${r.status}`);
    const j = await r.json();
    const batch = j.results || [];
    rows.push(...batch);
    offset += batch.length;
    if (batch.length < 100 || offset >= (j.total_count || 0)) break;
  }

  // Group compactly by site_id
  const bySite = { '1': [], '10': [], '11': [] };
  const MONTH_MAP = {
    january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
    july: 7, august: 8, september: 9, october: 10, november: 11, december: 12
  };
  for (const r of rows) {
    const sid = String(r.site_id);
    if (!bySite[sid]) continue;
    const mNum = typeof r.month === 'number'
      ? r.month
      : (MONTH_MAP[String(r.month || '').toLowerCase()] || parseInt(r.month, 10) || 1);
    const yr = Number(r.year);
    if (!yr) continue;
    const nOrNull = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
    const awt = nOrNull(r.avg_weekday_daily_traffic_veh_day);
    const amVph = nOrNull(r.avg_veh_hr_am_peak_7_9am);
    const pmVph = nOrNull(r.avg_veh_hr_pm_peak_4_7pm);
    const amTt = nOrNull(r.travel_time_am_peak_7_9am_seconds);
    const pmTt = nOrNull(r.travel_time_pm_peak_4_7pm_seconds);
    const amSpd = nOrNull(r.speed_am_peak_7_9am_km_hr);
    const pmSpd = nOrNull(r.speed_pm_peak_4_7pm_km_hr);
    bySite[sid].push({
      ym: `${yr}-${String(mNum).padStart(2, '0')}`,
      y: yr,
      m: mNum,
      awt: awt != null ? Math.round(awt) : null,
      amVph: amVph != null ? Math.round(amVph) : null,
      pmVph: pmVph != null ? Math.round(pmVph) : null,
      amTt: amTt != null ? Math.round(amTt) : null,
      pmTt: pmTt != null ? Math.round(pmTt) : null,
      amSpd: amSpd != null ? Math.round(amSpd * 10) / 10 : null,
      pmSpd: pmSpd != null ? Math.round(pmSpd * 10) / 10 : null
    });
  }
  for (const sid of Object.keys(bySite)) {
    bySite[sid].sort((a, b) => a.ym.localeCompare(b.ym));
  }
  return bySite;
}

async function fetchJsonSafe(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'shade355-traffic-builder/1.0' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } catch (e) {
    console.warn(`  Warning: failed to fetch ${url}: ${e.message}`);
    return null;
  }
}

async function main() {
  console.log('Building shade355 georeferenced Traffic & SCATS dataset...');

  // 1. Official 7 SCATS signal controllers (SW -> NE)
  const tscNodes = [
    { tsc: '88',  name: 'Coronation Dr & Sylvan Rd', suburb: 'Toowong',      ss: '2447', lat: -27.482451, lon: 152.996660, role: 'Upstream corridor entry' },
    { tsc: '364', name: 'Coronation Dr & Land St',   suburb: 'Auchenflower', ss: '2519', lat: -27.479779, lon: 152.998441, role: 'Upstream mid-corridor' },
    { tsc: '181', name: 'Coronation Dr & Chasely St',suburb: 'Auchenflower', ss: '2469', lat: -27.478569, lon: 152.999544, role: 'LI-LO diversion egress node' },
    { tsc: '203', name: 'Coronation Dr & Lang Parade',suburb:'Auchenflower', ss: '2475', lat: -27.475337, lon: 153.002996, role: 'Primary subject-site bottleneck (~29 m SE of 6 Lang Pde)', isSubject: true },
    { tsc: '87',  name: 'Coronation Dr & Park Rd',   suburb: 'Milton',       ss: '2446', lat: -27.473080, lon: 153.005263, role: 'Downstream Milton bottleneck' },
    { tsc: '188', name: 'Coronation Dr & Cribb St',  suburb: 'Milton',       ss: '2473', lat: -27.470588, lon: 153.008411, role: 'Downstream Milton node' },
    { tsc: '221', name: 'Coronation Dr & Hale St / Go Between Br', suburb: 'Milton', ss: '2480', lat: -27.468801, lon: 153.010941, role: 'Downstream corridor exit' }
  ].map((n) => ({ ...n, xz: lonLatToXZ(n.lon, n.lat) }));

  // 2. Fetch live vegcover.com snapshots (for arm metadata + offline fallback)
  console.log('1. Fetching live vegcover.com SCATS JSON endpoints...');
  const [rtSnap, h24Snap, archSnap] = await Promise.all([
    fetchJsonSafe('https://vegcover.com/scats-realtime.json'),
    fetchJsonSafe('https://vegcover.com/scats-24h.json'),
    fetchJsonSafe('https://vegcover.com/scats-archive-summary.json')
  ]);

  if (rtSnap && rtSnap.corridor) {
    for (const n of tscNodes) {
      const match = rtSnap.corridor.find((c) => c.tsc === n.tsc);
      if (match) {
        n.arms = match.arms || [];
        n.approachLabels = match.approach_labels || {};
      }
    }
    console.log(`  Live realtime snapshot: ${rtSnap.generated_at_aest} (${rtSnap.corridor.length} TSCs)`);
  }

  // 3. Fetch official BCC SDRN road centrelines
  console.log('2. Fetching official BCC SDRN road centrelines & projecting to local XZ...');
  const byStreet = await fetchBCCRoads();
  const keyNames = Object.keys(byStreet).filter((k) => /coronation|lang parade|dunmore|chasely|sylvan|land street|park road|cribb|hale|go between|roy street/.test(k));
  console.log('  Matched BCC SDRN streets:', keyNames.join(', '));

  const coroCenter = buildCoronationCentreline(
    (byStreet['coronation drive'] && byStreet['coronation drive'].ways) || [],
    tscNodes
  );
  const tsc203 = tscNodes.find((t) => t.tsc === '203').xz;
  const tsc181 = tscNodes.find((t) => t.tsc === '181').xz;
  const tsc88  = tscNodes.find((t) => t.tsc === '88').xz;
  const tsc364 = tscNodes.find((t) => t.tsc === '364').xz;
  const tsc87  = tscNodes.find((t) => t.tsc === '87').xz;
  const tsc188 = tscNodes.find((t) => t.tsc === '188').xz;
  const tsc221 = tscNodes.find((t) => t.tsc === '221').xz;

  const langEndNW = lonLatToXZ(153.0005, -27.4736);
  const langPdeRaw = buildBestStreetChain(byStreet, /^lang parade$/i, tsc203, langEndNW);

  const dunmoreSW = lonLatToXZ(152.9975, -27.4785);
  const dunmoreNE = lonLatToXZ(153.0022, -27.4743);
  const dunmoreRaw = buildBestStreetChain(byStreet, /^dunmore terrace$/i, dunmoreNE, dunmoreSW);

  const chaselyNW = lonLatToXZ(152.9985, -27.4775);
  const chaselyRaw = buildBestStreetChain(byStreet, /^chasely street$/i, chaselyNW, tsc181);

  const sylvanRaw = buildBestStreetChain(byStreet, /^sylvan road$/i, lonLatToXZ(152.9950, -27.4815), tsc88);
  const landRaw   = buildBestStreetChain(byStreet, /^land street$/i, lonLatToXZ(152.9972, -27.4792), tsc364);
  const parkRaw   = buildBestStreetChain(byStreet, /^park road$/i, lonLatToXZ(153.0035, -27.4718), tsc87);
  const cribbRaw  = buildBestStreetChain(byStreet, /^cribb street$/i, lonLatToXZ(153.0068, -27.4692), tsc188);
  const haleRaw   = buildBestStreetChain(byStreet, /^hale street|go between/i, lonLatToXZ(153.0098, -27.4682), tsc221);
  const royRaw    = buildBestStreetChain(byStreet, /^roy street$/i, lonLatToXZ(153.0008, -27.4742), lonLatToXZ(152.9988, -27.4758));

  // Snap TSC positions onto Coronation Dr centreline s-coordinate for exact inter-node corridor segments
  for (const n of tscNodes) {
    const proj = projectPointOnPolyline(coroCenter, n.xz);
    n.coroS = Math.round(proj.s * 10) / 10;
    n.coroXZ = proj.pt;
  }

  // Compute exact micro-site geometry along Lang Parade (TSC 203 -> 6 Lang Pde -> Dunmore Tce)
  // Find Lang Pde × Dunmore Tce exact intersection point
  let langDunmorePt = lonLatToXZ(153.00180, -27.47463);
  let bestLD = Infinity;
  for (const p of langPdeRaw) {
    const pr = projectPointOnPolyline(dunmoreRaw, p);
    if (pr.dist < bestLD) {
      bestLD = pr.dist;
      langDunmorePt = pr.pt;
    }
  }
  // Find Dunmore Tce × Chasely St exact intersection point
  let dunmoreChaselyPt = lonLatToXZ(152.99882, -27.47775);
  let bestDC = Infinity;
  for (const p of chaselyRaw) {
    const pr = projectPointOnPolyline(dunmoreRaw, p);
    if (pr.dist < bestDC) {
      bestDC = pr.dist;
      dunmoreChaselyPt = pr.pt;
    }
  }

  // Project TSC 203, 6 Lang Pde driveway, and Lang × Dunmore onto Lang Parade centreline
  const pLang203 = projectPointOnPolyline(langPdeRaw, tsc203);
  const pLangDun = projectPointOnPolyline(langPdeRaw, langDunmorePt);
  const langBlockPolyline = slicePolylineByS(langPdeRaw, pLang203.s, pLangDun.s); // SE (TSC 203) -> NW (Dunmore Tce)
  const langBlockLenM = Math.round(polylineLength(langBlockPolyline) * 10) / 10;

  // Lang Parade stop-line is ~10m NW of TSC 203 intersection centre; 6 Lang Pde crossover is ~29m NW of stop-line (~39m from TSC 203 centre)
  // Cross-check against geocoded 6 Lang Pde (-27.475187, 153.002485)
  const drivewayGeocoded = lonLatToXZ(153.002485, -27.475187);
  const pDrivewayOnLang = projectPointOnPolyline(langBlockPolyline, drivewayGeocoded);
  // Stop-line offset from intersection centre along Lang Parade (~11m NW of Coronation Dr centreline)
  const stopLineS = Math.min(12.0, Math.max(8.0, pDrivewayOnLang.s - 29.0));
  const drivewayS = stopLineS + 29.0; // Exact 29.0m setback from TSC 203 stop-line per Colliers TER / Technical Review
  const stopLinePt = samplePolylineAtS(langBlockPolyline, stopLineS);
  const drivewayRoadPt = samplePolylineAtS(langBlockPolyline, drivewayS);

  // Unit vectors along Lang Parade (SE -> NW = westbound) and perpendicular SW (toward 355 Coro / 6 Lang Pde kerb)
  const pA = samplePolylineAtS(langBlockPolyline, Math.max(0, drivewayS - 5));
  const pB = samplePolylineAtS(langBlockPolyline, Math.min(langBlockLenM, drivewayS + 5));
  const lLen = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]) || 1;
  const langWB = [(pB[0] - pA[0]) / lLen, (pB[1] - pA[1]) / lLen]; // SE -> NW
  // Left of WB vector in (X right, Z down-south) is SW (into 355 Coro site): (-langWB[1], langWB[0])? Let's verify sign!
  // langWB points NW: x < 0, z < 0. SW points x < 0, z > 0.
  // Check: (-langWB[1], langWB[0]) = (+, -) -> NE! So SW = (langWB[1], -langWB[0]) = (-, +) -> SW!
  const langSW = [langWB[1], -langWB[0]]; // Points toward 6 Lang Pde / 355 Coro SW kerb
  const langNE = [-langWB[1], langWB[0]]; // Points toward opposite NE 3-lane eastbound approach

  // Exact LI-LO Outbound Diversion Polyline: 6 Lang Pde -> NW Lang Pde -> SW Dunmore Tce -> SE Chasely St -> TSC 181
  const legLangWB = slicePolylineByS(langBlockPolyline, drivewayS, langBlockLenM);
  const pDunStart = projectPointOnPolyline(dunmoreRaw, langDunmorePt);
  const pDunEnd   = projectPointOnPolyline(dunmoreRaw, dunmoreChaselyPt);
  const legDunmoreSB = slicePolylineByS(dunmoreRaw, pDunStart.s, pDunEnd.s);
  const pChasStart = projectPointOnPolyline(chaselyRaw, dunmoreChaselyPt);
  const pChasEnd   = projectPointOnPolyline(chaselyRaw, tsc181);
  const legChaselySE = slicePolylineByS(chaselyRaw, pChasStart.s, pChasEnd.s);
  const liloSpilloverRoute = [...legLangWB, ...legDunmoreSB.slice(1), ...legChaselySE.slice(1)];

  console.log(`  Lang Pde block length (TSC 203 -> Dunmore Tce): ${langBlockLenM} m (stop-line s=${stopLineS.toFixed(1)}m, 6 Lang Pde s=${drivewayS.toFixed(1)}m)`);
  console.log(`  LI-LO Spillover route length (6 Lang -> Dunmore -> Chasely -> TSC 181): ${Math.round(polylineLength(liloSpilloverRoute))} m`);

  // 4. Fetch official BCC Monthly Key Corridor Performance (2019-2026)
  console.log('3. Fetching official BCC 2019-2026 Monthly Corridor Performance (Site IDs 1, 10, 11)...');
  const bccMonthly = await fetchBCCMonthlyCorridors();
  console.log(`  BCC monthly rows: Coro=${bccMonthly['1'].length}, Milton=${bccMonthly['10'].length}, Moggill=${bccMonthly['11'].length}`);

  // 5. Verified Empirical Reference Tables from Traffic_Impact_Technical_Review_355_Coronation_Drive.pdf
  const audit2Dec1711 = {
    label: 'Wed 2 Dec 2026 · 17:10–17:11 AEST (Technical Review Table 5)',
    recordedAest: '2026-12-02T17:11:00+10:00',
    source: 'BCC Open Data Live SCATS (traffic-data-at-intersection), audited in Technical Review Table 5 & p.13',
    corridor: [
      { tsc: '88',  ct: 115, max_ds: 99,  mean_ds: 69.5, mf_vph: 3162, rf_vph: 4163, regime: 'AT CAPACITY' },
      { tsc: '364', ct: 115, max_ds: 59,  mean_ds: 38.1, mf_vph: 2066, rf_vph: 1847, regime: 'BELOW CAPACITY' },
      { tsc: '181', ct: 116, max_ds: 95,  mean_ds: 70.0, mf_vph: 3662, rf_vph: 4966, regime: 'AT CAPACITY' },
      { tsc: '203', ct: 150, max_ds: 146, mean_ds: 111.0, mf_vph: 4176, rf_vph: 7368, regime: 'SEVERE OVERSATURATION', is_subject: true },
      { tsc: '87',  ct: 150, max_ds: 141, mean_ds: 97.3, mf_vph: 2784, rf_vph: 4728, regime: 'SEVERE OVERSATURATION' },
      { tsc: '188', ct: 150, max_ds: 119, mean_ds: 81.2, mf_vph: 4512, rf_vph: 5904, regime: 'OVERSATURATED' },
      { tsc: '221', ct: 150, max_ds: 95,  mean_ds: 90.6, mf_vph: 2424, rf_vph: 3288, regime: 'AT CAPACITY' }
    ],
    // Exact lane-by-lane detector records from Technical Review Figure 5 Panel B (Wed 2 Dec 2026, 17:11 AEST, ct=150s)
    // Sum verification: mf=174 veh/cyc (4,176 vph), rf=307 veh/cyc (7,368 vph), mean DS across 9 lanes = 999/9 = 111.0% EXACT!
    tsc203Approaches: [
      {
        lane: 'SA-523', label: 'Coronation Dr NB Thru (inbound)', ct: 150, max_ds: 128, regime: 'SEVERE OVERSATURATION',
        measured_vph: 1656, reconstituted_vph: 4176, max_residual_queue_m: 210.0,
        note: 'Consecutive severe oversaturation: 135–137% DS at 17:08 AEST; 126–128% DS at 17:11 AEST across all 3 inbound lanes (Figure 5B).',
        lanes: [
          { lane_idx: 1, ds: 127, mf: 23, rf: 58, residual_veh: 35, residual_queue_m: 210.0, loop_fault: false },
          { lane_idx: 2, ds: 126, mf: 22, rf: 57, residual_veh: 35, residual_queue_m: 210.0, loop_fault: false },
          { lane_idx: 3, ds: 128, mf: 24, rf: 59, residual_veh: 35, residual_queue_m: 210.0, loop_fault: false }
        ]
      },
      {
        lane: 'SA-524', label: 'Coronation Dr SB Thru (outbound)', ct: 150, max_ds: 86, regime: 'BELOW CAPACITY',
        measured_vph: 1920, reconstituted_vph: 1968, max_residual_queue_m: 12.0,
        note: 'Two outbound arterial lanes toward Toowong (L1: 86% DS mf/rf 39/41; L2: 75% DS mf/rf 41/41, Figure 5B).',
        lanes: [
          { lane_idx: 1, ds: 86, mf: 39, rf: 41, residual_veh: 2, residual_queue_m: 12.0, loop_fault: false },
          { lane_idx: 2, ds: 75, mf: 41, rf: 41, residual_veh: 0, residual_queue_m: 0.0, loop_fault: false }
        ]
      },
      {
        lane: 'SA-525', label: 'Coronation Dr SB -> Lang Pde RT', ct: 150, max_ds: 92, regime: 'AT CAPACITY',
        measured_vph: 240, reconstituted_vph: 240, max_residual_queue_m: 0.0,
        note: 'Primary legal feeder into 6 Lang Parade Left-In; surged from 54% DS (17:08) to 92% DS (17:11, mf/rf 10/10, Figure 5B).',
        lanes: [
          { lane_idx: 1, ds: 92, mf: 10, rf: 10, residual_veh: 0, residual_queue_m: 0.0, loop_fault: false }
        ]
      },
      {
        lane: 'SA-526', label: 'Lang Pde EB Left-Turn', ct: 150, max_ds: 146, regime: 'SEVERE OVERSATURATION',
        measured_vph: 240, reconstituted_vph: 864, max_residual_queue_m: 84.0,
        note: 'Dual EB left-turn opposite 6 Lang Pde: cleared only mf1=4, mf2=6 against rf1=18, rf2=18 -> 12–14 stranded veh/lane (~72–84 m queue, Figure 5B).',
        lanes: [
          { lane_idx: 1, ds: 146, mf: 4, rf: 18, residual_veh: 14, residual_queue_m: 84.0, loop_fault: false },
          { lane_idx: 2, ds: 138, mf: 6, rf: 18, residual_veh: 12, residual_queue_m: 72.0, loop_fault: false }
        ]
      },
      {
        lane: 'SA-527', label: 'Lang Pde EB Right-Turn', ct: 150, max_ds: 81, regime: 'BELOW CAPACITY',
        measured_vph: 120, reconstituted_vph: 120, max_residual_queue_m: 0.0,
        note: 'Lang Parade EB right-turn lane toward Toowong (81% DS, mf/rf 5/5, Figure 5B).',
        lanes: [
          { lane_idx: 1, ds: 81, mf: 5, rf: 5, residual_veh: 0, residual_queue_m: 0.0, loop_fault: false }
        ]
      }
    ]
  };

  // Table 4: Google Directions API Granular Micro-Segment Congestion Matrix
  const googleSegments = [
    { id: 'coro_nb_full', name: 'Coronation Dr NB (Full BCC Corridor)', lenM: 2551, ffSec: 252, ffKmh: 36.4, amBestSec: 653, amPessSec: 1056, amTtiBest: 2.59, amTtiPess: 4.19, pmBestSec: 592, pmPessSec: 985, liveSec: 599, liveKmh: 19.4, note: 'Live 17:21 router diverted off Coro Dr onto Chasely/Lang/Roy St (3,236 m rat-run).' },
    { id: 'coro_sb_full', name: 'Coronation Dr SB (Full BCC Corridor)', lenM: 3143, ffSec: 319, ffKmh: 35.5, amBestSec: 481, amPessSec: 755, amTtiBest: 1.51, amTtiPess: 2.37, pmBestSec: 549, pmPessSec: 868, liveSec: 559, liveKmh: 19.5 },
    { id: 'coro_sb_local', name: 'Coronation Dr SB (Park Rd -> Sylvan Rd)', lenM: 1359, ffSec: 91, ffKmh: 53.8, amBestSec: 145, amPessSec: 236, amTtiBest: 1.59, amTtiPess: 2.59, pmBestSec: 162, pmPessSec: 275, liveSec: 152, liveKmh: 32.2 },
    { id: 'lang_eb_104', name: 'Lang Parade EB Queue Block (Opp. 6 Lang Pde)', lenM: 104, ffSec: 23, ffKmh: 16.3, amBestSec: 36, amPessSec: 55, amTtiBest: 1.57, amTtiPess: 2.39, pmBestSec: 36, pmPessSec: 48, liveSec: 94, liveKmh: 4.0, critical: true, note: '94 s for 104 m (3.98 km/h) live PM peak — slower than walking speed.' },
    { id: 'lang_eb_merge', name: 'Lang Parade EB -> Coro Dr Inbound Merge', lenM: 410, ffSec: 56, ffKmh: 26.4, amBestSec: 167, amPessSec: 243, amTtiBest: 2.98, amTtiPess: 4.34, pmBestSec: 153, pmPessSec: 241, liveSec: 309, liveKmh: 4.8, critical: true, note: 'Over 5 minutes to travel 410 m in live PM peak.' },
    { id: 'lang_wb_104', name: 'Lang Parade WB (Site Entry Approach)', lenM: 104, ffSec: 20, ffKmh: 18.7, amBestSec: 28, amPessSec: 37, amTtiBest: 1.40, amTtiPess: 1.85, pmBestSec: 24, pmPessSec: 32, liveSec: 11, liveKmh: 34.0 },
    { id: 'lilo_dunmore', name: 'LI-LO Spillover (Dunmore Tce -> Chasely St)', lenM: 619, ffSec: 90, ffKmh: 24.8, amBestSec: 113, amPessSec: 158, amTtiBest: 1.26, amTtiPess: 1.76, pmBestSec: 122, pmPessSec: 172, liveSec: 141, liveKmh: 15.8, critical: true, note: 'Undivided residential street with parking both sides; absorbs 100% of 355 Coro exits.' }
  ];

  // Table 3: Verified Annual BCC Summary + 2015-2019 Legacy Speed Benchmarks
  const bccAnnualTable3 = [
    { year: 2019, months: 12, meanAwt: 71771, peakAwt: 74056, amVph: 4919, pmVph: 4632, amTt: 524, pmTt: 302, amSpd: 18.8, pmSpd: 31.6 },
    { year: 2020, months: 12, meanAwt: 64429, peakAwt: 72241, amVph: 4522, pmVph: 4273, amTt: 412, pmTt: 290, amSpd: 25.4, pmSpd: 32.8 },
    { year: 2021, months: 12, meanAwt: 68002, peakAwt: 72931, amVph: 4702, pmVph: 4381, amTt: 557, pmTt: 834, amSpd: 18.3, pmSpd: 16.6 },
    { year: 2022, months: 12, meanAwt: 65874, peakAwt: 69718, amVph: 4586, pmVph: 4255, amTt: 436, pmTt: 1085, amSpd: 22.7, pmSpd: 9.0 },
    { year: 2023, months: 12, meanAwt: 67446, peakAwt: 70797, amVph: 4698, pmVph: 4396, amTt: 478, pmTt: 1083, amSpd: 20.4, pmSpd: 8.8 },
    { year: 2024, months: 12, meanAwt: 69276, peakAwt: 71947, amVph: 4735, pmVph: 4446, amTt: 463, pmTt: 526, amSpd: 21.2, pmSpd: 19.5 },
    { year: 2025, months: 12, meanAwt: 70176, peakAwt: 73928, amVph: 4786, pmVph: 4524, amTt: 438, pmTt: 528, amSpd: 22.3, pmSpd: 18.4 },
    { year: 2026, months: 10, meanAwt: 72026, peakAwt: 76814, amVph: 4786, pmVph: 4672, amTt: 493, pmTt: 427, amSpd: 19.8, pmSpd: 22.4 }
  ];

  // Compact offline fallback snapshots (trim archive-summary slightly if huge, keeping all cohorts/peak_events/audit)
  const compactArchiveOffline = archSnap ? {
    generated_at_aest: archSnap.generated_at_aest,
    audit: archSnap.audit,
    corridor_peak_summary: archSnap.corridor_peak_summary,
    daily_peaks: archSnap.daily_peaks,
    peak_events: archSnap.peak_events,
    // Keep only 'All' and 'Tue-Thu' diurnal_15min offline to save space (online loads full file)
    diurnal_15min: {
      All: archSnap.diurnal_15min?.All || {},
      'Tue-Thu': archSnap.diurnal_15min?.['Tue-Thu'] || {}
    }
  } : null;

  const trafficData = {
    meta: {
      generatedAt: new Date().toISOString(),
      daRef: 'BCC Ref A006954430 / P&E Court Appeal BD3582.26',
      reportSource: 'Traffic_Impact_Technical_Review_355_Coronation_Drive.pdf (2 Dec 2026)',
      endpoints: {
        realtime: 'https://vegcover.com/scats-realtime.json',
        h24: 'https://vegcover.com/scats-24h.json',
        archiveSummary: 'https://vegcover.com/scats-archive-summary.json',
        bccLiveScats: 'https://data.brisbane.qld.gov.au/api/explore/v2.1/catalog/datasets/traffic-data-at-intersection/records',
        bccMonthlyCorridor: 'https://data.brisbane.qld.gov.au/api/explore/v2.1/catalog/datasets/traffic-management-key-corridor-monthly-performance-report/records'
      }
    },
    tscNodes,
    roads: {
      coronationDr: coroCenter,
      langParade: langPdeRaw,
      langBlock: langBlockPolyline,
      dunmoreTce: dunmoreRaw,
      chaselySt: chaselyRaw,
      liloSpillover: liloSpilloverRoute,
      sideStreets: {
        '88': sylvanRaw,
        '364': landRaw,
        '181': chaselyRaw,
        '203': langPdeRaw,
        '87': parkRaw,
        '188': cribbRaw,
        '221': haleRaw,
        roy: royRaw
      }
    },
    siteGeometry: {
      tsc203XZ: tsc203,
      stopLineXZ: stopLinePt,
      drivewayRoadXZ: drivewayRoadPt,
      langDunmoreXZ: langDunmorePt,
      dunmoreChaselyXZ: dunmoreChaselyPt,
      langBlockLenM,
      stopLineS: Math.round(stopLineS * 10) / 10,
      drivewayS: Math.round(drivewayS * 10) / 10,
      setbackFromStopLineM: 29.0,
      signalInfluenceRadiusM: 100.0,
      langWB,
      langSW,
      langNE,
      // 299 Coronation Drive (~280m NE cumulative infill reference)
      coro299XZ: lonLatToXZ(153.00492, -27.47356),
      // 8 Dunmore Terrace (Linear Apartments) & 24 Dunmore Terrace (Coronation Towers)
      linear8DunmoreXZ: lonLatToXZ(153.00208, -27.47548),
      coroTowers24XZ: lonLatToXZ(153.00050, -27.47652)
    },
    // Locked strictly to documented Existing Baseline vs Approved DA A006954430 (90 units, 171 bays)
    daParameters: {
      existingDwellings: 13,
      existingPeakVph: 4,
      approvedUnits: 90,
      units2Bed: 36,
      units3Bed: 54,
      residentBays: 158,
      residentBaysMinCityFrame: 111,
      visitorBaysApproved: 13,
      visitorBaysRequiredAO12: 14,
      totalBays: 171,
      removedPublicCarBays: 2,
      removedPublicMotoBays: 2,
      tapsRequiredQueueM: 36.0,
      tapsRequiredQueueCars: 6,
      approvedQueueM: 6.0, // < 6.0 m (1 car)
      approvedQueueCars: 1,
      queueDeficitPct: 83.3,
      sidraTriggerVph: 25,
      signalSetbackTriggerM: 100,
      actualSetbackM: 29,
      amSplitIn: 0.25,
      amSplitOut: 0.75,
      pmSplitIn: 0.61,
      pmSplitOut: 0.39,
      defaultTauSec: 45,
      dunmoreBaselineRefLow: 120,
      dunmoreBaselineRefMid: 160,
      dunmoreBaselineRefHigh: 200,
      rcvLengthM: 10.235,
      mrvLengthM: 8.8,
      wbCarriagewayWidthM: 6.6,
      demandScenarios: [
        { id: 'colliers',  short: '0.30 Colliers',  label: 'Colliers TER (Adopted — RMS 2013 Inner-Sydney)', rate: 0.30, grossVph: 27, netVph: 23, amOut: 20, pmIn: 16, spillsHr45: 2.9, spillPct45: 18 },
        { id: 'rms3bed',   short: '0.40 RMS 3-Bed', label: 'RMS / BCC Adjusted (60% 3-Bed, 1.76 bays/unit)', rate: 0.40, grossVph: 36, netVph: 32, amOut: 27, pmIn: 22, spillsHr45: 5.3, spillPct45: 24 },
        { id: 'austroads', short: '0.50 Austroads', label: 'Austroads / Car-Rich High-Density (Mid-Range)',  rate: 0.50, grossVph: 45, netVph: 41, amOut: 34, pmIn: 27, spillsHr45: 7.7, spillPct45: 29 },
        { id: 'bayrate',   short: '0.60 Bay Rate',  label: 'Parking-Bay Utilisation (0.316 vph/bay × 171)',  rate: 0.60, grossVph: 54, netVph: 50, amOut: 40, pmIn: 33, spillsHr45: 11.2, spillPct45: 34 }
      ]
    },
    audit2Dec1711,
    googleSegments,
    bccHistory: {
      annualTable3: bccAnnualTable3,
      legacy2015_2019PmSpeedKmh: 33.1,
      cagrCoro2022_2026: 2.25,
      cagrCoroR2: 0.9916,
      cagrMilton2022_2026: 0.21,
      cagrMoggill2022_2026: 3.48,
      monthly: bccMonthly
    },
    // Table 7: Calibrated 2026-2038 Corridor Forecast & Static-Phasing Background Sensitivity
    forecastTable7: {
      bpr: { corridorKm: 2.64, t0Sec: 190, capacityVph: 4600, baseAwt2026: 72026, baseAmVph2026: 4786 },
      akcelik: { cycleSec: 150, gc: 0.15, baseX0: 0.92, capVph: 520, blockLimitM: 104 },
      growthBands: [
        { id: 'low', label: 'Low / Constrained (1.0% p.a.)', rate: 0.010 },
        { id: 'central', label: 'Central Strategic (1.8% p.a.)', rate: 0.018 },
        { id: 'empirical', label: 'Empirical Post-COVID (2.26% p.a.)', rate: 0.0226 }
      ],
      rows: [
        { band: 'low', year: 2026, awt: 72026, amVph: 4786, spdNB: 19.8, spd355: 19.8, spdCum: 19.8, langX: 0.92, langQ95: 53 },
        { band: 'low', year: 2028, awt: 73474, amVph: 4882, spdNB: 18.9, spd355: 18.5, spdCum: 18.2, langX: 0.94, langQ95: 54 },
        { band: 'low', year: 2032, awt: 76457, amVph: 5080, spdNB: 17.1, spd355: 16.7, spdCum: 15.4, langX: 0.98, langQ95: 56 },
        { band: 'low', year: 2038, awt: 81161, amVph: 5393, spdNB: 14.5, spd355: 14.2, spdCum: 13.1, langX: 1.04, langQ95: 81 },
        { band: 'central', year: 2026, awt: 72026, amVph: 4786, spdNB: 19.8, spd355: 19.8, spdCum: 19.8, langX: 0.92, langQ95: 53 },
        { band: 'central', year: 2028, awt: 74643, amVph: 4960, spdNB: 18.1, spd355: 17.8, spdCum: 17.5, langX: 0.95, langQ95: 55 },
        { band: 'central', year: 2032, awt: 80164, amVph: 5327, spdNB: 15.0, spd355: 14.7, spdCum: 13.6, langX: 1.02, langQ95: 73 },
        { band: 'central', year: 2038, awt: 89221, amVph: 5929, spdNB: 10.9, spd355: 10.7, spdCum: 9.9,  langX: 1.14, langQ95: 145 },
        { band: 'empirical', year: 2026, awt: 72026, amVph: 4786, spdNB: 19.8, spd355: 19.8, spdCum: 19.8, langX: 0.92, langQ95: 53 },
        { band: 'empirical', year: 2028, awt: 75319, amVph: 5005, spdNB: 17.7, spd355: 17.4, spdCum: 17.1, langX: 0.96, langQ95: 56 },
        { band: 'empirical', year: 2032, awt: 82362, amVph: 5473, spdNB: 13.9, spd355: 13.6, spdCum: 12.5, langX: 1.05, langQ95: 90 },
        { band: 'empirical', year: 2038, awt: 94181, amVph: 6258, spdNB: 9.2,  spd355: 9.0,  spdCum: 8.3,  langX: 1.20, langQ95: 184 }
      ]
    },
    offlineSnapshots: {
      realtime: rtSnap ? {
        generated_at_aest: rtSnap.generated_at_aest,
        window_hours: rtSnap.window_hours,
        health: rtSnap.health,
        corridor: rtSnap.corridor,
        // Keep last 40 points per TSC offline to keep traffic-data.js snappy
        timeseries: {
          corridor_by_tsc: Object.fromEntries(
            Object.entries(rtSnap.timeseries?.corridor_by_tsc || {}).map(([k, v]) => [k, v.slice(-40)])
          ),
          tsc203_approaches: Object.fromEntries(
            Object.entries(rtSnap.timeseries?.tsc203_approaches || {}).map(([k, v]) => [k, v.slice(-40)])
          ),
          tsc181_approaches: Object.fromEntries(
            Object.entries(rtSnap.timeseries?.tsc181_approaches || {}).map(([k, v]) => [k, v.slice(-40)])
          ),
          tsc87_approaches: Object.fromEntries(
            Object.entries(rtSnap.timeseries?.tsc87_approaches || {}).map(([k, v]) => [k, v.slice(-40)])
          ),
          approach_labels: rtSnap.timeseries?.approach_labels || {}
        }
      } : null,
      h24: h24Snap || null,
      archiveSummary: compactArchiveOffline
    }
  };

  const jsOut = 'window.TRAFFIC_DATA = ' + JSON.stringify(trafficData) + ';\n';
  fs.writeFileSync(OUT_PATH, jsOut);
  console.log(`Wrote ${OUT_PATH} (${(jsOut.length / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
