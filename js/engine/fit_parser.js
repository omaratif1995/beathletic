// Zero-dependency Garmin .FIT binary activity parser + BeAthletic Watch JSON normalizer.
// Runs 100% locally in the phone browser with zero backend required!

const FIT_EPOCH_MS = Date.UTC(1989, 11, 31, 0, 0, 0); // Garmin FIT epoch: 1989-12-31 00:00:00 UTC

function fitTsToDateISO(fitSec) {
  if (!fitSec || fitSec < 100000000) return new Date().toISOString().slice(0, 10);
  const d = new Date(FIT_EPOCH_MS + fitSec * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function readFitField(view, off, size, baseType, littleEndian) {
  const bt = baseType & 0x1f;
  try {
    if (bt === 0 || bt === 2 || bt === 10) {
      const v = view.getUint8(off);
      return v === 0xff ? null : v;
    }
    if (bt === 1) {
      const v = view.getInt8(off);
      return v === 0x7f ? null : v;
    }
    if (bt === 3 && size >= 2) {
      const v = view.getInt16(off, littleEndian);
      return v === 0x7fff ? null : v;
    }
    if ((bt === 4 || bt === 11) && size >= 2) {
      const v = view.getUint16(off, littleEndian);
      return v === 0xffff ? null : v;
    }
    if (bt === 5 && size >= 4) {
      const v = view.getInt32(off, littleEndian);
      return v === 0x7fffffff ? null : v;
    }
    if ((bt === 6 || bt === 12) && size >= 4) {
      const v = view.getUint32(off, littleEndian);
      return v === 0xffffffff ? null : v;
    }
    if (bt === 8 && size >= 4) {
      const v = view.getFloat32(off, littleEndian);
      return Number.isFinite(v) ? v : null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Parses a raw Garmin .FIT file ArrayBuffer into a normalized BeAthletic Watch Session object.
 * Extracts session summary (duration, avg/max HR, calories, training effect, respiration)
 * AND per-record heart rate stream -> 5-zone HR distribution + 1-min HR recovery (HRR-1m).
 */
export function parseGarminFitBuffer(arrayBuffer, maxHrEstimate = 190) {
  const view = new DataView(arrayBuffer);
  if (view.byteLength < 16) throw new Error('File too small to be a valid Garmin FIT file.');

  const headerSize = view.getUint8(0);
  if (headerSize < 12 || headerSize > view.byteLength) {
    throw new Error('Invalid FIT header size.');
  }
  const sig = String.fromCharCode(
    view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11)
  );
  if (sig !== '.FIT') throw new Error('Not a Garmin .FIT binary file.');

  const dataSize = view.getUint32(4, true);
  const dataEnd = Math.min(view.byteLength, headerSize + dataSize);

  const localDefs = new Map();
  let off = headerSize;

  let sessionStartTs = 0;
  let elapsedSec = 0;
  let avgHr = 0;
  let maxHr = 0;
  let calories = 0;
  let te10 = 0;
  let respAvg = 0;
  const hrSeries = []; // { ts, hr }
  const respSeries = [];

  while (off < dataEnd) {
    const hdr = view.getUint8(off++);
    if ((hdr & 0x80) !== 0) {
      // Compressed timestamp data message
      const localNum = (hdr >> 5) & 0x03;
      const def = localDefs.get(localNum);
      if (!def) break;
      off += def.totalSize;
      continue;
    }

    const isDef = (hdr & 0x40) !== 0;
    const hasDevFields = (hdr & 0x20) !== 0;
    const localNum = hdr & 0x0f;

    if (isDef) {
      if (off + 5 > dataEnd) break;
      off++; // reserved
      const arch = view.getUint8(off++); // 0 = little-endian, 1 = big-endian
      const le = arch === 0;
      const globalMsgNum = view.getUint16(off, le);
      off += 2;
      const numFields = view.getUint8(off++);
      const fields = [];
      let totalSize = 0;
      for (let i = 0; i < numFields && off + 3 <= dataEnd; i++) {
        const fNum = view.getUint8(off++);
        const fSize = view.getUint8(off++);
        const fType = view.getUint8(off++);
        fields.push({ fNum, fSize, fType });
        totalSize += fSize;
      }
      if (hasDevFields && off < dataEnd) {
        const numDev = view.getUint8(off++);
        for (let i = 0; i < numDev && off + 3 <= dataEnd; i++) {
          off++;
          const dSize = view.getUint8(off++);
          off++;
          totalSize += dSize;
        }
      }
      localDefs.set(localNum, { globalMsgNum, le, fields, totalSize });
    } else {
      const def = localDefs.get(localNum);
      if (!def || off + def.totalSize > dataEnd) break;
      const msgStart = off;

      // Global Message 18 = Session, 20 = Record, 297 = Respiration Rate
      if (def.globalMsgNum === 18 || def.globalMsgNum === 20 || def.globalMsgNum === 297) {
        let curOff = msgStart;
        let recTs = 0;
        let recHr = null;
        let recResp = null;

        for (const f of def.fields) {
          const val = readFitField(view, curOff, f.fSize, f.fType, def.le);
          curOff += f.fSize;
          if (val === null) continue;

          if (def.globalMsgNum === 18) {
            if (f.fNum === 2 && !sessionStartTs) sessionStartTs = val;
            else if (f.fNum === 253 && !sessionStartTs) sessionStartTs = val;
            else if (f.fNum === 7) elapsedSec = Math.round(val / 1000);
            else if (f.fNum === 8 && !elapsedSec) elapsedSec = Math.round(val / 1000);
            else if (f.fNum === 11) calories = val;
            else if (f.fNum === 16) avgHr = val;
            else if (f.fNum === 17) maxHr = val;
            else if (f.fNum === 24) te10 = val; // FIT stores training_effect * 10
            else if (f.fNum === 169) respAvg = Math.round(val / 100); // enhanced_avg_respiration_rate
          } else if (def.globalMsgNum === 20) {
            if (f.fNum === 253) recTs = val;
            else if (f.fNum === 3 && val > 35 && val < 230) recHr = val;
            else if (f.fNum === 108 && val > 400 && val < 6500) recResp = val / 100;
          } else if (def.globalMsgNum === 297) {
            if (f.fNum === 0 && val > 400 && val < 6500) recResp = val / 100;
          }
        }
        if (recHr !== null) hrSeries.push({ ts: recTs || hrSeries.length, hr: recHr });
        if (recResp !== null) respSeries.push(recResp);
      }

      off = msgStart + def.totalSize;
    }
  }

  // Derive HR zones & 1-minute HR Recovery from per-second HR series
  const hrZones = [0, 0, 0, 0, 0];
  let minHr = 0;
  if (hrSeries.length > 0) {
    let sum = 0;
    for (let i = 0; i < hrSeries.length; i++) {
      const hr = hrSeries[i].hr;
      sum += hr;
      if (hr > maxHr) maxHr = hr;
      if (!minHr || hr < minHr) minHr = hr;
      const dt = i > 0 ? Math.min(10, Math.max(1, hrSeries[i].ts - hrSeries[i - 1].ts)) : 1;
      const pct = hr / maxHrEstimate;
      const zi = pct >= 0.9 ? 4 : pct >= 0.8 ? 3 : pct >= 0.7 ? 2 : pct >= 0.6 ? 1 : 0;
      hrZones[zi] += dt;
    }
    if (!avgHr) avgHr = Math.round(sum / hrSeries.length);
    if (!elapsedSec && hrSeries.length > 1) {
      elapsedSec = Math.max(60, hrSeries[hrSeries.length - 1].ts - hrSeries[0].ts);
    }
  }

  // 1-min Heart-Rate Recovery (peak HR in last 3 min minus HR 60s later or final HR)
  let hrr1m = 0;
  if (hrSeries.length >= 60) {
    const endTs = hrSeries[hrSeries.length - 1].ts;
    const endHr = hrSeries[hrSeries.length - 1].hr;
    let peakNearEnd = 0;
    for (const pt of hrSeries) {
      if (endTs - pt.ts <= 180 && endTs - pt.ts >= 45 && pt.hr > peakNearEnd) {
        peakNearEnd = pt.hr;
      }
    }
    if (peakNearEnd > endHr && peakNearEnd - endHr >= 5) {
      hrr1m = peakNearEnd - endHr;
    }
  }

  if (!respAvg && respSeries.length > 0) {
    respAvg = Math.round(respSeries.reduce((a, b) => a + b, 0) / respSeries.length);
  }

  const dateISO = fitTsToDateISO(sessionStartTs);
  const tsUnix = sessionStartTs ? Math.round((FIT_EPOCH_MS + sessionStartTs * 1000) / 1000) : Math.round(Date.now() / 1000);
  const dow = new Date(`${dateISO}T12:00:00`).getDay();
  const dayId = dow === 0 ? 7 : dow;

  return normalizeWatchSession({
    id: `fit-${tsUnix}`,
    source: 'garmin-fit',
    dateISO,
    ts: tsUnix,
    archetypeId: `FB${dayId}`,
    dayId,
    durationMin: Math.max(1, Math.round((elapsedSec || 1800) / 60)),
    elapsedSec: elapsedSec || 1800,
    avgHr,
    maxHr,
    minHr,
    hrr1m,
    hrZones,
    calories,
    te10,
    respAvg,
    backStatus: 'green'
  });
}

/**
 * Normalizes any incoming watch session payload (from BeAthletic Watch Sync or FIT parser).
 */
export function normalizeWatchSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const dateISO = String(raw.dateISO || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const dayId = Number(raw.dayId) || (() => {
    const d = new Date(`${dateISO}T12:00:00`).getDay();
    return d === 0 ? 7 : d;
  })();
  const te = raw.trainingEffect != null
    ? Number(raw.trainingEffect)
    : raw.te10 ? Number(raw.te10) / 10 : 0;

  return {
    id: String(raw.id || `watch-${dateISO}-${raw.elapsedSec || 0}`),
    source: String(raw.source || 'instinct3'),
    dateISO,
    ts: Number(raw.ts) || Math.round(Date.now() / 1000),
    archetypeId: String(raw.archetypeId || `FB${dayId}`),
    dayId,
    phase: Number(raw.phase) || 1,
    durationMin: Number(raw.durationMin) || Math.max(1, Math.round((Number(raw.elapsedSec) || 2700) / 60)),
    elapsedSec: Number(raw.elapsedSec) || (Number(raw.durationMin) || 45) * 60,
    backStatus: ['green', 'yellow', 'red'].includes(raw.backStatus) ? raw.backStatus : 'green',
    avgHr: Number(raw.avgHr) || 0,
    maxHr: Number(raw.maxHr) || 0,
    minHr: Number(raw.minHr) || 0,
    hrr1m: Number(raw.hrr1m) || 0,
    hrZones: Array.isArray(raw.hrZones) && raw.hrZones.length === 5
      ? raw.hrZones.map((n) => Math.max(0, Number(n) || 0))
      : [0, 0, 0, 0, 0],
    calories: Number(raw.calories) || 0,
    trainingEffect: Number.isFinite(te) ? Math.round(te * 10) / 10 : 0,
    vo2Run: Number(raw.vo2Run) || 0,
    vo2Bike: Number(raw.vo2Bike) || 0,
    rhr: Number(raw.rhr) || 0,
    hrMaxRef: Number(raw.hrMaxRef) || 0,
    respAvg: Number(raw.respAvg) || 0,
    respNow: Number(raw.respNow) || 0,
    bodyBattery: Number(raw.bodyBattery) || 0,
    stress: Number(raw.stress) || 0,
    spo2: Number(raw.spo2) || 0,
    recoveryHrs: Number(raw.recoveryHrs) || 0,
    weights: raw.weights && typeof raw.weights === 'object' ? raw.weights : null
  };
}

/**
 * Accepts a JSON string from BeAthletic Watch Sync (single session, { sessions: [...] }, or array)
 * and returns normalized watch sessions.
 */
export function parseWatchJSON(jsonText) {
  const parsed = JSON.parse(jsonText);
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.sessions)
      ? parsed.sessions
      : parsed?.dateISO || parsed?.avgHr
        ? [parsed]
        : [];
  return list.map(normalizeWatchSession).filter(Boolean);
}
