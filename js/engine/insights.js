// Sports-Science Readiness, VO2 Max, Heart Rate Recovery, Breathing & Progress Analytics Engine
import { normalizeWatchSession } from './fit_parser.js';

function median(nums) {
  const arr = nums.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : Math.round((arr[mid - 1] + arr[mid]) / 2);
}

/**
 * Idempotently merges incoming Garmin Watch sessions into BeAthletic state.
 * Updates state.history, state.biometrics, and merges newer weights without clobbering manual logs.
 */
export function mergeWatchSessions(state, rawSessions) {
  const normalized = (rawSessions || []).map(normalizeWatchSession).filter(Boolean);
  if (!normalized.length) return { added: 0, updated: 0 };

  if (!Array.isArray(state.biometrics)) state.biometrics = [];
  if (!Array.isArray(state.history)) state.history = [];

  let added = 0;
  let updated = 0;

  for (const s of normalized) {
    // 1. Merge into state.biometrics (keyed by id)
    const bIdx = state.biometrics.findIndex((b) => b.id === s.id);
    if (bIdx >= 0) {
      state.biometrics[bIdx] = { ...state.biometrics[bIdx], ...s };
      updated++;
    } else {
      state.biometrics.push(s);
      added++;
    }

    // 2. Merge into state.history so Today's weekly checkmarks & Smart Pick recognize watch workouts!
    const hIdx = state.history.findIndex(
      (h) => h.id === s.id || (h.dateISO === s.dateISO && h.source === s.source && Math.abs((h.elapsedSec || 0) - s.elapsedSec) < 120)
    );
    const scoreParts = [];
    if (s.avgHr) scoreParts.push(`Avg ${s.avgHr} bpm`);
    if (s.calories) scoreParts.push(`${s.calories} kcal`);
    if (s.hrr1m) scoreParts.push(`HRR -${s.hrr1m}`);
    const histEntry = {
      id: s.id,
      dateISO: s.dateISO,
      archetypeId: s.archetypeId,
      phase: s.phase,
      durationMin: s.durationMin,
      elapsedSec: s.elapsedSec,
      backStatus: s.backStatus,
      source: s.source,
      avgHr: s.avgHr,
      maxHr: s.maxHr,
      calories: s.calories,
      score: scoreParts.length ? `⌚ ${scoreParts.join(' • ')}` : '⌚ Instinct 3'
    };
    if (hIdx >= 0) state.history[hIdx] = { ...state.history[hIdx], ...histEntry };
    else state.history.push(histEntry);

    // 3. Merge weights if watch sent them
    if (s.weights) {
      for (const [k, v] of Object.entries(s.weights)) {
        const kg = Number(v);
        if (kg > 0) state.weights[k] = kg;
      }
    }
  }

  state.biometrics.sort((a, b) => a.dateISO.localeCompare(b.dateISO) || (a.ts || 0) - (b.ts || 0));
  if (state.biometrics.length > 180) {
    state.biometrics = state.biometrics.slice(-180);
  }
  return { added, updated };
}

/**
 * Computes a 0-100 Daily Athletic Readiness Score + actionable training recommendation
 * from Body Battery, Resting HR drift, Stress, Garmin Recovery Hours, and Lower-Back status.
 */
export function computeReadiness(state) {
  const bios = [...(state.biometrics || [])].sort((a, b) => a.dateISO.localeCompare(b.dateISO));
  const latest = bios[bios.length - 1] || null;
  const backSt = state.settings?.backStatus || 'green';

  if (!latest) {
    return {
      hasData: false,
      score: null,
      tier: 'Connect Watch',
      color: 'var(--cyan)',
      headline: 'Sync your Garmin Instinct 3 to unlock Readiness, VO2 Max & Breathing insights.',
      factors: []
    };
  }

  let score = 78;
  const factors = [];

  // 1. Body Battery (0..100)
  if (latest.bodyBattery > 0) {
    const bbDelta = Math.round((latest.bodyBattery - 60) * 0.45);
    score += bbDelta;
    factors.push({
      label: 'Body Battery',
      value: `${latest.bodyBattery}`,
      status: latest.bodyBattery >= 65 ? 'good' : latest.bodyBattery >= 40 ? 'warn' : 'low'
    });
  }

  // 2. Resting HR drift vs 14-day baseline
  const rhrBase = median(bios.slice(-14).map((b) => b.rhr));
  if (latest.rhr > 0) {
    const drift = rhrBase > 0 ? latest.rhr - rhrBase : 0;
    if (drift >= 5) score -= 14;
    else if (drift >= 3) score -= 7;
    else if (drift <= -2) score += 6;
    factors.push({
      label: 'Resting HR',
      value: `${latest.rhr} bpm${drift > 0 ? ` (+${drift})` : drift < 0 ? ` (${drift})` : ''}`,
      status: drift >= 4 ? 'low' : drift >= 2 ? 'warn' : 'good'
    });
  }

  // 3. Autonomic Stress (0..100, lower is calmer)
  if (latest.stress > 0) {
    if (latest.stress >= 60) score -= 12;
    else if (latest.stress >= 40) score -= 5;
    else if (latest.stress <= 25) score += 5;
    factors.push({
      label: 'Stress',
      value: `${latest.stress}`,
      status: latest.stress <= 30 ? 'good' : latest.stress <= 50 ? 'warn' : 'low'
    });
  }

  // 4. Garmin Recovery Time (hours)
  if (latest.recoveryHrs > 0) {
    if (latest.recoveryHrs >= 36) score -= 14;
    else if (latest.recoveryHrs >= 20) score -= 6;
    factors.push({
      label: 'Recovery',
      value: `${latest.recoveryHrs}h`,
      status: latest.recoveryHrs <= 18 ? 'good' : latest.recoveryHrs <= 30 ? 'warn' : 'low'
    });
  }

  // 5. Lower-Back Check-In Override
  if (backSt === 'red') score = Math.min(score, 42);
  else if (backSt === 'yellow') score -= 10;

  score = Math.max(15, Math.min(100, Math.round(score)));

  let tier = 'Prime';
  let color = 'var(--accent)';
  let headline = 'Strong autonomic recovery — green light for 45–60 min & heavy sets.';
  if (backSt === 'red') {
    tier = 'Protect Back';
    color = 'var(--red)';
    headline = 'Lower back hurts — run the 23 min Gentle Back decompression protocol today.';
  } else if (score >= 82) {
    tier = 'Prime';
    color = 'var(--accent)';
    headline = 'Body Battery & RHR look sharp — great day to push 45–60 min or add +2 kg.';
  } else if (score >= 65) {
    tier = 'Ready';
    color = 'var(--green)';
    headline = 'Solid readiness — stick to your 45 min full-body plan with crisp form.';
  } else if (score >= 48) {
    tier = 'Moderate';
    color = 'var(--amber)';
    headline = 'Mild fatigue signals — consider 30 min or keep Sweat block at Zone 2–3.';
  } else {
    tier = 'Recover';
    color = 'var(--red)';
    headline = 'Elevated strain — swap to 30 min Easy Pump, mobility & nasal Zone 2 flush.';
  }

  return { hasData: true, score, tier, color, headline, factors, latestDate: latest.dateISO };
}

/**
 * Scientific VO2 Max lookup/estimator (works 100% indoors with zero GPS!):
 * 1) Uses native Garmin VO2 Max (vo2Run / vo2Bike) whenever available.
 * 2) Otherwise calculates the validated Uth-Sorensen HR-Ratio VO2 Max:
 *      VO2max = 15.3 * (HR_max / HR_rest)
 *    gently refined by observed 1-minute Heart-Rate Recovery (HRR-1m).
 */
export function resolveSessionVo2(s) {
  const native = s.vo2Run || s.vo2Bike || 0;
  if (native > 0) return { val: Math.round(native), estimated: false };

  const hrRest = s.rhr > 35 && s.rhr < 110
    ? s.rhr
    : (s.minHr > 42 && s.minHr < 95 ? s.minHr : 0);
  if (!hrRest) return { val: 0, estimated: true };

  const hrMax = Math.max(s.hrMaxRef || 192, s.maxHr || 0);
  let est = 15.3 * (hrMax / hrRest);
  // Subtle autonomic fitness calibration from 1-min HR recovery (baseline ~24 bpm drop)
  if (s.hrr1m >= 10) {
    est += Math.max(-2.5, Math.min(3.5, (s.hrr1m - 24) * 0.18));
  }
  const clamped = Math.max(25, Math.min(75, Math.round(est)));
  return { val: clamped, estimated: true };
}

/**
 * Computes longitudinal VO2 Max, Heart Rate Zones, 1-Min HR Recovery, Breathing Efficiency,
 * Cardio Efficiency Index (work per heart beat), and Weight Progression trends.
 */
export function computeFitnessTrends(state) {
  const bios = [...(state.biometrics || [])].sort((a, b) => a.dateISO.localeCompare(b.dateISO));
  const recent = bios.slice(-14);
  const latest = bios[bios.length - 1] || null;

  // VO2 Max series (native Garmin VO2 or validated Uth-Sorensen indoor estimate!)
  const vo2Raw = recent
    .map((b) => {
      const r = resolveSessionVo2(b);
      return { dateISO: b.dateISO, val: r.val, estimated: r.estimated };
    })
    .filter((p) => p.val > 0);
  const vo2Series = vo2Raw.map(({ dateISO, val }) => ({ dateISO, val }));
  const latestVo2Obj = vo2Raw.length ? vo2Raw[vo2Raw.length - 1] : null;
  const latestVo2 = latestVo2Obj ? latestVo2Obj.val : 0;
  const vo2Estimated = latestVo2Obj ? latestVo2Obj.estimated : false;
  const vo2Delta = vo2Series.length >= 2 ? latestVo2 - vo2Series[0].val : 0;
  const vo2Tier = latestVo2 >= 52 ? 'Superior' : latestVo2 >= 46 ? 'Excellent' : latestVo2 >= 41 ? 'Good' : latestVo2 > 0 ? 'Building' : '—';

  // Resting HR series
  const rhrSeries = recent
    .map((b) => ({ dateISO: b.dateISO, val: b.rhr || 0 }))
    .filter((p) => p.val > 0);
  const latestRhr = rhrSeries.length ? rhrSeries[rhrSeries.length - 1].val : 0;
  const rhrDelta = rhrSeries.length >= 2 ? latestRhr - rhrSeries[0].val : 0;

  // 1-Minute Heart-Rate Recovery (HRR-1m)
  const hrrVals = recent.map((b) => b.hrr1m).filter((v) => v > 0);
  const latestHrr = hrrVals.length ? hrrVals[hrrVals.length - 1] : 0;
  const avgHrr = hrrVals.length ? Math.round(hrrVals.reduce((a, b) => a + b, 0) / hrrVals.length) : 0;
  const hrrTier = latestHrr >= 30 ? 'Elite' : latestHrr >= 20 ? 'Strong' : latestHrr >= 12 ? 'Building' : latestHrr > 0 ? 'Fatigued' : '—';

  // 5-Zone HR Distribution (summed over recent sessions, plus latest session)
  const zoneTotals = [0, 0, 0, 0, 0];
  for (const b of recent) {
    if (Array.isArray(b.hrZones) && b.hrZones.length === 5) {
      for (let i = 0; i < 5; i++) zoneTotals[i] += b.hrZones[i] || 0;
    }
  }
  const zoneSum = zoneTotals.reduce((a, b) => a + b, 0);
  const zonePcts = zoneSum > 0
    ? zoneTotals.map((z) => Math.round((z * 100) / zoneSum))
    : [0, 0, 0, 0, 0];

  // Breathing / Respiration Rate & SpO2
  const respSeries = recent
    .map((b) => ({ dateISO: b.dateISO, val: b.respAvg || b.respNow || 0 }))
    .filter((p) => p.val > 0);
  const latestResp = respSeries.length ? respSeries[respSeries.length - 1].val : 0;
  const avgResp = respSeries.length ? Math.round(respSeries.reduce((a, b) => a + b.val, 0) / respSeries.length) : 0;
  const latestSpo2 = [...recent].reverse().find((b) => b.spo2 > 0)?.spo2 || 0;
  const breathingNote = latestResp === 0
    ? 'Optical wrist sensors track resting breathing; pair an HRM chest strap for live mid-set breathing.'
    : latestResp <= 20
      ? 'Controlled nasal/aerobic breathing — strong CO2 tolerance.'
      : latestResp <= 28
        ? 'Healthy vigorous CrossFit ventilation pace.'
        : 'High breathing drive — focus on slow 4s exhales during Rest.';

  // Cardio Efficiency Index (Creative Metric: work minutes * trainingEffect / avgHr * 100)
  const effSeries = recent
    .filter((b) => b.avgHr > 60 && b.elapsedSec >= 600)
    .map((b) => {
      const mins = b.elapsedSec / 60;
      const te = b.trainingEffect > 0 ? b.trainingEffect : 2.5;
      return { dateISO: b.dateISO, val: Math.round(((mins * te) / b.avgHr) * 100) };
    });
  const latestEff = effSeries.length ? effSeries[effSeries.length - 1].val : 0;
  const effDelta = effSeries.length >= 2 ? latestEff - effSeries[0].val : 0;

  // Logged strength load highlights
  const weightEntries = Object.entries(state.weights || {})
    .filter(([, kg]) => Number(kg) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 4);

  return {
    count: bios.length,
    latest,
    vo2: { latest: latestVo2, delta: vo2Delta, tier: vo2Tier, estimated: vo2Estimated, series: vo2Series },
    rhr: { latest: latestRhr, delta: rhrDelta, series: rhrSeries },
    hrr: { latest: latestHrr, avg: avgHrr, tier: hrrTier },
    zones: { totals: zoneTotals, pcts: zonePcts, totalSec: zoneSum },
    breathing: { latest: latestResp, avg: avgResp, spo2: latestSpo2, note: breathingNote, series: respSeries },
    efficiency: { latest: latestEff, delta: effDelta, series: effSeries },
    weightEntries
  };
}

/**
 * Generates realistic 10-day sample Garmin Instinct 3 Solar telemetry so Omar can preview
 * every chart, sparkline, HR zone bar, VO2 Max trend, and Readiness gauge immediately!
 */
export function buildDemoInstinctSessions() {
  const now = new Date();
  const daysBack = [18, 16, 14, 12, 10, 8, 6, 4, 2, 0];
  const samples = [
    { dayId: 1, avgHr: 142, maxHr: 171, hrr1m: 22, z: [360, 720, 960, 480, 120], cal: 410, te10: 31, vo2: 45, rhr: 58, resp: 24, bb: 64, str: 34, spo2: 97, rec: 22 },
    { dayId: 2, avgHr: 138, maxHr: 168, hrr1m: 24, z: [420, 780, 900, 420, 90],  cal: 395, te10: 30, vo2: 45, rhr: 57, resp: 23, bb: 68, str: 30, spo2: 98, rec: 18 },
    { dayId: 3, avgHr: 145, maxHr: 175, hrr1m: 23, z: [300, 660, 980, 560, 150], cal: 445, te10: 34, vo2: 46, rhr: 57, resp: 25, bb: 62, str: 36, spo2: 97, rec: 26 },
    { dayId: 4, avgHr: 124, maxHr: 146, hrr1m: 27, z: [720, 1260, 540, 60, 0],   cal: 315, te10: 23, vo2: 46, rhr: 56, resp: 19, bb: 74, str: 24, spo2: 98, rec: 12 },
    { dayId: 5, avgHr: 146, maxHr: 176, hrr1m: 26, z: [300, 680, 1020, 540, 140],cal: 460, te10: 35, vo2: 46, rhr: 56, resp: 24, bb: 70, str: 28, spo2: 98, rec: 24 },
    { dayId: 6, avgHr: 149, maxHr: 179, hrr1m: 28, z: [280, 600, 960, 660, 180], cal: 490, te10: 37, vo2: 47, rhr: 55, resp: 25, bb: 72, str: 27, spo2: 98, rec: 28 },
    { dayId: 1, avgHr: 139, maxHr: 170, hrr1m: 29, z: [380, 740, 940, 480, 100], cal: 420, te10: 32, vo2: 47, rhr: 55, resp: 22, bb: 76, str: 25, spo2: 98, rec: 18 },
    { dayId: 3, avgHr: 141, maxHr: 173, hrr1m: 31, z: [340, 720, 960, 500, 130], cal: 435, te10: 34, vo2: 48, rhr: 54, resp: 22, bb: 81, str: 22, spo2: 99, rec: 16 },
    { dayId: 5, avgHr: 137, maxHr: 172, hrr1m: 32, z: [360, 780, 920, 480, 110], cal: 430, te10: 34, vo2: 48, rhr: 54, resp: 21, bb: 84, str: 20, spo2: 98, rec: 14 },
    { dayId: 6, avgHr: 140, maxHr: 174, hrr1m: 33, z: [340, 740, 980, 520, 120], cal: 455, te10: 36, vo2: 49, rhr: 53, resp: 20, bb: 86, str: 19, spo2: 99, rec: 14 }
  ];
  return samples.map((s, idx) => {
    const dt = new Date(now.getTime() - daysBack[idx] * 86400000);
    const dateISO = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    return normalizeWatchSession({
      id: `demo-instinct-${idx}`,
      source: 'demo-instinct3',
      dateISO,
      ts: Math.round(dt.getTime() / 1000),
      archetypeId: `FB${s.dayId}`,
      dayId: s.dayId,
      phase: 1,
      durationMin: 45,
      elapsedSec: 2700,
      backStatus: 'green',
      avgHr: s.avgHr,
      maxHr: s.maxHr,
      minHr: s.rhr + 28,
      hrr1m: s.hrr1m,
      hrZones: s.z,
      calories: s.cal,
      te10: s.te10,
      vo2Run: s.vo2,
      rhr: s.rhr,
      respAvg: s.resp,
      bodyBattery: s.bb,
      stress: s.str,
      spo2: s.spo2,
      recoveryHrs: s.rec
    });
  });
}
