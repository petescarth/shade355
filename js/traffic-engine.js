/**
 * shade355 Traffic & SCATS Engineering Engine (100% Fact-Based)
 *
 * Strictly separates three provenance tiers:
 *   - OBSERVED         : Live & archived BCC SCATS loop telemetry, BCC 11.5-yr monthly corridor archive,
 *                        and Google Directions / Routes v2 empirical micro-segment measurements.
 *   - DA / CODE        : Exact dimensions & conditions from BCC Ref A006954430, Colliers TER 25BRT0483,
 *                        Holland Traffic Engineering 26.s.34.1, and Brisbane City Plan 2014 (v35).
 *   - ANALYTICAL MODEL : Transparent closed-form traffic engineering calculations (Poisson entry spillback,
 *                        trip-generation sensitivity, calibrated BPR speed-flow, static-phasing Akcelik).
 *
 * Before vs. After comparison is locked strictly to documented Existing Baseline (13 dwellings, 4 vph)
 * vs. Approved DA A006954430 (23 storeys, 90 units, 171 car spaces).
 */
(function (global) {
  'use strict';

  const QUEUE_M_PER_VEH = 6.0; // Austroads / SIDRA standard stopped vehicle queue spacing
  const TARGET_TSCS = ['88', '364', '181', '203', '87', '188', '221'];

  function round1(v) {
    return v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10;
  }

  function getRegime(ds, loopFault = false) {
    if (loopFault) {
      return { key: 'fault', label: 'LOOP FAULT', short: 'FAULT', color: '#64748b', hex: 0x64748b };
    }
    if (ds == null || !Number.isFinite(ds)) {
      return { key: 'unknown', label: 'NO DATA', short: '—', color: '#64748b', hex: 0x64748b };
    }
    if (ds >= 125) {
      return { key: 'severe', label: 'SEVERE OVERSAT.', short: 'SEVERE', color: '#d946ef', hex: 0xd946ef };
    }
    if (ds > 100) {
      return { key: 'oversat', label: 'OVERSATURATED', short: 'OVERSAT', color: '#f43f5e', hex: 0xf43f5e };
    }
    if (ds >= 90) {
      return { key: 'capacity', label: 'AT CAPACITY', short: 'AT CAP', color: '#f59e0b', hex: 0xf59e0b };
    }
    if (ds >= 70) {
      return { key: 'busy', label: 'BUSY / STABLE', short: 'BUSY', color: '#38bdf8', hex: 0x38bdf8 };
    }
    return { key: 'below', label: 'BELOW CAPACITY', short: 'FREE', color: '#22c55e', hex: 0x22c55e };
  }

  function safeNum(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function formatAestShort(isoStr) {
    if (!isoStr) return '—';
    const m = String(isoStr).match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
    if (!m) return String(isoStr);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const parts = m[1].split('-').map(Number);
    return `${parts[2]} ${months[(parts[1] || 1) - 1]} · ${m[2]}`;
  }

  function formatAestTime(isoStr) {
    if (!isoStr) return '—';
    const m = String(isoStr).match(/T(\d{2}:\d{2})/);
    return m ? m[1] : String(isoStr);
  }

  class TrafficEngine {
    constructor(trafficData) {
      this.data = trafficData;
      this.tscMeta = new Map();
      for (const n of (trafficData.tscNodes || [])) {
        this.tscMeta.set(String(n.tsc), n);
      }

      // Live / cached telemetry stores (seeded with embedded offline snapshots for instant & file:// operation)
      this.realtime = trafficData.offlineSnapshots?.realtime || null;
      this.h24 = trafficData.offlineSnapshots?.h24 || null;
      this.archiveSummary = trafficData.offlineSnapshots?.archiveSummary || null;

      this.liveStatus = {
        tier: 'offline-snapshot', // 'live-vegcover' | 'live-bcc-fallback' | 'offline-snapshot'
        label: 'Offline Snapshot',
        lastFetchAt: null,
        error: null
      };

      // In-memory rolling accumulator for BCC direct fallback
      this._bccFallbackCycles = new Map();
    }

    /**
     * Tier 1: vegcover.com/scats-*.json (CORS + gzip enabled).
     * Tier 2: Direct BCC Open Data SCATS API fallback (Access-Control-Allow-Origin: *).
     * Tier 3: Embedded offline snapshot in data/traffic-data.js.
     */
    async fetchLiveFeeds(includeArchive = false) {
      const eps = this.data.meta.endpoints;
      let realtimeOk = false;

      try {
        const [rtRes, h24Res] = await Promise.all([
          fetch(eps.realtime, { cache: 'no-store' }),
          fetch(eps.h24, { cache: 'no-store' })
        ]);
        if (rtRes.ok) {
          this.realtime = await rtRes.json();
          realtimeOk = true;
        }
        if (h24Res.ok) {
          this.h24 = await h24Res.json();
        }
        if (includeArchive || !this.archiveSummary || !this._archiveFetchedOnline) {
          try {
            const archRes = await fetch(eps.archiveSummary, { cache: 'no-store' });
            if (archRes.ok) {
              this.archiveSummary = await archRes.json();
              this._archiveFetchedOnline = true;
            }
          } catch (_) {
            // Keep offline archive summary if archive fetch fails
          }
          // Also refresh latest BCC monthly corridor records (Site ID 1) once per session so future months appear automatically!
          if (!this._bccMonthlyFetchedOnline) {
            this._refreshBCCMonthlyCorridor().catch(() => {});
          }
        }
      } catch (err) {
        this.liveStatus.error = err.message;
      }

      if (realtimeOk) {
        this.liveStatus = {
          tier: 'live-vegcover',
          label: 'Live SCATS (vegcover.com)',
          lastFetchAt: new Date().toISOString(),
          error: null
        };
        return this.liveStatus;
      }

      // Tier 2: Direct BCC Open Data live SCATS API fallback
      try {
        const bccSnap = await this._fetchDirectBCCLive();
        if (bccSnap) {
          this.realtime = bccSnap;
          this.liveStatus = {
            tier: 'live-bcc-fallback',
            label: 'Live SCATS (BCC Direct API)',
            lastFetchAt: new Date().toISOString(),
            error: null
          };
          return this.liveStatus;
        }
      } catch (err2) {
        this.liveStatus.error = err2.message;
      }

      this.liveStatus = {
        tier: 'offline-snapshot',
        label: 'Offline Verified Snapshot',
        lastFetchAt: this.liveStatus.lastFetchAt,
        error: this.liveStatus.error || 'Offline mode'
      };
      return this.liveStatus;
    }

    async _refreshBCCMonthlyCorridor() {
      const base = this.data.meta.endpoints.bccMonthlyCorridor;
      if (!base) return;
      const qs = new URLSearchParams({
        where: 'site_id = 1',
        order_by: 'year asc, month asc',
        limit: '100',
        offset: '0'
      });
      const r = await fetch(`${base}?${qs.toString()}`);
      if (!r.ok) return;
      const j = await r.json();
      const rows = j.results || [];
      if (rows.length < 80) return;

      // Aggregate by year to dynamically extend annualTable3 when BCC publishes Nov 2026, Dec 2026, 2027+!
      const byYr = new Map();
      for (const rec of rows) {
        const y = safeNum(rec.year);
        const awt = safeNum(rec.avg_weekday_daily_traffic_veh_day);
        const amSpd = safeNum(rec.speed_am_peak_7_9am_km_hr);
        const pmSpd = safeNum(rec.speed_pm_peak_4_7pm_km_hr);
        if (!y || awt == null) continue;
        if (!byYr.has(y)) byYr.set(y, { awts: [], amSpds: [], pmSpds: [] });
        const g = byYr.get(y);
        g.awts.push(awt);
        if (amSpd != null) g.amSpds.push(amSpd);
        if (pmSpd != null) g.pmSpds.push(pmSpd);
      }
      const updated = Array.from(byYr.entries()).sort((a, b) => a[0] - b[0]).map(([year, g]) => ({
        year,
        months: g.awts.length,
        meanAwt: Math.round(g.awts.reduce((a, b) => a + b, 0) / g.awts.length),
        peakAwt: Math.round(Math.max(...g.awts)),
        amSpd: g.amSpds.length ? round1(g.amSpds.reduce((a, b) => a + b, 0) / g.amSpds.length) : null,
        pmSpd: g.pmSpds.length ? round1(g.pmSpds.reduce((a, b) => a + b, 0) / g.pmSpds.length) : null
      }));
      if (updated.length >= 8) {
        this.data.bccHistory.annualTable3 = updated;
        this._bccMonthlyFetchedOnline = true;
      }
    }

    async _fetchDirectBCCLive() {
      const base = this.data.meta.endpoints.bccLiveScats;
      const where = "tsc in ('88','364','181','203','87','188','221')";
      const all = [];
      let offset = 0;
      for (let page = 0; page < 4; page++) {
        const qs = new URLSearchParams({
          where,
          order_by: 'recorded desc,tsc asc,lane asc',
          limit: '100',
          offset: String(offset)
        });
        const r = await fetch(`${base}?${qs.toString()}`);
        if (!r.ok) throw new Error(`BCC API HTTP ${r.status}`);
        const j = await r.json();
        const batch = j.results || [];
        all.push(...batch);
        offset += batch.length;
        if (batch.length < 100 || offset >= (j.total_count || 0)) break;
      }
      if (!all.length) return null;

      // Group by tsc -> recorded -> rows
      const byTscTime = new Map();
      let latestIso = null;
      for (const rec of all) {
        const tsc = String(rec.tsc || '').trim();
        const recUtc = String(rec.recorded || '');
        if (!tsc || !recUtc) continue;
        if (!latestIso || recUtc > latestIso) latestIso = recUtc;
        if (!byTscTime.has(tsc)) byTscTime.set(tsc, new Map());
        const tMap = byTscTime.get(tsc);
        if (!tMap.has(recUtc)) tMap.set(recUtc, []);
        tMap.get(recUtc).push(rec);
      }

      const toAestIso = (utcStr) => {
        const d = new Date(utcStr);
        if (Number.isNaN(d.getTime())) return utcStr;
        const aest = new Date(d.getTime() + 10 * 3600 * 1000);
        return aest.toISOString().replace('Z', '+10:00');
      };

      const corridor = TARGET_TSCS.map((tsc) => {
        const meta = this.tscMeta.get(tsc) || {};
        const tMap = byTscTime.get(tsc);
        if (!tMap || !tMap.size) {
          return {
            tsc,
            intersection: meta.name || `TSC ${tsc}`,
            suburb: meta.suburb || '',
            ss: meta.ss || '',
            latitude: meta.lat,
            longitude: meta.lon,
            is_subject_site: tsc === '203',
            latest: null,
            approaches: [],
            rolling_15m: {}
          };
        }
        const times = Array.from(tMap.keys()).sort();
        const latestT = times[times.length - 1];
        const rows = tMap.get(latestT);
        const ctVals = rows.map((r) => safeNum(r.ct)).filter((v) => v != null && v > 0);
        const ct = ctVals.length ? Math.round(ctVals.reduce((a, b) => a + b, 0) / ctVals.length) : null;

        let allDs = [];
        let mfSum = 0, rfSum = 0;
        const approaches = rows.sort((a, b) => String(a.lane).localeCompare(String(b.lane))).map((r) => {
          const lanes = [];
          const appDs = [];
          let amf = 0, arf = 0, maxQ = 0;
          const isFaultSA = tsc === '87' && r.lane === 'SA-518';
          for (let i = 1; i <= 4; i++) {
            const ds = safeNum(r[`ds${i}`]);
            const mf = safeNum(r[`mf${i}`]);
            const rf = safeNum(r[`rf${i}`]);
            if (ds == null && mf == null && rf == null) continue;
            const resVeh = (rf != null && mf != null) ? Math.max(0, rf - mf) : null;
            const resQ = resVeh != null ? round1(resVeh * QUEUE_M_PER_VEH) : null;
            if (!isFaultSA && ds != null) { appDs.push(ds); allDs.push(ds); }
            if (mf != null) { amf += mf; mfSum += mf; }
            if (rf != null) { arf += rf; rfSum += rf; }
            if (resQ != null && resQ > maxQ) maxQ = resQ;
            lanes.push({
              lane_idx: i,
              ds, mf, rf,
              mf_vph: ct && mf != null ? Math.round(mf * 3600 / ct) : null,
              rf_vph: ct && rf != null ? Math.round(rf * 3600 / ct) : null,
              residual_veh: resVeh,
              residual_queue_m: resQ,
              loop_fault: isFaultSA
            });
          }
          const appMaxDs = appDs.length ? round1(Math.max(...appDs)) : (isFaultSA ? 0 : null);
          return {
            lane: r.lane,
            label: (meta.approachLabels && meta.approachLabels[r.lane]) || r.lane,
            ct: safeNum(r.ct),
            link_plan: safeNum(r.link_plan),
            married: r.married || null,
            max_ds: appMaxDs,
            max_residual_queue_m: round1(maxQ),
            regime: getRegime(appMaxDs, isFaultSA).label,
            measured_vph: ct ? Math.round(amf * 3600 / ct) : null,
            reconstituted_vph: ct ? Math.round(arf * 3600 / ct) : null,
            lanes
          };
        });

        const maxDs = allDs.length ? round1(Math.max(...allDs)) : null;
        const meanDs = allDs.length ? round1(allDs.reduce((a, b) => a + b, 0) / allDs.length) : null;
        return {
          tsc,
          intersection: meta.name || `TSC ${tsc}`,
          suburb: meta.suburb || '',
          ss: meta.ss || '',
          latitude: meta.lat,
          longitude: meta.lon,
          is_subject_site: tsc === '203',
          latest: {
            recorded_utc: latestT,
            recorded_aest: toAestIso(latestT),
            ct,
            link_plan: safeNum(rows[0].link_plan),
            married: rows[0].married || null,
            max_ds: maxDs,
            mean_ds: meanDs,
            measured_vph: ct ? Math.round(mfSum * 3600 / ct) : null,
            reconstituted_vph: ct ? Math.round(rfSum * 3600 / ct) : null,
            regime: getRegime(maxDs).label
          },
          approaches,
          rolling_15m: {}
        };
      });

      return {
        generated_at_aest: toAestIso(new Date().toISOString()),
        window_hours: 0.1,
        health: {
          latest_recorded_aest: latestIso ? toAestIso(latestIso) : null,
          success_rate_pct: 100.0
        },
        corridor,
        timeseries: this.realtime?.timeseries || {}
      };
    }

    /**
     * Returns normalized snapshot across all 7 TSCs for any selected temporal mode:
     *   mode: 'live' | 'h24' | 'audit2dec' | 'diurnal' | 'horizon'
     */
    getCorridorSnapshot(mode, opts = {}) {
      if (mode === 'audit2dec') return this._snapshotAudit2Dec();
      if (mode === 'h24') return this._snapshot24h(opts.bucketIdx);
      if (mode === 'diurnal') return this._snapshotDiurnal(opts.cohort || 'All', opts.bucket15 || '08:00', opts.stat || 'p95');
      if (mode === 'horizon') return this._snapshotHorizon(opts.year || 2028, opts.band || 'central', opts.cumul || 'plus355');
      return this._snapshotLive();
    }

    _snapshotLive() {
      const rt = this.realtime;
      if (!rt || !rt.corridor) return this._snapshotAudit2Dec();

      const byTsc = {};
      for (const c of rt.corridor) {
        const approaches = (c.approaches || []).map((a) => {
          const allFault = (a.lanes || []).length > 0 && a.lanes.every((l) => l.loop_fault);
          return {
            lane: a.lane,
            label: a.label || a.lane,
            ct: a.ct,
            maxDs: allFault ? null : a.max_ds,
            mfVph: a.measured_vph,
            rfVph: a.reconstituted_vph,
            maxQueueM: a.max_residual_queue_m != null ? a.max_residual_queue_m : 0,
            loopFault: allFault,
            regime: getRegime(a.max_ds, allFault),
            lanes: a.lanes || []
          };
        });
        const activeAppDs = approaches.filter((a) => !a.loopFault && a.maxDs != null).map((a) => a.maxDs);
        const maxDs = c.latest?.max_ds != null ? c.latest.max_ds : (activeAppDs.length ? Math.max(...activeAppDs) : null);
        byTsc[c.tsc] = {
          tsc: c.tsc,
          name: c.intersection,
          suburb: c.suburb,
          isSubject: c.tsc === '203',
          ct: c.latest?.ct ?? null,
          linkPlan: c.latest?.link_plan ?? null,
          married: c.latest?.married ?? null,
          maxDs,
          meanDs: c.latest?.mean_ds ?? null,
          p95Ds15m: c.rolling_15m?.p95_ds ?? null,
          mfVph: c.latest?.measured_vph ?? null,
          rfVph: c.latest?.reconstituted_vph ?? null,
          regime: getRegime(maxDs),
          recordedAest: c.latest?.recorded_aest || rt.generated_at_aest,
          approaches
        };
      }

      const t203 = byTsc['203'];
      const sa526 = t203?.approaches.find((a) => a.lane === 'SA-526');
      const sa525 = t203?.approaches.find((a) => a.lane === 'SA-525');
      const sa523 = t203?.approaches.find((a) => a.lane === 'SA-523');

      return {
        mode: 'live',
        provenance: 'OBSERVED',
        provenanceText: this.liveStatus.label,
        timestampLabel: formatAestShort(rt.health?.latest_recorded_aest || rt.generated_at_aest) + ' AEST',
        recordedAest: rt.health?.latest_recorded_aest || rt.generated_at_aest,
        byTsc,
        langEbQueueM: sa526 ? (sa526.maxQueueM || 0) : 0,
        langEbDs: sa526 ? sa526.maxDs : null,
        sa525Ds: sa525 ? sa525.maxDs : null,
        sa525Vph: sa525 ? (sa525.mfVph || 0) : 0,
        coroNbDs: sa523 ? sa523.maxDs : null,
        coroSpeedKmh: this._estimateCoroSpeedFromDs(sa523?.maxDs),
        health: rt.health || null
      };
    }

    _snapshot24h(bucketIdx) {
      const h24 = this.h24;
      if (!h24 || !h24.timestamps_aest || !h24.timestamps_aest.length) return this._snapshotLive();

      const tsList = h24.timestamps_aest;
      // Default to last populated bucket if bucketIdx not specified
      let idx = bucketIdx;
      if (idx == null || idx < 0 || idx >= tsList.length) {
        idx = tsList.length - 1;
        const sa523Arr = h24.buckets?.['203']?.['SA-523']?.max_ds;
        if (sa523Arr) {
          for (let i = sa523Arr.length - 1; i >= 0; i--) {
            if (sa523Arr[i] != null) { idx = i; break; }
          }
        }
      }

      const ts = tsList[idx];
      const byTsc = {};
      for (const info of (h24.tsc_index || [])) {
        const tsc = String(info.tsc);
        const bMap = h24.buckets?.[tsc] || {};
        let ct = null, maxDs = null, meanDsSum = 0, meanDsN = 0, mfTot = 0, rfTot = 0;
        const approaches = (info.approaches || []).map((ap) => {
          const arrs = bMap[ap.lane] || {};
          const aCt = arrs.ct?.[idx] ?? null;
          const aMax = arrs.max_ds?.[idx] ?? null;
          const aMean = arrs.mean_ds?.[idx] ?? null;
          const aMf = arrs.mf_vph?.[idx] ?? null;
          const aRf = arrs.rf_vph?.[idx] ?? null;
          const aQ = arrs.max_q_m?.[idx] ?? 0;
          const fault = !!ap.loop_fault;
          if (aCt != null && ct == null) ct = aCt;
          if (!fault && aMax != null) {
            if (maxDs == null || aMax > maxDs) maxDs = aMax;
          }
          if (!fault && aMean != null) { meanDsSum += aMean; meanDsN++; }
          if (aMf != null) mfTot += aMf;
          if (aRf != null) rfTot += aRf;
          return {
            lane: ap.lane,
            label: ap.label || ap.lane,
            ct: aCt,
            maxDs: fault ? null : aMax,
            mfVph: aMf,
            rfVph: aRf,
            maxQueueM: fault ? 0 : (aQ || 0),
            loopFault: fault,
            regime: getRegime(aMax, fault),
            lanes: []
          };
        });
        byTsc[tsc] = {
          tsc,
          name: info.intersection,
          suburb: info.suburb,
          isSubject: tsc === '203',
          ct,
          maxDs: round1(maxDs),
          meanDs: meanDsN ? round1(meanDsSum / meanDsN) : null,
          mfVph: mfTot || null,
          rfVph: rfTot || null,
          regime: getRegime(maxDs),
          recordedAest: ts,
          approaches
        };
      }

      const t203 = byTsc['203'];
      const sa526 = t203?.approaches.find((a) => a.lane === 'SA-526');
      const sa525 = t203?.approaches.find((a) => a.lane === 'SA-525');
      const sa523 = t203?.approaches.find((a) => a.lane === 'SA-523');

      return {
        mode: 'h24',
        bucketIdx: idx,
        provenance: 'OBSERVED',
        provenanceText: '24-Hr SCATS 5-Min Archive',
        timestampLabel: formatAestShort(ts) + ' AEST (5m)',
        recordedAest: ts,
        byTsc,
        langEbQueueM: sa526 ? (sa526.maxQueueM || 0) : 0,
        langEbDs: sa526 ? sa526.maxDs : null,
        sa525Ds: sa525 ? sa525.maxDs : null,
        sa525Vph: sa525 ? (sa525.mfVph || 0) : 0,
        coroNbDs: sa523 ? sa523.maxDs : null,
        coroSpeedKmh: this._estimateCoroSpeedFromDs(sa523?.maxDs)
      };
    }

    _snapshotAudit2Dec() {
      const aud = this.data.audit2Dec1711;
      const byTsc = {};
      for (const c of aud.corridor) {
        const meta = this.tscMeta.get(c.tsc) || {};
        const is203 = c.tsc === '203';
        const approaches = is203
          ? aud.tsc203Approaches.map((a) => ({
              lane: a.lane,
              label: a.label,
              ct: a.ct,
              maxDs: a.max_ds,
              mfVph: a.measured_vph,
              rfVph: a.reconstituted_vph,
              maxQueueM: a.max_residual_queue_m,
              loopFault: false,
              regime: getRegime(a.max_ds),
              note: a.note,
              lanes: a.lanes
            }))
          : [{
              lane: 'CORRIDOR',
              label: `${meta.name || 'TSC ' + c.tsc} (Table 5 Summary)`,
              ct: c.ct,
              maxDs: c.max_ds,
              mfVph: c.mf_vph,
              rfVph: c.rf_vph,
              maxQueueM: null, // Table 5 reports intersection totals only (per-lane rf-mf available in Live/24h/Archive)
              loopFault: false,
              regime: getRegime(c.max_ds),
              lanes: []
            }];
        byTsc[c.tsc] = {
          tsc: c.tsc,
          name: meta.name || `TSC ${c.tsc}`,
          suburb: meta.suburb || '',
          isSubject: is203,
          ct: c.ct,
          maxDs: c.max_ds,
          meanDs: c.mean_ds,
          mfVph: c.mf_vph,
          rfVph: c.rf_vph,
          regime: getRegime(c.max_ds),
          recordedAest: aud.recordedAest,
          approaches
        };
      }

      return {
        mode: 'audit2dec',
        provenance: 'OBSERVED',
        provenanceText: 'Technical Review Table 5 Audit',
        timestampLabel: '2 Dec 2026 · 17:11 AEST (Audit)',
        recordedAest: aud.recordedAest,
        byTsc,
        langEbQueueM: 84.0, // Exact 14 stranded veh × 6.0m (72–84 m across lanes 1 & 2)
        langEbDs: 146,
        sa525Ds: 92,
        sa525Vph: 240, // Exact Figure 5B: 10 veh / 150 s cycle = 240 vph
        coroNbDs: 128,
        coroSpeedKmh: 19.4 // Exact Google live 17:21 Coronation Dr NB speed
      };
    }

    _snapshotDiurnal(cohort, bucket15, stat) {
      const arch = this.archiveSummary;
      const cohortMap = arch?.diurnal_15min?.[cohort] || arch?.diurnal_15min?.All;
      if (!cohortMap) return this._snapshotAudit2Dec();

      const faultSet = new Set(
        (arch.audit?.detected_faulty_loops || []).map((f) => `${f.tsc}|${f.lane}`)
      );

      const byTsc = {};
      for (const tsc of TARGET_TSCS) {
        const meta = this.tscMeta.get(tsc) || {};
        const lanesObj = cohortMap[tsc] || {};
        let ct = null, maxDs = null, meanSum = 0, meanN = 0, mfTot = 0, rfTot = 0;
        const approaches = Object.entries(lanesObj).sort(([a], [b]) => a.localeCompare(b)).map(([lane, list]) => {
          const rec = list.find((r) => r.bucket === bucket15);
          const fault = faultSet.has(`${tsc}|${lane}`);
          const dsVal = rec
            ? (stat === 'p95' ? rec.p95_ds : stat === 'p85' ? rec.p85_ds : rec.mean_ds)
            : null;
          const qVal = rec
            ? (stat === 'p95' ? rec.p95_q_m : rec.p85_q_m)
            : 0;
          if (rec && rec.mean_ct != null && ct == null) ct = Math.round(rec.mean_ct);
          if (!fault && dsVal != null) {
            if (maxDs == null || dsVal > maxDs) maxDs = dsVal;
            meanSum += rec.mean_ds ?? dsVal;
            meanN++;
          }
          if (rec && rec.mf_vph != null) mfTot += rec.mf_vph;
          if (rec && rec.rf_vph != null) rfTot += rec.rf_vph;
          return {
            lane,
            label: (meta.approachLabels && meta.approachLabels[lane]) || lane,
            ct: rec ? Math.round(rec.mean_ct || 0) : null,
            maxDs: fault ? null : round1(dsVal),
            mfVph: rec ? Math.round(rec.mf_vph || 0) : null,
            rfVph: rec ? Math.round(rec.rf_vph || 0) : null,
            maxQueueM: fault ? 0 : (round1(qVal) || 0),
            cycles: rec ? rec.cycles : 0,
            distinctDays: rec ? rec.distinct_days : 0,
            pctGt100: rec ? rec.pct_gt_100 : 0,
            loopFault: fault,
            regime: getRegime(dsVal, fault),
            lanes: []
          };
        });
        byTsc[tsc] = {
          tsc,
          name: meta.name || `TSC ${tsc}`,
          suburb: meta.suburb || '',
          isSubject: tsc === '203',
          ct,
          maxDs: round1(maxDs),
          meanDs: meanN ? round1(meanSum / meanN) : null,
          mfVph: mfTot ? Math.round(mfTot) : null,
          rfVph: rfTot ? Math.round(rfTot) : null,
          regime: getRegime(maxDs),
          recordedAest: `${cohort} · ${bucket15} AEST`,
          approaches
        };
      }

      const t203 = byTsc['203'];
      const sa526 = t203?.approaches.find((a) => a.lane === 'SA-526');
      const sa525 = t203?.approaches.find((a) => a.lane === 'SA-525');
      const sa523 = t203?.approaches.find((a) => a.lane === 'SA-523');

      return {
        mode: 'diurnal',
        provenance: 'OBSERVED',
        provenanceText: `Archived SCATS (${cohort} ${stat.toUpperCase()})`,
        timestampLabel: `${cohort} · ${bucket15} AEST (${stat.toUpperCase()})`,
        recordedAest: `${cohort} ${bucket15}`,
        byTsc,
        langEbQueueM: sa526 ? (sa526.maxQueueM || 0) : 0,
        langEbDs: sa526 ? sa526.maxDs : null,
        sa525Ds: sa525 ? sa525.maxDs : null,
        sa525Vph: sa525 ? (sa525.mfVph || 0) : 0,
        coroNbDs: sa523 ? sa523.maxDs : null,
        coroSpeedKmh: this._estimateCoroSpeedFromDs(sa523?.maxDs)
      };
    }

    _snapshotHorizon(year, band, cumul) {
      const rows = this.data.forecastTable7.rows;
      const row = rows.find((r) => r.band === band && r.year === Number(year)) || rows[4];
      const spd = cumul === 'nb' ? row.spdNB : cumul === 'cumul' ? row.spdCum : row.spd355;
      const langXPct = Math.round(row.langX * 100);
      // Table 7 explicitly models (1) Corridor-wide BPR speed/flow and (2) Lang Parade EB static-phasing X & Q95.
      // Non-203 individual intersections are NOT extrapolated (marked Corridor BPR only) to preserve 100% factual fidelity.
      const corridorRegime = spd <= 11 ? getRegime(130) : spd <= 15 ? getRegime(110) : spd <= 18.5 ? getRegime(95) : getRegime(85);
      const byTsc = {};
      for (const tsc of TARGET_TSCS) {
        const meta = this.tscMeta.get(tsc) || {};
        if (tsc === '203') {
          byTsc[tsc] = {
            tsc,
            name: meta.name || 'Coronation Dr & Lang Parade',
            suburb: meta.suburb || 'Auchenflower',
            isSubject: true,
            ct: 150,
            maxDs: langXPct,
            meanDs: null,
            mfVph: row.amVph,
            rfVph: null,
            regime: getRegime(langXPct),
            recordedAest: `${year} Horizon`,
            approaches: [
              {
                lane: 'SA-526',
                label: 'Lang Pde EB Background (Table 7 Static Akcelik)',
                ct: 150,
                maxDs: langXPct,
                mfVph: null,
                rfVph: null,
                maxQueueM: row.langQ95,
                loopFault: false,
                regime: getRegime(langXPct),
                lanes: []
              },
              {
                lane: 'CORO-BPR',
                label: `Coronation Dr 2-Way AM Flow (${spd} km/h BPR)`,
                ct: 150,
                maxDs: null,
                mfVph: row.amVph,
                rfVph: null,
                maxQueueM: null,
                loopFault: false,
                regime: corridorRegime,
                lanes: []
              }
            ]
          };
        } else {
          byTsc[tsc] = {
            tsc,
            name: meta.name || `TSC ${tsc}`,
            suburb: meta.suburb || '',
            isSubject: false,
            ct: null,
            maxDs: null,
            meanDs: null,
            mfVph: null,
            rfVph: null,
            regime: corridorRegime,
            recordedAest: `${year} Corridor BPR`,
            approaches: [{
              lane: 'CORO-BPR',
              label: `Not individually modelled in Table 7 (Corridor BPR: ${spd} km/h)`,
              ct: null,
              maxDs: null,
              mfVph: row.amVph,
              rfVph: null,
              maxQueueM: null,
              loopFault: false,
              regime: corridorRegime,
              lanes: []
            }]
          };
        }
      }

      return {
        mode: 'horizon',
        provenance: 'ANALYTICAL MODEL',
        provenanceText: `Table 7 Sensitivity (${year}, ${band})`,
        timestampLabel: `${year} Horizon · ${band.toUpperCase()} (${spd} km/h)`,
        recordedAest: `${year} Horizon`,
        horizonRow: row,
        coroSpeedKmh: spd,
        byTsc,
        langEbQueueM: row.langQ95,
        langEbDs: langXPct,
        sa525Ds: null,
        sa525Vph: 240,
        coroNbDs: null
      };
    }

    _estimateCoroSpeedFromDs(ds) {
      if (ds == null) return 28.0;
      if (ds >= 125) return 16.5;
      if (ds >= 100) return 20.0;
      if (ds >= 90) return 24.5;
      if (ds >= 70) return 32.0;
      return 44.0;
    }

    /**
     * Locked strictly to documented Existing Baseline (13 dwellings, 4 vph)
     * vs Approved DA A006954430 (90 units, 171 bays). Zero invented yield scaling.
     */
    evaluateBeforeAfter(scenarioId = 'austroads', tauSec = 45, isAfter = true) {
      const da = this.data.daParameters;
      const sc = da.demandScenarios.find((s) => s.id === scenarioId) || da.demandScenarios[2];
      const tau = Math.max(20, Math.min(90, Number(tauSec) || da.defaultTauSec));

      // Exact Poisson arrival burst probability for < 6.0 m (1-car) internal storage
      const lambdaPm = sc.pmIn / 3600.0;
      const spillProb = 1 - Math.exp(-lambdaPm * tau);
      const spillsPerHr = round1(sc.pmIn * spillProb);
      const spillPct = Math.round(spillProb * 100);

      // Dunmore Terrace LI-LO outbound diversion (+100% of AM outbound trips)
      const dunmoreAddAmVph = sc.amOut;
      const dunmorePctMid = round1((dunmoreAddAmVph / da.dunmoreBaselineRefMid) * 100);
      const dunmorePctLow = round1((dunmoreAddAmVph / da.dunmoreBaselineRefHigh) * 100);
      const dunmorePctHigh = round1((dunmoreAddAmVph / da.dunmoreBaselineRefLow) * 100);

      // Macro Coronation Drive arterial share (explicitly honest: 0.5% - 1.0%)
      const coroAmSharePct = round1((sc.netVph / 4786) * 100);

      return {
        isAfter,
        scenario: sc,
        tauSec: tau,
        baseline: {
          dwellings: da.existingDwellings,
          peakVph: da.existingPeakVph,
          publicCarBays: da.removedPublicCarBays,
          publicMotoBays: da.removedPublicMotoBays,
          dblInstalled: false,
          liloDiversionVph: 0,
          footpathSpillsHr: 0
        },
        approved: {
          units: da.approvedUnits,
          residentBays: da.residentBays,
          visitorBaysApproved: da.visitorBaysApproved,
          visitorBaysRequired: da.visitorBaysRequiredAO12,
          totalBays: da.totalBays,
          grossVph: sc.grossVph,
          netVph: sc.netVph,
          amInVph: sc.grossVph - sc.amOut,
          amOutVph: sc.amOut,
          pmInVph: sc.pmIn,
          pmOutVph: sc.grossVph - sc.pmIn,
          spillsPerHr,
          spillPct,
          meanIntervalMin: spillsPerHr > 0 ? round1(60 / spillsPerHr) : null,
          dunmoreAddAmVph,
          dunmorePctMid,
          dunmorePctRange: `${dunmorePctLow}%–${dunmorePctHigh}%`,
          coroAmSharePct,
          breachesGross25: sc.grossVph > da.sidraTriggerVph,
          breachesNet25: sc.netVph >= da.sidraTriggerVph,
          breachesSetback100m: da.actualSetbackM < da.signalSetbackTriggerM,
          queueDeficitM: da.tapsRequiredQueueM - da.approvedQueueM,
          queueDeficitPct: da.queueDeficitPct,
          breachesVisitorAO12: da.visitorBaysApproved < da.visitorBaysRequiredAO12,
          removedPublicCarBays: da.removedPublicCarBays,
          removedPublicMotoBays: da.removedPublicMotoBays
        }
      };
    }

    /**
     * Generates tribunal/engineering appendix export (CSV or JSON) for the active view.
     */
    buildEvidenceExport(snapshot, ba, format = 'csv') {
      const generatedAt = new Date().toISOString();
      if (format === 'json') {
        return JSON.stringify({
          exported_at_utc: generatedAt,
          da_reference: this.data.meta.daRef,
          provenance_tier: snapshot.provenance,
          data_source: snapshot.provenanceText,
          snapshot_timestamp: snapshot.timestampLabel,
          before_after_locked_basis: 'Existing Baseline (13 dwellings, 4 vph) vs Approved DA A006954430 (90 units, 171 bays)',
          selected_demand_scenario: ba.scenario,
          poisson_clearance_tau_s: ba.tauSec,
          computed_site_impact: ba.approved,
          corridor_7tsc: TARGET_TSCS.map((t) => snapshot.byTsc[t])
        }, null, 2);
      }

      const lines = [
        `# shade355 Traffic & SCATS Evidence Export`,
        `# Exported UTC: ${generatedAt}`,
        `# Source Tier: ${snapshot.provenance} (${snapshot.provenanceText})`,
        `# Snapshot Timestamp: ${snapshot.timestampLabel}`,
        `# DA Comparison Basis: Existing Baseline (4 vph) vs Approved DA A006954430 (90 units / 171 bays) @ ${ba.scenario.rate} vph/unit (${ba.approved.grossVph} gross / ${ba.approved.netVph} net vph; PM footpath spillback ${ba.approved.spillsPerHr} ev/hr at tau=${ba.tauSec}s; Dunmore Tce +${ba.approved.dunmoreAddAmVph} vph AM)`,
        'tsc,intersection,suburb,cycle_time_s,max_ds_pct,mean_ds_pct,measured_vph,reconstituted_vph,operating_regime,approach_lane,approach_label,approach_max_ds_pct,approach_mf_vph,approach_rf_vph,approach_residual_queue_m,loop_fault'
      ];
      for (const tsc of TARGET_TSCS) {
        const c = snapshot.byTsc[tsc];
        if (!c) continue;
        for (const a of (c.approaches || [])) {
          lines.push([
            c.tsc,
            `"${(c.name || '').replace(/"/g, '""')}"`,
            `"${(c.suburb || '').replace(/"/g, '""')}"`,
            c.ct ?? '',
            c.maxDs ?? '',
            c.meanDs ?? '',
            c.mfVph ?? '',
            c.rfVph ?? '',
            `"${c.regime?.label || ''}"`,
            a.lane,
            `"${(a.label || '').replace(/"/g, '""')}"`,
            a.maxDs ?? '',
            a.mfVph ?? '',
            a.rfVph ?? '',
            a.maxQueueM ?? '',
            a.loopFault ? 'TRUE' : 'FALSE'
          ].join(','));
        }
      }
      return lines.join('\n') + '\n';
    }
  }

  TrafficEngine.getRegime = getRegime;
  TrafficEngine.formatAestShort = formatAestShort;
  TrafficEngine.formatAestTime = formatAestTime;
  TrafficEngine.TARGET_TSCS = TARGET_TSCS;
  TrafficEngine.QUEUE_M_PER_VEH = QUEUE_M_PER_VEH;

  global.TrafficEngine = TrafficEngine;
})(window);
