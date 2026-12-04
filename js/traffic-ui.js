/**
 * 3D Traffic & SCATS Corridor Visualiser & Engineering Inspector for shade355
 *
 * 100% Fact-Based Presentation Standard:
 *  - Every metric & 3D layer is explicitly badged: OBSERVED | DA / CODE | ANALYTICAL MODEL
 *  - Before vs. After comparison is locked strictly to documented Existing Baseline
 *    (13 dwellings, 4 vph) vs. Approved DA A006954430 (23 storeys, 90 units, 171 bays).
 *  - Live 3-tier SCATS feeds: vegcover.com (6h realtime + 24h 5-min + multi-week archive)
 *    with automatic direct BCC Open Data API fallback & offline snapshot resilience.
 */
(function (global) {
  'use strict';

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function dist2D(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  }

  function polylineLength(pts) {
    let l = 0;
    for (let i = 1; i < pts.length; i++) l += dist2D(pts[i - 1], pts[i]);
    return l;
  }

  // Subdivide polyline so ribbon vertices hug the 0.5m LiDAR DEM cleanly without clipping
  function subdividePolyline(pts, maxStepM = 6.0) {
    if (!pts || pts.length < 2) return pts || [];
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const d = dist2D(a, b);
      const n = Math.max(1, Math.ceil(d / maxStepM));
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    return out;
  }

  function samplePolyline(pts, sTarget) {
    if (!pts || pts.length < 2) return { x: 0, z: 0, tx: 1, tz: 0 };
    if (sTarget <= 0) {
      const dx = pts[1][0] - pts[0][0], dz = pts[1][1] - pts[0][1];
      const len = Math.hypot(dx, dz) || 1;
      return { x: pts[0][0], z: pts[0][1], tx: dx / len, tz: dz / len };
    }
    let cum = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (cum + len >= sTarget && len > 1e-6) {
        const t = (sTarget - cum) / len;
        return { x: a[0] + dx * t, z: a[1] + dz * t, tx: dx / len, tz: dz / len };
      }
      cum += len;
    }
    const n = pts.length;
    const dx = pts[n - 1][0] - pts[n - 2][0], dz = pts[n - 1][1] - pts[n - 2][1];
    const len = Math.hypot(dx, dz) || 1;
    return { x: pts[n - 1][0], z: pts[n - 1][1], tx: dx / len, tz: dz / len };
  }

  function slicePolyline(pts, s0, s1) {
    const forward = s1 >= s0;
    const lo = Math.min(s0, s1);
    const hi = Math.max(s0, s1);
    const pStart = samplePolyline(pts, lo);
    const pEnd = samplePolyline(pts, hi);
    const out = [[pStart.x, pStart.z]];
    let cum = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      cum += dist2D(pts[i - 1], pts[i]);
      if (cum > lo + 0.5 && cum < hi - 0.5) out.push(pts[i]);
    }
    out.push([pEnd.x, pEnd.z]);
    return forward ? out : out.reverse();
  }

  // Offset a polyline laterally: right-hand normal of (tx, tz) in XZ (+X east, +Z south) is (-tz, tx)
  function offsetPolyline(pts, offsetM) {
    if (!pts || pts.length < 2 || Math.abs(offsetM) < 1e-4) return pts;
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(pts.length - 1, i + 1)];
      const dx = pNext[0] - pPrev[0], dz = pNext[1] - pPrev[1];
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len, nz = dx / len;
      out.push([pts[i][0] + nx * offsetM, pts[i][1] + nz * offsetM]);
    }
    return out;
  }

  function createSpriteLabel(THREE, lines, borderColor = '#38bdf8', bgColor = 'rgba(11,17,32,0.92)') {
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 112;
    const ctx = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.renderOrder = 25;

    function redraw(newLines, newBorder) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const r = 16;
      const w = canvas.width - 8, h = canvas.height - 8;
      ctx.fillStyle = bgColor;
      ctx.strokeStyle = newBorder || borderColor;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(4, 4, w, h, r);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 26px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(newLines[0] || '', canvas.width / 2, 34);

      ctx.fillStyle = newBorder || '#38bdf8';
      ctx.font = 'bold 28px Consolas, monospace';
      ctx.fillText(newLines[1] || '', canvas.width / 2, 68);

      if (newLines[2]) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '600 18px "Segoe UI", system-ui, sans-serif';
        ctx.fillText(newLines[2], canvas.width / 2, 95);
      }
      tex.needsUpdate = true;
    }

    redraw(lines, borderColor);
    sprite.userData.redraw = redraw;
    return sprite;
  }

  global.initTrafficUI = function initTrafficUI(ctx) {
    const {
      THREE,
      scene,
      camera,
      shadingEngine,
      trafficData,
      getAppState,
      setProposedScenario,
      flyTo
    } = ctx;

    if (!global.TrafficEngine || !trafficData) return null;

    const engine = new global.TrafficEngine(trafficData);
    const TE = global.TrafficEngine;

    const tState = {
      active: false,
      dataMode: 'live',          // 'live' | 'h24' | 'audit2dec' | 'diurnal' | 'horizon'
      h24Idx: null,
      h24Playing: false,
      h24Accum: 0,
      diurnalCohort: 'All',
      diurnalBucket: '08:00',
      diurnalStat: 'p95',
      horizonYear: 2028,
      horizonBand: 'central',
      horizonCumul: 'plus355',

      // Locked strictly to Existing Baseline vs Approved DA (90 units / 171 bays)
      isAfter: true,
      demandScenario: 'austroads', // 'colliers' | 'rms3bed' | 'austroads' | 'bayrate'
      tauSec: 45,

      selectedTsc: '203',

      // 3D Layer toggles
      showRibbons: true,
      showVehicles: true,
      showQueues: true,
      showSignalRing: true,
      showMicroSite: true,
      showSpillover: true,

      // Operational deterministic event replays
      activeReplay: null, // null | 'rcv' | 'spillback'
      replayClock: 0,
      spillbackCompareCompliant: false,

      snapshot: null,
      beforeAfter: null,
      pollTimer: null
    };

    // ==================== 3D SCENE ROOT GROUP ====================
    const trafficGroup = new THREE.Group();
    trafficGroup.visible = false;
    scene.add(trafficGroup);

    function demY(x, z, lift = 0.55) {
      return shadingEngine.sampleDem(x, z) + lift;
    }

    // Build a terrain-draped flat ribbon Mesh along an XZ polyline
    function buildRibbonMesh(rawPts, widthM, liftM, colorHex, opacity = 0.85) {
      const pts = subdividePolyline(rawPts, 6.0);
      if (pts.length < 2) return null;
      const halfW = widthM * 0.5;
      const positions = [];
      const indices = [];
      for (let i = 0; i < pts.length; i++) {
        const pPrev = pts[Math.max(0, i - 1)];
        const pNext = pts[Math.min(pts.length - 1, i + 1)];
        const dx = pNext[0] - pPrev[0], dz = pNext[1] - pPrev[1];
        const len = Math.hypot(dx, dz) || 1;
        const nx = -dz / len, nz = dx / len;
        const lx = pts[i][0] - nx * halfW, lz = pts[i][1] - nz * halfW;
        const rx = pts[i][0] + nx * halfW, rz = pts[i][1] + nz * halfW;
        positions.push(lx, demY(lx, lz, liftM), lz);
        positions.push(rx, demY(rx, rz, liftM), rz);
        if (i < pts.length - 1) {
          const base = i * 2;
          indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 4;
      return mesh;
    }

    // Build a draped 3D extruded prism strip (used for standing queue envelopes & parking bays)
    function buildExtrudedStrip(rawPts, widthM, heightM, liftM, colorHex, opacity = 0.78) {
      const pts = subdividePolyline(rawPts, 4.0);
      if (pts.length < 2) return null;
      const halfW = widthM * 0.5;
      const pos = [];
      const idx = [];
      // 4 vertices per cross-section: botL(0), botR(1), topL(2), topR(3)
      for (let i = 0; i < pts.length; i++) {
        const pPrev = pts[Math.max(0, i - 1)];
        const pNext = pts[Math.min(pts.length - 1, i + 1)];
        const dx = pNext[0] - pPrev[0], dz = pNext[1] - pPrev[1];
        const len = Math.hypot(dx, dz) || 1;
        const nx = -dz / len, nz = dx / len;
        const lx = pts[i][0] - nx * halfW, lz = pts[i][1] - nz * halfW;
        const rx = pts[i][0] + nx * halfW, rz = pts[i][1] + nz * halfW;
        const yl = demY(lx, lz, liftM);
        const yr = demY(rx, rz, liftM);
        pos.push(
          lx, yl, lz,
          rx, yr, rz,
          lx, yl + heightM, lz,
          rx, yr + heightM, rz
        );
        if (i < pts.length - 1) {
          const b = i * 4, n = (i + 1) * 4;
          // Top face
          idx.push(b + 2, b + 3, n + 2, b + 3, n + 3, n + 2);
          // Left side
          idx.push(b, b + 2, n, b + 2, n + 2, n);
          // Right side
          idx.push(b + 1, n + 1, b + 3, b + 3, n + 1, n + 3);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: 0.35,
        transparent: true,
        opacity,
        roughness: 0.4,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 8;
      return mesh;
    }

    function buildDrapedLine(rawPts, liftM, colorHex, opacity = 0.9, dashed = false) {
      const pts = subdividePolyline(rawPts, 4.0);
      const vecs = pts.map(([x, z]) => new THREE.Vector3(x, demY(x, z, liftM), z));
      const geo = new THREE.BufferGeometry().setFromPoints(vecs);
      const mat = dashed
        ? new THREE.LineDashedMaterial({ color: colorHex, dashSize: 4, gapSize: 3, transparent: true, opacity })
        : new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity });
      const line = new THREE.Line(geo, mat);
      if (dashed) line.computeLineDistances();
      line.renderOrder = 10;
      return line;
    }

    function buildRectBox(cx, cz, ux, uz, vx, vz, lenU, lenV, heightM, liftM, colorHex, opacity = 0.8) {
      const geo = new THREE.BoxGeometry(lenU, heightM, lenV);
      const mat = new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: 0.25,
        transparent: true,
        opacity,
        roughness: 0.5,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(cx, demY(cx, cz, liftM + heightM * 0.5), cz);
      // Orient local +X along (ux, uz)
      mesh.rotation.y = Math.atan2(-uz, ux);
      mesh.renderOrder = 9;
      return mesh;
    }

    // ==================== 1. CORRIDOR RIBBONS ====================
    const ribbonGroup = new THREE.Group();
    trafficGroup.add(ribbonGroup);

    const coroPts = trafficData.roads.coronationDr;
    const coroNB = offsetPolyline(coroPts, 4.0);  // SE side: 3 lanes NB inbound
    const coroSB = offsetPolyline(coroPts, -4.0); // NW side: 2 lanes SB outbound
    const tscOrder = trafficData.tscNodes;

    // Build inter-signal NB & SB segments keyed by governing downstream TSC
    const coroSegmentMeshes = [];
    for (let i = 0; i < tscOrder.length; i++) {
      const curr = tscOrder[i];
      const prevS = i === 0 ? Math.max(0, curr.coroS - 180) : tscOrder[i - 1].coroS;
      const nextS = i === tscOrder.length - 1 ? polylineLength(coroPts) : tscOrder[i + 1].coroS;

      const nbSlice = slicePolyline(coroNB, prevS, curr.coroS);
      const nbMesh = buildRibbonMesh(nbSlice, 6.2, 0.58, 0x22c55e, 0.78);
      if (nbMesh) {
        nbMesh.userData = { tsc: curr.tsc, dir: 'NB' };
        ribbonGroup.add(nbMesh);
        coroSegmentMeshes.push(nbMesh);
      }

      const sbSlice = slicePolyline(coroSB, nextS, curr.coroS);
      const sbMesh = buildRibbonMesh(sbSlice, 4.8, 0.58, 0x22c55e, 0.74);
      if (sbMesh) {
        sbMesh.userData = { tsc: curr.tsc, dir: 'SB' };
        ribbonGroup.add(sbMesh);
        coroSegmentMeshes.push(sbMesh);
      }
    }

    // Lang Parade EB (NE side, 3 lanes approaching TSC 203) & WB (SW side, single lane fronting 6 Lang Pde)
    const sg = trafficData.siteGeometry;
    const langBlockPts = trafficData.roads.langBlock; // SE (TSC 203) -> NW (Dunmore Tce)
    const langEbPts = offsetPolyline(langBlockPts.slice().reverse(), 2.8); // NW -> SE on NE side? Let's offset explicitly by langNE!
    const langEbExact = langBlockPts.slice().reverse().map(([x, z]) => [x + sg.langNE[0] * 3.0, z + sg.langNE[1] * 3.0]);
    const langWbExact = langBlockPts.map(([x, z]) => [x + sg.langSW[0] * 2.8, z + sg.langSW[1] * 2.8]);

    const langEbRibbon = buildRibbonMesh(langEbExact, 5.4, 0.62, 0xf43f5e, 0.85);
    if (langEbRibbon) ribbonGroup.add(langEbRibbon);

    const langWbRibbon = buildRibbonMesh(langWbExact, 3.8, 0.60, 0x38bdf8, 0.72);
    if (langWbRibbon) ribbonGroup.add(langWbRibbon);

    // Side-street approach stubs for other TSCs
    const sideStubMeshes = {};
    for (const tid of ['88', '364', '181', '87', '188', '221']) {
      const raw = trafficData.roads.sideStreets?.[tid];
      if (!raw || raw.length < 2) continue;
      const totalL = polylineLength(raw);
      const stub = slicePolyline(raw, Math.max(0, totalL - 120), totalL);
      const mesh = buildRibbonMesh(stub, 4.5, 0.56, 0x38bdf8, 0.68);
      if (mesh) {
        ribbonGroup.add(mesh);
        sideStubMeshes[tid] = mesh;
      }
    }

    // ==================== 2. 7 INTERACTIVE 3D SIGNAL BEACONS ====================
    const beaconGroup = new THREE.Group();
    trafficGroup.add(beaconGroup);
    const tscBeacons = new Map();
    const beaconPickTargets = [];

    for (const node of tscOrder) {
      const [x, z] = node.xz;
      const gy = shadingEngine.sampleDem(x, z);
      const g = new THREE.Group();

      // Base glowing halo ring on road intersection
      const ringGeo = new THREE.RingGeometry(node.isSubject ? 10 : 7.5, node.isSubject ? 13.5 : 10, 32);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: node.isSubject ? 0xf43f5e : 0x38bdf8,
        transparent: true,
        opacity: 0.82,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.set(x, gy + 0.78, z);
      ring.renderOrder = 12;
      g.add(ring);

      // Vertical mast
      const mastH = node.isSubject ? 36 : 26;
      const mastGeo = new THREE.CylinderGeometry(0.65, 0.9, mastH, 10);
      const mastMat = new THREE.MeshStandardMaterial({
        color: node.isSubject ? 0xf43f5e : 0x38bdf8,
        emissive: node.isSubject ? 0xf43f5e : 0x38bdf8,
        emissiveIntensity: 0.45,
        roughness: 0.35
      });
      const mast = new THREE.Mesh(mastGeo, mastMat);
      mast.position.set(x, gy + mastH * 0.5 + 0.6, z);
      mast.userData.tsc = node.tsc;
      g.add(mast);
      beaconPickTargets.push(mast);

      // Clickable invisible cylinder for generous picking
      const hitGeo = new THREE.CylinderGeometry(16, 16, mastH + 18, 12);
      const hitMat = new THREE.MeshBasicMaterial({ visible: false });
      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.position.set(x, gy + mastH * 0.5 + 6, z);
      hitMesh.userData.tsc = node.tsc;
      g.add(hitMesh);
      beaconPickTargets.push(hitMesh);

      // Floating high-DPI badge
      const sprite = createSpriteLabel(
        THREE,
        [node.isSubject ? `★ TSC ${node.tsc} · LANG PDE` : `TSC ${node.tsc}`, '—% DS', node.suburb],
        node.isSubject ? '#f43f5e' : '#38bdf8'
      );
      sprite.position.set(x, gy + mastH + 10, z);
      sprite.scale.set(node.isSubject ? 54 : 44, node.isSubject ? 17 : 14, 1);
      g.add(sprite);

      beaconGroup.add(g);
      tscBeacons.set(node.tsc, { group: g, ring, mast, sprite, node, mastH });
    }

    // ==================== 3. SCALED STANDING QUEUE ENVELOPES ====================
    const queueGroup = new THREE.Group();
    trafficGroup.add(queueGroup);

    function rebuildQueueEnvelopes(snap) {
      while (queueGroup.children.length) {
        const ch = queueGroup.children[0];
        queueGroup.remove(ch);
        if (ch.geometry) ch.geometry.dispose();
        if (ch.material) ch.material.dispose();
      }
      if (!snap || !tState.showQueues) return;

      // 1) Lang Parade EB (SA-526) standing carryover queue extending NW from TSC 203 stop-line
      const langQ = Math.max(0, snap.langEbQueueM || 0);
      if (langQ >= 6) {
        const qClamped = Math.min(langQ, sg.langBlockLenM - sg.stopLineS + 25);
        const rawSlice = slicePolyline(langBlockPts, sg.stopLineS, Math.min(sg.langBlockLenM, sg.stopLineS + qClamped));
        const shifted = rawSlice.map(([x, z]) => [x + sg.langNE[0] * 3.0, z + sg.langNE[1] * 3.0]);
        const reg = TE.getRegime(snap.langEbDs);
        const bar = buildExtrudedStrip(shifted, 4.6, 2.0, 0.72, reg.hex, 0.80);
        if (bar) queueGroup.add(bar);

        // Label at tail of queue
        const tail = shifted[shifted.length - 1];
        const over104 = langQ > 104;
        const lbl = createSpriteLabel(
          THREE,
          [over104 ? '⚠ STATIC SENSITIVITY >104m' : 'SA-526 STANDING QUEUE', `${Math.round(langQ)} m (${Math.round(langQ / 6)} veh/ln)`, snap.provenance],
          over104 ? '#d946ef' : reg.color
        );
        lbl.position.set(tail[0], demY(tail[0], tail[1], 14), tail[1]);
        lbl.scale.set(42, 13, 1);
        queueGroup.add(lbl);
      }

      // 2) Coronation Dr NB (SA-523) standing queue upstream of TSC 203
      const t203 = snap.byTsc?.['203'];
      const sa523 = t203?.approaches?.find((a) => a.lane === 'SA-523');
      const nbQ = sa523 ? Math.min(280, Math.max(0, sa523.maxQueueM || 0)) : 0;
      if (nbQ >= 18) {
        const s203 = tscOrder.find((n) => n.tsc === '203').coroS;
        const nbQSlice = slicePolyline(coroNB, Math.max(0, s203 - 10 - nbQ), s203 - 10);
        const regNb = TE.getRegime(sa523.maxDs);
        const nbBar = buildExtrudedStrip(nbQSlice, 5.4, 1.5, 0.72, regNb.hex, 0.70);
        if (nbBar) queueGroup.add(nbBar);
      }

      // 3) Coronation Dr SB -> Lang Pde RT pocket (SA-525) queue
      const sa525 = t203?.approaches?.find((a) => a.lane === 'SA-525');
      const rtQ = sa525 ? Math.min(90, Math.max(0, sa525.maxQueueM || 0)) : 0;
      if (rtQ >= 12) {
        const s203 = tscOrder.find((n) => n.tsc === '203').coroS;
        const rtSlice = slicePolyline(coroSB, s203 + 10, s203 + 10 + rtQ);
        const rtBar = buildExtrudedStrip(rtSlice, 3.0, 1.4, 0.72, TE.getRegime(sa525.maxDs).hex, 0.78);
        if (rtBar) queueGroup.add(rtBar);
      }
    }

    // ==================== 4. 100m SIGNAL RING & MICRO-SITE DA GEOMETRY ====================
    const signalRingGroup = new THREE.Group();
    trafficGroup.add(signalRingGroup);

    // Exact 100m AO2.2(c) signal influence ring centred on TSC 203
    {
      const ringPts = [];
      const [cx, cz] = sg.tsc203XZ;
      for (let i = 0; i <= 72; i++) {
        const a = (i / 72) * Math.PI * 2;
        ringPts.push([cx + Math.cos(a) * 100, cz + Math.sin(a) * 100]);
      }
      signalRingGroup.add(buildDrapedLine(ringPts, 0.85, 0xf59e0b, 0.85, true));

      const lbl100 = createSpriteLabel(THREE, ['100m SIGNAL ZONE', 'AO2.2(c) TRIGGER', '6 Lang Pde @ 29m'], '#f59e0b');
      lbl100.position.set(cx + 76, demY(cx + 76, cz - 65, 11), cz - 65);
      lbl100.scale.set(36, 11, 1);
      signalRingGroup.add(lbl100);
    }

    // Micro-site geometry (rebuilt on Before/After toggle!)
    const microSiteGroup = new THREE.Group();
    trafficGroup.add(microSiteGroup);

    function rebuildMicroSiteGeometry() {
      while (microSiteGroup.children.length) {
        const ch = microSiteGroup.children[0];
        microSiteGroup.remove(ch);
        if (ch.geometry) ch.geometry.dispose();
        if (ch.material) ch.material.dispose();
      }
      if (!tState.showMicroSite) return;

      const isAfter = tState.isAfter;
      const [wbx, wbz] = sg.langWB;
      const [swx, swz] = sg.langSW;
      const [nex, nez] = sg.langNE;
      const [dx, dz] = sg.drivewayRoadXZ;

      // 1) 29m Westbound storage pinch-point bar (TSC 203 stop-line -> 6 Lang Pde crossover)
      const seg29 = slicePolyline(langBlockPts, sg.stopLineS, sg.drivewayS)
        .map(([x, z]) => [x + swx * 3.0, z + swz * 3.0]);
      const bar29 = buildRibbonMesh(seg29, 2.2, 0.78, isAfter ? 0x06b6d4 : 0x64748b, 0.88);
      if (bar29) microSiteGroup.add(bar29);

      const mid29 = seg29[Math.floor(seg29.length / 2)];
      const lbl29 = createSpriteLabel(
        THREE,
        ['29m WB STORAGE', '4–5 CAR LENGTHS', 'TSC 203 → 6 Lang Pde'],
        '#22d3ee'
      );
      lbl29.position.set(mid29[0] + swx * 5, demY(mid29[0], mid29[1], 11), mid29[1] + swz * 5);
      lbl29.scale.set(32, 10, 1);
      microSiteGroup.add(lbl29);

      // 2) 104m Dunmore Tce block threshold marker
      const [ldx, ldz] = sg.langDunmoreXZ;
      const threshPts = [
        [ldx + swx * 8, ldz + swz * 8],
        [ldx + nex * 8, ldz + nez * 8]
      ];
      microSiteGroup.add(buildDrapedLine(threshPts, 0.95, 0xfbbf24, 0.95, false));

      // 3) 4 Public Kerbside Bays on Lang Parade SW kerb (2 metered car bays + 2 motorcycle bays)
      // Placed immediately SE & NW of crossover along SW kerb (~4.8m SW of centreline)
      const bayOffsets = [
        { along: -12.0, len: 5.5, w: 2.2, type: 'car' },
        { along: -5.8,  len: 5.5, w: 2.2, type: 'car' },
        { along: +5.6,  len: 2.4, w: 1.5, type: 'moto' },
        { along: +8.5,  len: 2.4, w: 1.5, type: 'moto' }
      ];
      for (const b of bayOffsets) {
        const bx = dx + wbx * b.along + swx * 4.9;
        const bz = dz + wbz * b.along + swz * 4.9;
        const bayMesh = buildRectBox(
          bx, bz, wbx, wbz, swx, swz, b.len, b.w, 0.35, 0.72,
          isAfter ? 0xf43f5e : 0x22c55e, isAfter ? 0.85 : 0.75
        );
        microSiteGroup.add(bayMesh);
      }

      if (isAfter) {
        // 4) Condition 64 & 74 Continuous Double Barrier Line (DBL) along centreline of Lang Parade
        const dblCore = slicePolyline(langBlockPts, sg.stopLineS, Math.min(sg.langBlockLenM - 6, sg.drivewayS + 16));
        const dbl1 = dblCore.map(([x, z]) => [x + swx * 0.28, z + swz * 0.28]);
        const dbl2 = dblCore.map(([x, z]) => [x + nex * 0.28, z + nez * 0.28]);
        microSiteGroup.add(buildRibbonMesh(dbl1, 0.28, 0.88, 0xfacc15, 0.98));
        microSiteGroup.add(buildRibbonMesh(dbl2, 0.28, 0.88, 0xfacc15, 0.98));

        // 5) On-site entry reservoir comparison: < 6m (1-car approved) vs 36m (6-car TAPS PSP Table 10)
        // Crossover enters site along langSW from SW kerb (+5.5m SW of centreline)
        const entryStartX = dx + swx * 5.8;
        const entryStartZ = dz + swz * 5.8;

        // Approved < 6m bay (1 car inside site boundary)
        const appBayX = entryStartX + swx * 3.0;
        const appBayZ = entryStartZ + swz * 3.0;
        microSiteGroup.add(buildRectBox(appBayX, appBayZ, swx, swz, wbx, wbz, 5.8, 3.6, 0.65, 0.82, 0xf59e0b, 0.90));

        // Remaining 30m (5 cars) TAPS PSP Table 10 deficit spilling out across footpath, cycleway & WB carriageway toward TSC 203!
        const spillSeg = slicePolyline(langBlockPts, Math.max(sg.stopLineS, sg.drivewayS - 30.0), sg.drivewayS)
          .map(([x, z]) => [x + swx * 4.4, z + swz * 4.4]);
        const spillBar = buildExtrudedStrip(spillSeg, 2.8, 0.9, 0.84, 0xf43f5e, 0.72);
        if (spillBar) microSiteGroup.add(spillBar);

        const lblQ = createSpriteLabel(
          THREE,
          ['ENTRY QUEUE DEFICIT', '<6m vs 36m TAPS (-83%)', 'Spills onto Cycleway & WB Lane'],
          '#f43f5e'
        );
        lblQ.position.set(appBayX + swx * 4, demY(appBayX, appBayZ, 20), appBayZ + swz * 4);
        lblQ.scale.set(44, 14, 1);
        lblQ.userData.hideOnReplay = true;
        microSiteGroup.add(lblQ);
      }
    }

    // ==================== 5. 100% LI-LO OUTBOUND SPILLOVER CORRIDOR ====================
    const spilloverGroup = new THREE.Group();
    trafficGroup.add(spilloverGroup);

    const liloPts = trafficData.roads.liloSpillover;
    const liloRibbon = buildRibbonMesh(liloPts, 4.4, 0.72, 0xf97316, 0.78);
    if (liloRibbon) spilloverGroup.add(liloRibbon);
    spilloverGroup.add(buildDrapedLine(liloPts, 0.92, 0xfdba74, 0.95, true));

    const liloMid = samplePolyline(liloPts, polylineLength(liloPts) * 0.45);
    const liloSprite = createSpriteLabel(
      THREE,
      ['100% LI-LO OUTBOUND', '+34 vph AM → DUNMORE', 'Undivided Residential Street'],
      '#f97316'
    );
    liloSprite.position.set(liloMid.x, demY(liloMid.x, liloMid.z, 18), liloMid.z);
    liloSprite.scale.set(46, 14, 1);
    spilloverGroup.add(liloSprite);

    // 299 Coronation Dr cumulative reference badge (subtle)
    const [c299x, c299z] = sg.coro299XZ;
    const c299Sprite = createSpriteLabel(THREE, ['299 CORONATION DR', '26st Approved Infill', '+280m NE Downstream'], '#a78bfa');
    c299Sprite.position.set(c299x, demY(c299x, c299z, 34), c299z);
    c299Sprite.scale.set(36, 11, 1);
    spilloverGroup.add(c299Sprite);

    // ==================== 6. LITTLE'S LAW (q = k*v) DENSITY-TRUE VEHICLE FLOW ====================
    // Every stream obeys N = (q_vph * L_m) / (3600 * v_m/s) at 1:1 real-time speed so arterial vs.
    // local residential density (e.g. 1,656 vph on Coro Dr NB vs. +34 vph = 1 car/106s on Dunmore Tce)
    // is never visually exaggerated.
    const MAX_VEHICLES = 450;
    const vehGeo = new THREE.BoxGeometry(4.4, 1.55, 1.95);
    const vehMat = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.15 });
    const vehMesh = new THREE.InstancedMesh(vehGeo, vehMat, MAX_VEHICLES);
    vehMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    vehMesh.frustumCulled = false;
    vehMesh.renderOrder = 11;
    trafficGroup.add(vehMesh);

    const vehDummy = new THREE.Object3D();
    const vehColor = new THREE.Color();

    // Stream definitions: polyline, pool range, real lane offsets (m), and dynamic q = k*v parameters
    const streams = [
      { id: 'coro_nb', pts: coroNB, len: polylineLength(coroNB), start: 0,   count: 210, lanes: [-2.1, 0, 2.1], activeCount: 0, loopLen: 2400, speedMs: 5.4, color: 0xe2e8f0, stopS: tscOrder.find((t) => t.tsc === '203').coroS - 12 },
      { id: 'coro_sb', pts: coroSB.slice().reverse(), len: polylineLength(coroSB), start: 210, count: 170, lanes: [-1.2, 1.2], activeCount: 0, loopLen: 2400, speedMs: 8.0, color: 0xbae6fd, stopS: null },
      { id: 'lang_eb', pts: langEbExact, len: polylineLength(langEbExact), start: 380, count: 40, lanes: [-1.2, 1.2], activeCount: 0, loopLen: 120, speedMs: 2.2, color: 0xfda4af, stopS: polylineLength(langEbExact) - sg.stopLineS },
      { id: 'lang_wb', pts: langWbExact, len: polylineLength(langWbExact), start: 420, count: 16, lanes: [0], activeCount: 0, loopLen: 150, speedMs: 9.4, color: 0x67e8f9, stopS: null },
      { id: 'lilo',    pts: liloPts, len: polylineLength(liloPts), start: 436, count: 14, lanes: [0], activeCount: 0, loopLen: 660, speedMs: 4.39, color: 0xfb923c, stopS: null }
    ];

    const vehS = new Float32Array(MAX_VEHICLES);

    function applyLittlesLawStream(st, vph, speedMs, colorHex) {
      st.speedMs = speedMs;
      st.color = colorHex;
      if (!vph || vph <= 0) {
        st.activeCount = 0;
        st.loopLen = st.len;
        return;
      }
      // Exact spatial headway across the approach: h = (3600 * v_m/s) / q_vph
      const headwayM = (3600 * speedMs) / vph;
      const prevCount = st.activeCount;
      const prevLoop = st.loopLen;

      if (headwayM >= st.len) {
        // Low-flow link (e.g. 20 vph on Dunmore Tce -> 790m headway > 659m link):
        // 1 vehicle traverses the link then waits off-link for the remaining headway gap.
        st.activeCount = 1;
        st.loopLen = headwayM;
      } else {
        // Use Math.ceil so loopLen = activeCount * headwayM >= st.len guarantees EXACT headway & time-averaged Little's Law density!
        st.activeCount = clamp(Math.ceil(st.len / headwayM), 1, st.count);
        st.loopLen = st.activeCount * headwayM;
      }

      // Evenly redistribute vehicles whenever count or loop length changes meaningfully (prevents bunching!)
      if (prevCount !== st.activeCount || Math.abs(prevLoop - st.loopLen) / Math.max(1, prevLoop) > 0.12) {
        const spacing = st.loopLen / st.activeCount;
        for (let i = 0; i < st.activeCount; i++) {
          vehS[st.start + i] = (i + 0.25) * spacing;
        }
      }
    }

    function updateStreamParameters(snap, ba) {
      if (!snap) return;
      const t203 = snap.byTsc?.['203'];
      const sa523 = t203?.approaches?.find((a) => a.lane === 'SA-523');
      const sa524 = t203?.approaches?.find((a) => a.lane === 'SA-524');
      const sa525 = t203?.approaches?.find((a) => a.lane === 'SA-525');
      const sa526 = t203?.approaches?.find((a) => a.lane === 'SA-526');

      const nbVph = sa523?.mfVph || (snap.mode === 'horizon' ? Math.round((snap.horizonRow?.amVph || 4786) * 0.55) : 1656);
      const sbVph = sa524?.mfVph || (snap.mode === 'horizon' ? Math.round((snap.horizonRow?.amVph || 4786) * 0.45) : 1500);
      const ebVph = sa526?.mfVph || 240;
      const wbVph = sa525?.mfVph || 180;

      const nbSpd = clamp((snap.coroSpeedKmh || 20) / 3.6, 2.5, 16.0);
      const sbSpd = clamp(((sa524?.maxDs || 70) > 100 ? 19.5 : 34.0) / 3.6, 4.0, 16.0);
      const ebSpd = (snap.langEbDs || 60) > 100 ? 1.11 : 4.53; // Google Table 4: 4.0 km/h congested vs 16.3 km/h free-flow
      const wbSpd = 9.44; // Google Table 4: 34.0 km/h live WB approach

      applyLittlesLawStream(streams[0], nbVph, nbSpd, TE.getRegime(sa523?.maxDs).hex);
      applyLittlesLawStream(streams[1], sbVph, sbSpd, TE.getRegime(sa524?.maxDs).hex);
      applyLittlesLawStream(streams[2], ebVph, ebSpd, TE.getRegime(snap.langEbDs).hex);
      applyLittlesLawStream(streams[3], wbVph, wbSpd, 0x67e8f9);

      // LI-LO outbound spillover stream ONLY active in After (Approved DA) mode!
      // Exact Little's Law at 15.8 km/h (4.39 m/s Google live speed):
      //   20 vph -> ~0.8 veh (1 car / 180s) | 34 vph -> ~1.4 veh (1 car / 106s) | 40 vph -> ~1.7 veh (1 car / 90s)
      if (tState.isAfter && tState.showSpillover && ba) {
        applyLittlesLawStream(streams[4], ba.approved.amOutVph, 4.39, 0xfb923c);
      } else {
        applyLittlesLawStream(streams[4], 0, 4.39, 0xfb923c);
      }

      // Apply per-instance colors
      for (const st of streams) {
        vehColor.setHex(st.color);
        for (let i = 0; i < st.count; i++) {
          vehMesh.setColorAt(st.start + i, vehColor);
        }
      }
      if (vehMesh.instanceColor) vehMesh.instanceColor.needsUpdate = true;
    }

    let signalClock = 0;
    function stepVehicles(dt) {
      if (!tState.active || !tState.showVehicles) {
        vehMesh.visible = false;
        return;
      }
      vehMesh.visible = true;
      signalClock += dt;
      const ct = (tState.snapshot?.byTsc?.['203']?.ct) || 150;
      // Real-time 1:1 signal cycle clock
      const phaseFrac = (signalClock % ct) / ct;
      const langGreen = phaseFrac < 0.22;
      const coroGreen = phaseFrac >= 0.25;

      for (const st of streams) {
        const nLanes = st.lanes.length;
        for (let i = 0; i < st.count; i++) {
          const idx = st.start + i;
          if (i >= st.activeCount) {
            vehDummy.position.set(0, -500, 0);
            vehDummy.scale.set(0.001, 0.001, 0.001);
            vehDummy.updateMatrix();
            vehMesh.setMatrixAt(idx, vehDummy.matrix);
            continue;
          }

          let moveSpd = st.speedMs;
          // Stop-line gating at TSC 203 for Lang Pde EB & Coro Dr NB
          if (st.id === 'lang_eb' && !langGreen && vehS[idx] > st.len - 60 && vehS[idx] < st.len - 10) {
            moveSpd = 0.2;
          } else if (st.id === 'coro_nb' && !coroGreen && st.stopS && vehS[idx] > st.stopS - 50 && vehS[idx] < st.stopS) {
            moveSpd = 0.3;
          }

          vehS[idx] = (vehS[idx] + moveSpd * dt) % st.loopLen;
          if (vehS[idx] > st.len) {
            // Vehicle is currently in the off-link headway gap (accurate low-volume spacing)
            vehDummy.position.set(0, -500, 0);
            vehDummy.scale.set(0.001, 0.001, 0.001);
            vehDummy.updateMatrix();
            vehMesh.setMatrixAt(idx, vehDummy.matrix);
            continue;
          }

          const p = samplePolyline(st.pts, vehS[idx]);
          const laneOff = st.lanes[i % nLanes];
          const nx = -p.tz, nz = p.tx;
          const vx = p.x + nx * laneOff;
          const vz = p.z + nz * laneOff;
          vehDummy.position.set(vx, demY(vx, vz, 1.45), vz);
          vehDummy.rotation.set(0, Math.atan2(-p.tz, p.tx), 0);
          vehDummy.scale.set(1, 1, 1);
          vehDummy.updateMatrix();
          vehMesh.setMatrixAt(idx, vehDummy.matrix);
        }
      }
      vehMesh.instanceMatrix.needsUpdate = true;
    }

    // ==================== 7. DETERMINISTIC OPERATIONAL REPLAYS (RCV & FOOTPATH SPILLBACK) ====================
    const replayGroup = new THREE.Group();
    replayGroup.visible = false;
    trafficGroup.add(replayGroup);

    // 10.235m RCV prism + 0.5m clearance envelope + 5 queuing WB cars (29m stack into TSC 203)
    const rcvBody = new THREE.Mesh(
      new THREE.BoxGeometry(10.235, 3.2, 2.5),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, emissive: 0xd97706, emissiveIntensity: 0.35, roughness: 0.4 })
    );
    const rcvClearance = new THREE.Mesh(
      new THREE.BoxGeometry(11.235, 0.35, 3.5),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.48, depthWrite: false })
    );
    rcvClearance.position.y = -1.4;
    rcvBody.add(rcvClearance);
    replayGroup.add(rcvBody);

    const replayCars = [];
    for (let i = 0; i < 6; i++) {
      const car = new THREE.Mesh(
        new THREE.BoxGeometry(5.2, 1.65, 2.0), // Exact B99 design car (5.2m)
        new THREE.MeshStandardMaterial({
          color: i === 0 ? 0x38bdf8 : 0xf43f5e,
          emissive: i === 0 ? 0x0284c7 : 0xbe123c,
          emissiveIntensity: 0.4,
          roughness: 0.35
        })
      );
      car.visible = false;
      replayGroup.add(car);
      replayCars.push(car);
    }

    const replayBanner = createSpriteLabel(THREE, ['REPLAY EVENT', '—', '—'], '#facc15');
    replayBanner.scale.set(52, 16, 1);
    replayGroup.add(replayBanner);

    function stepReplay(dt) {
      if (!tState.active || !tState.activeReplay) {
        replayGroup.visible = false;
        microSiteGroup.children.forEach((ch) => { if (ch.userData.hideOnReplay) ch.visible = true; });
        return;
      }
      replayGroup.visible = true;
      microSiteGroup.children.forEach((ch) => { if (ch.userData.hideOnReplay) ch.visible = false; });
      const [wbx, wbz] = sg.langWB;
      const [swx, swz] = sg.langSW;
      const [dx, dz] = sg.drivewayRoadXZ;
      const statusEl = document.getElementById('traffic-replay-readout');

      if (tState.activeReplay === 'rcv') {
        // 150-second (2.5 min) deterministic RCV reverse-in manoeuvre at 10x speed (15s loop)
        tState.replayClock = (tState.replayClock + dt * 10.0) % 150.0;
        const sec = tState.replayClock;
        rcvBody.visible = true;

        // Phase 1 (0–25s): Pull WB past 6 Lang Pde to kerbside wait zone (removed moto bays)
        // Phase 2 (25–125s): Reverse across 100% of 6.6m WB carriageway & footpath into loading bay
        // Phase 3 (125–150s): Hold / clear
        let rx, rz, yaw, phaseTxt;
        const baseYaw = Math.atan2(-wbz, wbx);
        const siteYaw = Math.atan2(-swz, swx);
        if (sec < 25) {
          const u = sec / 25;
          const along = -14 + u * 26;
          rx = dx + wbx * along + swx * 3.0;
          rz = dz + wbz * along + swz * 3.0;
          yaw = baseYaw;
          phaseTxt = `t=${Math.round(sec)}s: RCV approaches kerbside wait zone (removed moto bays)`;
        } else if (sec < 125) {
          const u = (sec - 25) / 100;
          // Arc reversing across full 6.6m WB lane grazing Double Barrier Line
          const along = 12 * (1 - u);
          const intoSW = 2.6 + u * 6.4 - Math.sin(u * Math.PI) * 1.6;
          rx = dx + wbx * along + swx * intoSW;
          rz = dz + wbz * along + swz * intoSW;
          yaw = baseYaw + u * (siteYaw - baseYaw);
          phaseTxt = `t=${Math.round(sec)}s: Reversing 10.235m RCV blocks 100% WB lane & footpath`;
        } else {
          rx = dx + swx * 9.0;
          rz = dz + swz * 9.0;
          yaw = siteYaw;
          phaseTxt = `t=${Math.round(sec)}s: RCV docked inside loading bay`;
        }
        rcvBody.position.set(rx, demY(rx, rz, 2.2), rz);
        rcvBody.rotation.set(0, yaw, 0);

        // Simultaneously stack arriving WB vehicles from TSC 203 using verified SA-525 peak rate
        // (240 vph = 10 veh / 150s cycle from 2 Dec 17:11 Figure 5B audit, or live SA-525 if higher)
        const live525 = tState.snapshot?.sa525Vph || 0;
        const useLive525 = tState.dataMode === 'live' && live525 >= 120;
        const sa525Rate = useLive525 ? Math.round(live525) : 240;
        const rateBasis = useLive525 ? 'live SA-525' : '2 Dec PM peak audit SA-525';
        const intervalS = 3600 / sa525Rate;
        const queuedCars = Math.min(6, Math.floor(sec / intervalS));
        for (let i = 0; i < 6; i++) {
          const car = replayCars[i];
          if (i < queuedCars) {
            car.visible = true;
            const carS = sg.drivewayS - 7.5 - i * 6.0;
            const p = samplePolyline(langBlockPts, Math.max(0, carS));
            const cx = p.x + swx * 2.8;
            const cz = p.z + swz * 2.8;
            car.position.set(cx, demY(cx, cz, 1.55), cz);
            car.rotation.set(0, Math.atan2(-p.tz, p.tx), 0);
          } else {
            car.visible = false;
          }
        }
        const spilledToSignal = queuedCars >= 5;
        replayBanner.position.set(dx + swx * 2, demY(dx, dz, 24), dz + swz * 2);
        replayBanner.userData.redraw(
          ['10.235m RCV REVERSE-IN', `t = ${Math.round(sec)}s · ${queuedCars} WB cars queued`, spilledToSignal ? '⚠ SPILLBACK INTO TSC 203 BOX' : `29m gap (${5 - queuedCars} car slots left)`],
          spilledToSignal ? '#f43f5e' : '#facc15'
        );
        if (statusEl) {
          statusEl.innerHTML = `<strong>RCV Replay (25BRT0483-01 Rev A):</strong> ${phaseTxt}. At ${sa525Rate} vph (${rateBasis}), <strong>${queuedCars} WB cars</strong> stack across the 29m gap${spilledToSignal ? ' — <span style="color:#fb7185;font-weight:700">SPILLING INTO TSC 203!</span>' : '.'}`;
        }
      } else if (tState.activeReplay === 'spillback') {
        // 50-second deterministic PM entry conflict replay (5x speed = 10s loop)
        tState.replayClock = (tState.replayClock + dt * 5.0) % 50.0;
        const sec = tState.replayClock;
        rcvBody.visible = false;
        const tau = tState.tauSec;
        const compliant = tState.spillbackCompareCompliant;

        // Car 1 (cyan): enters driveway and waits at basement gate/ramp for tau seconds
        const car1 = replayCars[0];
        const car2 = replayCars[1];
        for (let i = 2; i < 6; i++) replayCars[i].visible = false;
        car1.visible = true;
        car2.visible = true;

        const c1Depth = compliant ? 24.0 : 8.5; // inside 36m bay vs <6m ramp edge
        const c1x = dx + swx * c1Depth, c1z = dz + swz * c1Depth;
        car1.position.set(c1x, demY(c1x, c1z, 1.55), c1z);
        car1.rotation.set(0, Math.atan2(-swz, swx), 0);

        // Car 2 (crimson): arrives at t = 12s (< tau) and halts 6.0m behind Car 1
        const c2StopDepth = c1Depth - 6.0; // If <6m bay -> sits at +2.5m (straddling footpath, cycleway & WB lane!)
        const approachU = clamp(sec / 12.0, 0, 1);
        const c2Along = (1 - approachU) * -14;
        const c2SW = 2.8 + approachU * (c2StopDepth - 2.8);
        const c2x = dx + wbx * c2Along + swx * c2SW;
        const c2z = dz + wbz * c2Along + swz * c2SW;
        car2.position.set(c2x, demY(c2x, c2z, 1.55), c2z);
        car2.rotation.set(0, Math.atan2(-(wbz * (1 - approachU) + swz * approachU), wbx * (1 - approachU) + swx * approachU), 0);

        const blocking = !compliant && approachU >= 0.85;
        replayBanner.position.set(dx + swx * 4, demY(dx, dz, 22), dz + swz * 4);
        replayBanner.userData.redraw(
          [compliant ? '36m TAPS COMPLIANT BAY' : 'APPROVED <6m BAY DEFICIT', blocking ? '⚠ CAR #2 BLOCKS CYCLEWAY' : `2nd arrival within τ=${tau}s`, `${tState.beforeAfter?.approved.spillsPerHr || 7.7} events/hr PM peak`],
          blocking ? '#f43f5e' : '#22c55e'
        );
        if (statusEl) {
          statusEl.innerHTML = compliant
            ? `<strong>36m TAPS PSP Table 10 Compliant:</strong> 2nd arriving B99 car (5.2m) queues fully on-site clear of the Lang Parade footpath & Secondary Cycle Route.`
            : `<strong>Approved &lt;6.0m Reservoir (-83.3%):</strong> Whenever a 2nd car arrives within τ=${tau}s (<strong>${tState.beforeAfter?.approved.spillsPerHr} times/hr</strong> at ${tState.beforeAfter?.scenario.rate} vph/unit), it blocks the footpath, Secondary Cycle Route & WB lane.`;
        }
      }
    }

    // ==================== UPDATE ALL 3D LAYERS FROM SNAPSHOT ====================
    function sync3DVisuals() {
      const snap = tState.snapshot;
      const ba = tState.beforeAfter;
      if (!snap) return;

      ribbonGroup.visible = tState.showRibbons;
      signalRingGroup.visible = tState.showSignalRing;
      microSiteGroup.visible = tState.showMicroSite;
      spilloverGroup.visible = tState.showSpillover && tState.isAfter;

      // Update Coronation Dr corridor ribbons
      for (const mesh of coroSegmentMeshes) {
        const c = snap.byTsc?.[mesh.userData.tsc];
        let dsVal = c?.maxDs ?? null;
        if (mesh.userData.tsc === '203' && c?.approaches) {
          const ap = c.approaches.find((a) => a.lane === (mesh.userData.dir === 'NB' ? 'SA-523' : 'SA-524'));
          if (ap && ap.maxDs != null) dsVal = ap.maxDs;
        }
        mesh.material.color.setHex(TE.getRegime(dsVal).hex);
      }

      // Update Lang Parade EB ribbon
      if (langEbRibbon) {
        langEbRibbon.material.color.setHex(TE.getRegime(snap.langEbDs).hex);
      }
      if (langWbRibbon) {
        langWbRibbon.material.color.setHex(tState.isAfter ? 0x22d3ee : 0x38bdf8);
      }

      // Side street stubs
      for (const [tid, mesh] of Object.entries(sideStubMeshes)) {
        const c = snap.byTsc?.[tid];
        mesh.material.color.setHex(TE.getRegime(c?.maxDs).hex);
      }

      // Update 7 TSC 3D beacons
      for (const [tsc, b] of tscBeacons.entries()) {
        const c = snap.byTsc?.[tsc];
        const reg = c ? c.regime : TE.getRegime(null);
        const isSel = tsc === tState.selectedTsc;
        b.ring.material.color.setHex(isSel ? 0xfacc15 : reg.hex);
        b.mast.material.color.setHex(reg.hex);
        b.mast.material.emissive.setHex(reg.hex);
        const dsTxt = c?.maxDs != null ? `${Math.round(c.maxDs)}% DS` : '—';
        const ctTxt = c?.ct ? `${Math.round(c.ct)}s · ${reg.short}` : reg.short;
        b.sprite.userData.redraw(
          [tsc === '203' ? `★ TSC 203 · LANG PDE` : `TSC ${tsc} · ${b.node.suburb.toUpperCase()}`, dsTxt, ctTxt],
          isSel ? '#facc15' : reg.color
        );
      }

      // Update standing queue bars & micro-site geometry
      rebuildQueueEnvelopes(snap);
      rebuildMicroSiteGeometry();

      // Update LI-LO spillover label with exact real-time headway & Little's Law link count
      if (ba) {
        const q = ba.approved.amOutVph;
        const hdSec = Math.round(3600 / Math.max(1, q));
        const nLink = ((q * polylineLength(liloPts)) / (3600 * 4.39)).toFixed(1);
        liloSprite.userData.redraw(
          ['100% LI-LO OUTBOUND', `+${q} vph AM (1 car / ${hdSec}s)`, `~${nLink} veh on 659m (+${ba.approved.dunmorePctMid}%*)`],
          '#f97316'
        );
      }

      // Update rate-true vehicle streams
      updateStreamParameters(snap, ba);
    }

    // ==================== SVG CHART RENDERERS ====================
    function renderTscTimeSeriesSVG(tsc) {
      const svg = document.getElementById('traffic-tsc-chart-svg');
      if (!svg) return;

      // Pick best available series: 24h 5-min (when in h24 mode), diurnal 15-min (in diurnal), or 6h realtime
      let points = [];
      let seriesTitle = '';

      if (tState.dataMode === 'h24' && engine.h24?.timestamps_aest?.length) {
        const tsList = engine.h24.timestamps_aest;
        const bMap = engine.h24.buckets?.[tsc] || {};
        const lanes = Object.keys(bMap);
        for (let i = 0; i < tsList.length; i++) {
          let maxDs = null;
          let sa526Ds = null;
          for (const l of lanes) {
            if (tsc === '87' && l === 'SA-518') continue;
            const v = bMap[l]?.max_ds?.[i];
            if (v != null && (maxDs == null || v > maxDs)) maxDs = v;
            if (tsc === '203' && l === 'SA-526') sa526Ds = v;
          }
          if (maxDs != null) {
            points.push({ idx: i, label: TE.formatAestTime(tsList[i]), maxDs, subDs: sa526Ds });
          }
        }
        seriesTitle = '24-Hr 5-Min Archive';
      } else if (tState.dataMode === 'diurnal' && engine.archiveSummary?.diurnal_15min) {
        const cMap = engine.archiveSummary.diurnal_15min[tState.diurnalCohort] || engine.archiveSummary.diurnal_15min.All || {};
        const lanesObj = cMap[tsc] || {};
        const byBucket = new Map();
        for (const [lane, arr] of Object.entries(lanesObj)) {
          if (tsc === '87' && lane === 'SA-518') continue;
          for (const r of arr) {
            const v = tState.diurnalStat === 'p95' ? r.p95_ds : tState.diurnalStat === 'p85' ? r.p85_ds : r.mean_ds;
            if (v == null) continue;
            if (!byBucket.has(r.bucket)) byBucket.set(r.bucket, { label: r.bucket, maxDs: v, subDs: null });
            else if (v > byBucket.get(r.bucket).maxDs) byBucket.get(r.bucket).maxDs = v;
            if (tsc === '203' && lane === 'SA-526') byBucket.get(r.bucket).subDs = v;
          }
        }
        points = Array.from(byBucket.values()).sort((a, b) => a.label.localeCompare(b.label));
        seriesTitle = `${tState.diurnalCohort} 15-Min (${tState.diurnalStat.toUpperCase()})`;
      } else if (engine.realtime?.timeseries?.corridor_by_tsc?.[tsc]?.length) {
        const raw = engine.realtime.timeseries.corridor_by_tsc[tsc];
        const sa526Map = new Map();
        if (tsc === '203' && engine.realtime.timeseries.tsc203_approaches?.['SA-526']) {
          for (const p of engine.realtime.timeseries.tsc203_approaches['SA-526']) {
            sa526Map.set(p.t_aest, p.max_ds);
          }
        }
        points = raw.filter((p) => p.max_ds != null).map((p, i) => ({
          idx: i,
          label: TE.formatAestTime(p.t_aest),
          maxDs: p.max_ds,
          subDs: sa526Map.get(p.t_aest) ?? null
        }));
        seriesTitle = `${engine.realtime.window_hours || 6}-Hr Live Cycles`;
      }

      const hdr = document.getElementById('traffic-tsc-chart-sub');
      if (hdr) hdr.textContent = seriesTitle || 'SCATS DS%';

      if (points.length < 2) {
        svg.innerHTML = `<text x="160" y="74" text-anchor="middle" fill="#64748b" font-size="11">No time-series points loaded for TSC ${tsc}</text>`;
        return;
      }

      const W = 320, H = 140, padL = 30, padR = 10, padT = 12, padB = 22;
      const plotW = W - padL - padR, plotH = H - padT - padB;
      const yMax = Math.max(150, Math.ceil(Math.max(...points.map((p) => p.maxDs)) / 20) * 20);
      const sx = (i) => padL + (i / Math.max(1, points.length - 1)) * plotW;
      const sy = (v) => padT + plotH - (clamp(v, 0, yMax) / yMax) * plotH;

      const y90 = sy(90), y100 = sy(100);
      const pathMain = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(i).toFixed(1)},${sy(p.maxDs).toFixed(1)}`).join(' ');
      const subPts = points.map((p, i) => (p.subDs != null ? [i, p.subDs] : null)).filter(Boolean);
      const pathSub = subPts.length > 1
        ? subPts.map(([i, v], k) => `${k === 0 ? 'M' : 'L'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`).join(' ')
        : '';

      // Highlight current scrubber marker if in h24 or diurnal
      let cursorX = null;
      if (tState.dataMode === 'h24' && tState.h24Idx != null) {
        const matchI = points.findIndex((p) => p.idx >= tState.h24Idx);
        if (matchI >= 0) cursorX = sx(matchI);
      } else if (tState.dataMode === 'diurnal') {
        const matchI = points.findIndex((p) => p.label === tState.diurnalBucket);
        if (matchI >= 0) cursorX = sx(matchI);
      }

      const tickIdxs = [0, Math.floor(points.length * 0.33), Math.floor(points.length * 0.66), points.length - 1];
      svg.innerHTML = `
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${y100 - padT}" fill="rgba(244,63,94,0.10)"/>
        <rect x="${padL}" y="${y100}" width="${plotW}" height="${y90 - y100}" fill="rgba(245,158,11,0.10)"/>
        <line x1="${padL}" y1="${y100}" x2="${W - padR}" y2="${y100}" stroke="#f43f5e" stroke-dasharray="3,2" stroke-width="1"/>
        <line x1="${padL}" y1="${y90}" x2="${W - padR}" y2="${y90}" stroke="#f59e0b" stroke-dasharray="3,2" stroke-width="1"/>
        <text x="${padL - 4}" y="${y100 + 3}" text-anchor="end" fill="#fb7185" font-size="8.5" font-family="monospace">100</text>
        <text x="${padL - 4}" y="${y90 + 3}" text-anchor="end" fill="#fbbf24" font-size="8.5" font-family="monospace">90</text>
        <text x="${padL - 4}" y="${sy(0) + 3}" text-anchor="end" fill="#64748b" font-size="8.5" font-family="monospace">0</text>
        <text x="${padL - 4}" y="${padT + 5}" text-anchor="end" fill="#64748b" font-size="8.5" font-family="monospace">${yMax}</text>
        <path d="${pathMain}" fill="none" stroke="#38bdf8" stroke-width="1.8"/>
        ${pathSub ? `<path d="${pathSub}" fill="none" stroke="#fb7185" stroke-width="1.5"/>` : ''}
        ${cursorX != null ? `<line x1="${cursorX.toFixed(1)}" y1="${padT}" x2="${cursorX.toFixed(1)}" y2="${H - padB}" stroke="#facc15" stroke-width="1.4"/>` : ''}
        ${tickIdxs.map((ti) => `<text x="${sx(ti).toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-family="monospace">${points[ti].label}</text>`).join('')}
      `;
    }

    function renderBccHistorySVG() {
      const svg = document.getElementById('traffic-bcc-chart-svg');
      if (!svg) return;
      const rows = trafficData.bccHistory.annualTable3;
      const W = 320, H = 136, padL = 34, padR = 30, padT = 12, padB = 22;
      const plotW = W - padL - padR, plotH = H - padT - padB;
      const sx = (i) => padL + (i / (rows.length - 1)) * plotW;
      const syAwt = (v) => padT + plotH - ((v - 60000) / 18000) * plotH;
      const sySpd = (v) => padT + plotH - (v / 40) * plotH;

      const pAwt = rows.map((r, i) => `${i === 0 ? 'M' : 'L'}${sx(i).toFixed(1)},${syAwt(r.meanAwt).toFixed(1)}`).join(' ');
      const pAmSpd = rows.map((r, i) => `${i === 0 ? 'M' : 'L'}${sx(i).toFixed(1)},${sySpd(r.amSpd).toFixed(1)}`).join(' ');
      const pPmSpd = rows.map((r, i) => `${i === 0 ? 'M' : 'L'}${sx(i).toFixed(1)},${sySpd(r.pmSpd).toFixed(1)}`).join(' ');

      svg.innerHTML = `
        <line x1="${padL}" y1="${sySpd(33.1).toFixed(1)}" x2="${W - padR}" y2="${sySpd(33.1).toFixed(1)}" stroke="#64748b" stroke-dasharray="2,2" stroke-width="0.9"/>
        <text x="${W - padR + 2}" y="${sySpd(33.1).toFixed(1)}" fill="#94a3b8" font-size="7.5" font-family="monospace">33</text>
        <path d="${pAwt}" fill="none" stroke="#38bdf8" stroke-width="2"/>
        <path d="${pAmSpd}" fill="none" stroke="#fb7185" stroke-width="1.6"/>
        <path d="${pPmSpd}" fill="none" stroke="#f59e0b" stroke-width="1.6" stroke-dasharray="3,2"/>
        ${rows.map((r, i) => `
          <circle cx="${sx(i).toFixed(1)}" cy="${syAwt(r.meanAwt).toFixed(1)}" r="2.5" fill="#38bdf8"/>
          <text x="${sx(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-family="monospace">${String(r.year).slice(2)}</text>
        `).join('')}
        <text x="${padL - 4}" y="${padT + 5}" text-anchor="end" fill="#38bdf8" font-size="8" font-family="monospace">78k</text>
        <text x="${padL - 4}" y="${H - padB}" text-anchor="end" fill="#38bdf8" font-size="8" font-family="monospace">60k</text>
        <text x="${W - padR + 3}" y="${padT + 5}" fill="#fb7185" font-size="8" font-family="monospace">40k/h</text>
        <text x="${W - padR + 3}" y="${H - padB}" fill="#fb7185" font-size="8" font-family="monospace">0</text>
      `;
    }

    // ==================== RENDER ALL UI PANELS ====================
    function renderAllUI() {
      const snap = tState.snapshot;
      const ba = tState.beforeAfter;
      if (!snap || !ba) return;

      // 1. Top Traffic HUD Pill
      const t203 = snap.byTsc?.['203'];
      const reg203 = t203?.regime || TE.getRegime(null);
      document.getElementById('thud-source').textContent = `${snap.provenance} · ${snap.timestampLabel}`;
      const dsEl = document.getElementById('thud-ds203');
      dsEl.textContent = t203?.maxDs != null ? `${Math.round(t203.maxDs)}% · ${reg203.short}` : '—';
      dsEl.style.color = reg203.color;

      const qEl = document.getElementById('thud-langq');
      const qm = Math.round(snap.langEbQueueM || 0);
      qEl.textContent = `${qm} m / 104 m block`;
      qEl.style.color = qm >= 70 ? '#fb7185' : qm >= 29 ? '#fbbf24' : '#38bdf8';

      const baEl = document.getElementById('thud-ba');
      baEl.textContent = tState.isAfter
        ? `After DA · +${ba.approved.netVph} net vph (${ba.scenario.rate}/u)`
        : 'Before · Existing Baseline (4 vph)';
      baEl.style.color = tState.isAfter ? '#fb7185' : '#22c55e';

      // Status strip in left panel
      const feedBadge = document.getElementById('traffic-feed-status');
      if (feedBadge) {
        const pollRate = engine.realtime?.health?.success_rate_pct ?? engine.archiveSummary?.audit?.poll_success_rate_pct;
        feedBadge.textContent = `${engine.liveStatus.label}${pollRate != null ? ` · ${pollRate}% OK` : ''}`;
      }

      // 2. Right Panel Tab 1: Selected TSC Inspector
      const sel = snap.byTsc?.[tState.selectedTsc] || t203;
      if (sel) {
        document.getElementById('tinsp-title').textContent = `TSC ${sel.tsc} — ${sel.name}`;
        const provPill = document.getElementById('tinsp-prov-badge');
        provPill.textContent = snap.provenance;
        provPill.className = `badge ${snap.provenance === 'OBSERVED' ? 'green' : 'amber'}`;

        document.getElementById('tinsp-kpi-ds').textContent = sel.maxDs != null ? `${Math.round(sel.maxDs)}%` : '—';
        document.getElementById('tinsp-kpi-ds').style.color = sel.regime.color;
        document.getElementById('tinsp-kpi-regime').textContent = sel.regime.label;
        document.getElementById('tinsp-kpi-ct').textContent = sel.ct != null ? `${Math.round(sel.ct)} s` : '—';
        document.getElementById('tinsp-kpi-vph').textContent = sel.mfVph != null ? `${Math.round(sel.mfVph).toLocaleString()}` : '—';
        document.getElementById('tinsp-kpi-rf').textContent = sel.rfVph != null ? `Dem: ${Math.round(sel.rfVph).toLocaleString()} vph` : 'vph';

        const tbody = document.getElementById('tinsp-approaches-body');
        tbody.innerHTML = (sel.approaches || []).map((a) => {
          const dsTxt = a.loopFault ? 'FAULT' : (a.maxDs != null ? `${Math.round(a.maxDs)}%` : '—');
          const qTxt = a.loopFault || a.maxQueueM == null ? '—' : (a.maxQueueM > 0 ? `${Math.round(a.maxQueueM)}m` : '0m');
          return `
            <tr>
              <td title="${a.label}"><strong>${a.lane}</strong><div style="font-size:9px;color:var(--text-muted);font-family:var(--font)">${a.label}</div></td>
              <td style="color:${a.regime.color};font-weight:700">${dsTxt}</td>
              <td>${a.mfVph != null ? Math.round(a.mfVph) : '—'}</td>
              <td>${qTxt}</td>
            </tr>
          `;
        }).join('') || '<tr><td colspan="4" style="text-align:center;color:var(--text-muted)">No approach data</td></tr>';

        renderTscTimeSeriesSVG(sel.tsc);
      }

      // 3. Right Panel Tab 1: 6 Lang Parade Before vs After Audit Scorecard (Locked to Documented DA)
      const sc = ba.approved;
      const baBody = document.getElementById('traffic-ba-body');
      if (baBody) {
        const activeColStyle = tState.isAfter ? 'color:#fb7185;font-weight:700' : 'color:var(--text-muted)';
        const baseColStyle = !tState.isAfter ? 'color:#22c55e;font-weight:700' : 'color:var(--text-secondary)';
        baBody.innerHTML = `
          <tr>
            <td>Peak Trips (Gross / Net)</td>
            <td style="${baseColStyle}">4 vph</td>
            <td style="${activeColStyle}">${sc.grossVph} / +${sc.netVph}</td>
            <td><span class="badge ${sc.breachesNet25 ? 'red' : 'amber'}">${sc.breachesNet25 ? '>25 NET' : '>25 GROSS'}</span></td>
          </tr>
          <tr>
            <td>Signal Setback (AO2.2c)</td>
            <td style="${baseColStyle}">Existing</td>
            <td style="${activeColStyle}">29 m</td>
            <td><span class="badge red">&lt;100 m</span></td>
          </tr>
          <tr>
            <td>Entry Queue (Table 10)</td>
            <td style="${baseColStyle}">N/A</td>
            <td style="${activeColStyle}">&lt;6m / 36m</td>
            <td><span class="badge red">-83.3%</span></td>
          </tr>
          <tr>
            <td>PM Footpath Spills (τ=${ba.tauSec}s)</td>
            <td style="${baseColStyle}">0 /hr</td>
            <td style="${activeColStyle}">${sc.spillsPerHr} /hr</td>
            <td><span class="badge red">${sc.spillPct}% burst</span></td>
          </tr>
          <tr>
            <td>Dunmore Tce AM Out (LI-LO)</td>
            <td style="${baseColStyle}">0 vph</td>
            <td style="${activeColStyle}">+${sc.dunmoreAddAmVph} vph</td>
            <td><span class="badge amber">+${sc.dunmorePctMid}%*</span></td>
          </tr>
          <tr>
            <td>Visitor Bays (AO12)</td>
            <td style="${baseColStyle}">—</td>
            <td style="${activeColStyle}">13 / 14 req</td>
            <td><span class="badge red">-1 BAY</span></td>
          </tr>
          <tr>
            <td>Public Street Bays Lost</td>
            <td style="${baseColStyle}">Intact</td>
            <td style="${activeColStyle}">-2 car -2 moto</td>
            <td><span class="badge amber">Cond. 64</span></td>
          </tr>
        `;
      }

      const macroNote = document.getElementById('traffic-macro-nuance');
      if (macroNote) {
        macroNote.innerHTML =
          `<strong>Macro vs. Local Attribution:</strong> +${sc.netVph} net vph is only <strong>${sc.coroAmSharePct}%</strong> of Coronation Dr (~4,786 vph) and adds <strong>0 legal vehicles</strong> to Lang Pde EB (SA-526). Impact concentrates on the <strong>29 m WB pinch-point</strong>, <strong>&lt;6 m footpath spillbacks</strong>, <strong>RCV reverse-in</strong>, and <strong>+${sc.dunmoreAddAmVph} vph AM (+${sc.dunmorePctRange}*)</strong> on undivided Dunmore Tce (*ref: 120–200 vph BCC Neighbourhood Road, pending Action P2 tube counts).`;
      }

      // 4. Right Panel Tab 2: 7-TSC Corridor Table (SW -> NE)
      const corrBody = document.getElementById('traffic-corridor-body');
      if (corrBody) {
        corrBody.innerHTML = TE.TARGET_TSCS.map((tsc) => {
          const c = snap.byTsc?.[tsc];
          if (!c) return '';
          const isSel = tsc === tState.selectedTsc;
          return `
            <tr class="tsc-row ${isSel ? 'selected' : ''}" data-select-tsc="${tsc}" style="cursor:pointer">
              <td><strong>${c.isSubject ? '★ ' : ''}${tsc}</strong> <span style="font-family:var(--font);font-size:9.5px;color:var(--text-muted)">${c.name.replace('Coronation Dr & ', '')}</span></td>
              <td>${c.ct ?? '—'}s</td>
              <td style="color:${c.regime.color};font-weight:700">${c.maxDs != null ? Math.round(c.maxDs) + '%' : '—'}</td>
              <td>${c.mfVph != null ? Math.round(c.mfVph) : '—'}</td>
            </tr>
          `;
        }).join('');

        corrBody.querySelectorAll('[data-select-tsc]').forEach((tr) => {
          tr.addEventListener('click', () => selectTsc(tr.dataset.selectTsc, true));
        });
      }

      // 5. Right Panel Tab 2: Google Directions Micro-Segment Matrix (Table 4)
      const gBody = document.getElementById('traffic-google-body');
      if (gBody && !gBody.dataset.built) {
        gBody.dataset.built = '1';
        gBody.innerHTML = trafficData.googleSegments.map((g) => `
          <tr>
            <td style="font-family:var(--font);font-size:10px;${g.critical ? 'color:#fda4af;font-weight:600' : ''}" title="${g.note || ''}">${g.name} <span style="color:var(--text-muted)">(${g.lenM}m)</span></td>
            <td>${g.ffKmh}</td>
            <td>${g.amTtiBest}–${g.amTtiPess}×</td>
            <td style="${g.liveKmh <= 16 ? 'color:#fb7185;font-weight:700' : ''}">${g.liveKmh}</td>
          </tr>
        `).join('');
      }

      // 6. Right Panel Tab 3: Peak Recorded Events (from live/archived scats-archive-summary.json)
      const evWrap = document.getElementById('traffic-peak-events');
      if (evWrap && engine.archiveSummary?.peak_events) {
        const am = (engine.archiveSummary.peak_events.am_peak || []).slice(0, 3);
        const pm = (engine.archiveSummary.peak_events.pm_peak || []).slice(0, 3);
        const combined = [...am, ...pm];
        evWrap.innerHTML = combined.length
          ? combined.map((ev) => `
              <div class="wind-edge-item" data-jump-event="${ev.recorded_aest}">
                <div class="wind-edge-top">
                  <span>${ev.period.startsWith('AM') ? '🌅 AM' : '🌇 PM'} · ${TE.formatAestShort(ev.recorded_aest)}</span>
                  <span style="color:${TE.getRegime(ev.max_ds).color};font-family:var(--mono)">${Math.round(ev.max_ds)}% DS (${ev.trigger_lane})</span>
                </div>
                <div class="wind-edge-sub">
                  <span>ct=${ev.ct}s · SA-523:${ev.sa523_ds ?? '—'}% · SA-525:${ev.sa525_ds ?? '—'}%</span>
                  <span>SA-526 Q: ${ev.sa526_queue_m ?? 0}m</span>
                </div>
              </div>
            `).join('')
          : '<div style="font-size:10.5px;color:var(--text-muted)">Collecting multi-day peak events...</div>';

        evWrap.querySelectorAll('[data-jump-event]').forEach((card) => {
          card.addEventListener('click', () => {
            const iso = card.dataset.jumpEvent;
            if (engine.h24?.timestamps_aest?.length && iso) {
              const target5m = iso.slice(0, 15); // match up to 10-min prefix cleanly
              const idx = engine.h24.timestamps_aest.findIndex((t) => t.startsWith(target5m));
              if (idx >= 0) {
                tState.dataMode = 'h24';
                tState.h24Idx = idx;
                syncDataModeControls();
                refreshAll();
              }
            }
            selectTsc('203', true);
          });
        });
      }

      // 7. Right Panel Tab 3: Archive Completeness Audit + Forecast Table 7
      const audBox = document.getElementById('traffic-audit-box');
      if (audBox && engine.archiveSummary?.audit) {
        const a = engine.archiveSummary.audit;
        const faults = (a.detected_faulty_loops || []).map((f) => `TSC ${f.tsc} ${f.lane} L${f.lane_idx}`).join(', ') || 'None';
        audBox.innerHTML =
          `<strong>SCATS Archive Audit:</strong> ${a.total_tsc_cycles?.toLocaleString() || '—'} TSC cycles across ${a.distinct_days || '—'} day(s) (${TE.formatAestShort(a.first_recorded_aest)} → ${TE.formatAestShort(a.latest_recorded_aest)}). Poll uptime: <strong>${a.poll_success_rate_pct}%</strong> · TSC 203 gaps &gt;5m: <strong>${a.tsc203_gaps_gt_5min?.count ?? 0}</strong>.<br/><strong>Excluded Faulty Loops:</strong> ${faults} (excluded from DS means).`;
      }

      const fBody = document.getElementById('traffic-forecast-body');
      if (fBody) {
        const rows = trafficData.forecastTable7.rows.filter((r) => r.band === tState.horizonBand);
        fBody.innerHTML = rows.map((r) => `
          <tr style="${tState.dataMode === 'horizon' && r.year === tState.horizonYear ? 'background:rgba(244,63,94,0.16)' : ''}">
            <td><strong>${r.year}</strong></td>
            <td>${(r.awt / 1000).toFixed(1)}k</td>
            <td>${r.spdNB}/${r.spd355}/${r.spdCum}</td>
            <td style="${r.langQ95 >= 104 ? 'color:#d946ef;font-weight:700' : r.langQ95 >= 70 ? 'color:#fb7185' : ''}">${r.langQ95}m${r.langQ95 >= 104 ? '*' : ''}</td>
          </tr>
        `).join('');
      }

      renderBccHistorySVG();
    }

    function refreshAll() {
      tState.snapshot = engine.getCorridorSnapshot(tState.dataMode, {
        bucketIdx: tState.h24Idx,
        cohort: tState.diurnalCohort,
        bucket15: tState.diurnalBucket,
        stat: tState.diurnalStat,
        year: tState.horizonYear,
        band: tState.horizonBand,
        cumul: tState.horizonCumul
      });
      tState.beforeAfter = engine.evaluateBeforeAfter(tState.demandScenario, tState.tauSec, tState.isAfter);
      sync3DVisuals();
      renderAllUI();
    }

    function selectTsc(tsc, fly = false) {
      tState.selectedTsc = String(tsc);
      sync3DVisuals();
      renderAllUI();
      if (fly) {
        const node = engine.tscMeta.get(String(tsc));
        if (node) {
          const [x, z] = node.xz;
          flyTo([x + 150, 125, z + 150], [x, 12, z], 650);
        }
      }
    }

    function setTrafficCamera(preset) {
      const [x203, z203] = sg.tsc203XZ;
      const [dx, dz] = sg.drivewayRoadXZ;
      if (preset === 'tsc203') {
        flyTo([x203 + 145, 130, z203 + 125], [dx, 10, dz], 700);
      } else if (preset === 'micro') {
        // Elevated oblique bird's-eye from NE looking across Lang Parade onto 6 Lang Pde driveway & TSC 203
        flyTo([dx + 58, 92, dz - 52], [dx + 4, 8, dz + 6], 700);
      } else if (preset === 'dunmore') {
        const [lx, lz] = sg.linear8DunmoreXZ;
        flyTo([lx - 180, 155, lz + 170], [lx - 60, 12, lz + 70], 700);
      } else if (preset === 'corridor') {
        flyTo([420, 690, 560], [10, 10, 20], 850);
      }
    }

    function setBeforeAfterState(isAfter, syncBuilding = true) {
      tState.isAfter = !!isAfter;
      document.querySelectorAll('[data-tba]').forEach((b) => {
        b.classList.toggle('active-red', b.dataset.tba === 'after' && tState.isAfter);
        b.classList.toggle('active-cyan', b.dataset.tba === 'before' && !tState.isAfter);
      });
      if (!tState.isAfter && tState.activeReplay) {
        tState.activeReplay = null;
        updateReplayButtons();
      }
      if (syncBuilding && setProposedScenario) {
        // Strictly lock building visual to Approved 23st DA vs Existing Baseline (Off)
        setProposedScenario(tState.isAfter ? 'approved' : 'off');
      }
      refreshAll();
    }

    function updateReplayButtons() {
      document.getElementById('btn-replay-rcv')?.classList.toggle('active-red', tState.activeReplay === 'rcv');
      document.getElementById('btn-replay-spill')?.classList.toggle('active-red', tState.activeReplay === 'spillback');
      const wrap = document.getElementById('traffic-replay-box');
      if (wrap) wrap.style.display = tState.activeReplay ? 'flex' : 'none';
      const cmpRow = document.getElementById('traffic-spill-compare-row');
      if (cmpRow) cmpRow.style.display = tState.activeReplay === 'spillback' ? 'flex' : 'none';
    }

    function syncDataModeControls() {
      document.querySelectorAll('[data-tmode]').forEach((b) => {
        b.classList.toggle('active-cyan', b.dataset.tmode === tState.dataMode);
      });
      document.getElementById('tctrl-h24').style.display = tState.dataMode === 'h24' ? 'flex' : 'none';
      document.getElementById('tctrl-diurnal').style.display = tState.dataMode === 'diurnal' ? 'flex' : 'none';
      document.getElementById('tctrl-horizon').style.display = tState.dataMode === 'horizon' ? 'flex' : 'none';

      if (tState.dataMode === 'h24' && engine.h24?.timestamps_aest?.length) {
        const slider = document.getElementById('traffic-h24-slider');
        slider.max = String(engine.h24.timestamps_aest.length - 1);
        if (tState.h24Idx == null) {
          // Jump to last populated bucket
          let last = engine.h24.timestamps_aest.length - 1;
          const arr = engine.h24.buckets?.['203']?.['SA-523']?.max_ds || [];
          for (let i = arr.length - 1; i >= 0; i--) { if (arr[i] != null) { last = i; break; } }
          tState.h24Idx = last;
        }
        slider.value = String(tState.h24Idx);
        document.getElementById('traffic-h24-val').textContent = TE.formatAestShort(engine.h24.timestamps_aest[tState.h24Idx]);
      }
    }

    // ==================== BIND UI EVENTS ====================
    // Data mode switcher (Live / 24h / 2 Dec Audit / Diurnal / 2026-2038 Horizon)
    document.querySelectorAll('[data-tmode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tState.dataMode = btn.dataset.tmode;
        tState.h24Playing = false;
        syncDataModeControls();
        refreshAll();
      });
    });

    // Manual Live Refresh button
    document.getElementById('btn-traffic-refresh')?.addEventListener('click', async () => {
      const st = document.getElementById('traffic-feed-status');
      if (st) st.textContent = 'Refreshing live SCATS feeds…';
      await engine.fetchLiveFeeds(true);
      syncDataModeControls();
      refreshAll();
    });

    // 24h slider & play
    document.getElementById('traffic-h24-slider')?.addEventListener('input', (e) => {
      tState.h24Playing = false;
      tState.h24Idx = Number(e.target.value);
      const ts = engine.h24?.timestamps_aest?.[tState.h24Idx];
      document.getElementById('traffic-h24-val').textContent = TE.formatAestShort(ts);
      refreshAll();
    });
    document.getElementById('btn-h24-play')?.addEventListener('click', (e) => {
      tState.h24Playing = !tState.h24Playing;
      e.currentTarget.textContent = tState.h24Playing ? '⏸ Pause' : '▶ Play 24h';
    });

    // Diurnal cohort / time / stat selectors
    document.getElementById('traffic-diurnal-cohort')?.addEventListener('change', (e) => {
      tState.diurnalCohort = e.target.value;
      refreshAll();
    });
    document.getElementById('traffic-diurnal-stat')?.addEventListener('change', (e) => {
      tState.diurnalStat = e.target.value;
      refreshAll();
    });
    document.getElementById('traffic-diurnal-slider')?.addEventListener('input', (e) => {
      const mins = Number(e.target.value) * 15;
      const hh = String(Math.floor(mins / 60)).padStart(2, '0');
      const mm = String(mins % 60).padStart(2, '0');
      tState.diurnalBucket = `${hh}:${mm}`;
      document.getElementById('traffic-diurnal-val').textContent = `${tState.diurnalBucket} AEST`;
      refreshAll();
    });

    // Horizon year / band / cumulative controls
    document.querySelectorAll('[data-hyear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tState.horizonYear = Number(btn.dataset.hyear);
        document.querySelectorAll('[data-hyear]').forEach((b) => b.classList.toggle('active-red', b === btn));
        refreshAll();
      });
    });
    document.getElementById('traffic-horizon-band')?.addEventListener('change', (e) => {
      tState.horizonBand = e.target.value;
      refreshAll();
    });
    document.getElementById('traffic-horizon-cumul')?.addEventListener('change', (e) => {
      tState.horizonCumul = e.target.value;
      refreshAll();
    });

    // Before vs After (strictly locked to Existing Baseline vs Approved DA A006954430)
    document.querySelectorAll('[data-tba]').forEach((btn) => {
      btn.addEventListener('click', () => setBeforeAfterState(btn.dataset.tba === 'after', true));
    });

    // Demand assumption pills (0.30 Colliers / 0.40 RMS 3-Bed / 0.50 Austroads / 0.60 Bay Rate)
    document.querySelectorAll('[data-tdemand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tState.demandScenario = btn.dataset.tdemand;
        document.querySelectorAll('[data-tdemand]').forEach((b) => b.classList.toggle('active-red', b === btn));
        refreshAll();
      });
    });

    // Poisson clearance time tau slider (30–60s, default 45s)
    document.getElementById('traffic-tau-slider')?.addEventListener('input', (e) => {
      tState.tauSec = Number(e.target.value);
      document.getElementById('traffic-tau-val').textContent = `${tState.tauSec} s`;
      refreshAll();
    });

    // Deterministic replays
    document.getElementById('btn-replay-rcv')?.addEventListener('click', () => {
      if (!tState.isAfter) setBeforeAfterState(true, true);
      tState.activeReplay = tState.activeReplay === 'rcv' ? null : 'rcv';
      tState.replayClock = 0;
      updateReplayButtons();
      if (tState.activeReplay) setTrafficCamera('micro');
    });
    document.getElementById('btn-replay-spill')?.addEventListener('click', () => {
      if (!tState.isAfter) setBeforeAfterState(true, true);
      tState.activeReplay = tState.activeReplay === 'spillback' ? null : 'spillback';
      tState.replayClock = 0;
      updateReplayButtons();
      if (tState.activeReplay) setTrafficCamera('micro');
    });
    document.getElementById('toggle-spill-compliant')?.addEventListener('change', (e) => {
      tState.spillbackCompareCompliant = e.target.checked;
    });

    // Traffic quick camera buttons
    document.querySelectorAll('[data-tcam]').forEach((btn) => {
      btn.addEventListener('click', () => setTrafficCamera(btn.dataset.tcam));
    });

    // 3D Layer checkboxes
    const bindLayerToggle = (id, key) => {
      document.getElementById(id)?.addEventListener('change', (e) => {
        tState[key] = e.target.checked;
        sync3DVisuals();
      });
    };
    bindLayerToggle('toggle-tr-ribbons', 'showRibbons');
    bindLayerToggle('toggle-tr-vehicles', 'showVehicles');
    bindLayerToggle('toggle-tr-queues', 'showQueues');
    bindLayerToggle('toggle-tr-ring100', 'showSignalRing');
    bindLayerToggle('toggle-tr-micro', 'showMicroSite');
    bindLayerToggle('toggle-tr-spillover', 'showSpillover');

    // Right panel traffic tabs
    document.querySelectorAll('[data-ttab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.ttab;
        document.querySelectorAll('[data-ttab]').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('#right-traffic-pane .tab-pane').forEach((p) => {
          p.classList.toggle('active', p.id === `ttab-${name}`);
        });
      });
    });

    // Evidence export (CSV / JSON)
    function downloadBlob(content, filename, mime) {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    document.getElementById('btn-export-csv')?.addEventListener('click', () => {
      if (!tState.snapshot || !tState.beforeAfter) return;
      const csv = engine.buildEvidenceExport(tState.snapshot, tState.beforeAfter, 'csv');
      downloadBlob(csv, `shade355_traffic_evidence_${tState.dataMode}.csv`, 'text/csv;charset=utf-8');
    });
    document.getElementById('btn-export-json')?.addEventListener('click', () => {
      if (!tState.snapshot || !tState.beforeAfter) return;
      const js = engine.buildEvidenceExport(tState.snapshot, tState.beforeAfter, 'json');
      downloadBlob(js, `shade355_traffic_evidence_${tState.dataMode}.json`, 'application/json');
    });

    // Dynamic distance-adaptive billboard sizing so 3D labels stay crisp & never blow up on close-up zoom!
    const _camWorldPos = new THREE.Vector3();
    function updateDynamicLabelScales() {
      if (!camera) return;
      _camWorldPos.copy(camera.position);
      trafficGroup.traverse((obj) => {
        if (!obj.isSprite || !obj.visible) return;
        const d = _camWorldPos.distanceTo(obj.position);
        const isTsc203 = obj === tscBeacons.get('203')?.sprite;
        const isReplay = obj === replayBanner;
        const k = isReplay ? 0.145 : isTsc203 ? 0.135 : 0.118;
        const w = clamp(d * k, 13, isTsc203 ? 72 : 62);
        obj.scale.set(w, w * (112 / 360), 1);
      });
    }

    // ==================== INITIALIZE & PUBLIC API ====================
    syncDataModeControls();
    refreshAll();

    return {
      isActive: () => tState.active,
      setActive: (active) => {
        tState.active = !!active;
        trafficGroup.visible = tState.active;
        if (tState.active) {
          // Sync Before/After state to current app proposed toggle
          const appSt = getAppState();
          tState.isAfter = !!(appSt && appSt.proposedEnabled && appSt.proposedHeight > 0);
          document.querySelectorAll('[data-tba]').forEach((b) => {
            b.classList.toggle('active-red', b.dataset.tba === 'after' && tState.isAfter);
            b.classList.toggle('active-cyan', b.dataset.tba === 'before' && !tState.isAfter);
          });
          refreshAll();
          // Fetch fresh live vegcover.com feeds immediately & poll every 60s while Traffic tab is open
          engine.fetchLiveFeeds(true).then(() => {
            syncDataModeControls();
            refreshAll();
          });
          if (!tState.pollTimer) {
            tState.pollTimer = setInterval(() => {
              if (tState.active && (tState.dataMode === 'live' || tState.dataMode === 'h24')) {
                engine.fetchLiveFeeds(false).then(() => {
                  syncDataModeControls();
                  refreshAll();
                });
              }
            }, 60000);
          }
        } else {
          if (tState.pollTimer) {
            clearInterval(tState.pollTimer);
            tState.pollTimer = null;
          }
        }
      },
      onProposedChanged: () => {
        const appSt = getAppState();
        const isNowAfter = !!(appSt && appSt.proposedEnabled && appSt.proposedHeight > 0);
        if (isNowAfter !== tState.isAfter) {
          tState.isAfter = isNowAfter;
          document.querySelectorAll('[data-tba]').forEach((b) => {
            b.classList.toggle('active-red', b.dataset.tba === 'after' && tState.isAfter);
            b.classList.toggle('active-cyan', b.dataset.tba === 'before' && !tState.isAfter);
          });
        }
        // Show factual lock note if user adjusted height away from 76.4m Approved DA
        const lockEl = document.getElementById('traffic-da-lock-note');
        if (lockEl && appSt) {
          const isExactApproved = !appSt.proposedEnabled || Math.abs(appSt.proposedHeight - 76.4) < 0.5;
          lockEl.style.display = isExactApproved ? 'none' : 'block';
        }
        if (tState.active) refreshAll();
      },
      onSceneClick: (raycaster) => {
        if (!tState.active) return false;
        const hits = raycaster.intersectObjects(beaconPickTargets, false);
        if (hits.length && hits[0].object.userData.tsc) {
          selectTsc(hits[0].object.userData.tsc, false);
          return true;
        }
        return false;
      },
      animate: (dt) => {
        if (!tState.active) return;
        stepVehicles(dt);
        stepReplay(dt);
        updateDynamicLabelScales();
        if (tState.dataMode === 'h24' && tState.h24Playing && engine.h24?.timestamps_aest?.length) {
          tState.h24Accum += dt;
          if (tState.h24Accum >= 0.28) {
            tState.h24Accum = 0;
            const len = engine.h24.timestamps_aest.length;
            let next = ((tState.h24Idx ?? 0) + 1) % len;
            const arr = engine.h24.buckets?.['203']?.['SA-523']?.max_ds || [];
            // Skip leading null slots
            for (let k = 0; k < len; k++) {
              if (arr[next] != null) break;
              next = (next + 1) % len;
            }
            tState.h24Idx = next;
            document.getElementById('traffic-h24-slider').value = String(next);
            document.getElementById('traffic-h24-val').textContent = TE.formatAestShort(engine.h24.timestamps_aest[next]);
            refreshAll();
          }
        }
      },
      engine,
      setTrafficCamera,
      selectTsc
    };
  };
})(window);
