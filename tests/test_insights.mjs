import assert from 'node:assert/strict';
import { parseGarminFitBuffer, parseWatchJSON } from '../js/engine/fit_parser.js';
import {
  buildDemoInstinctSessions,
  computeFitnessTrends,
  computeReadiness,
  mergeWatchSessions
} from '../js/engine/insights.js';
import { DEFAULT_STATE, exportStateJSON, importStateJSON } from '../js/engine/storage.js';

/**
 * Builds a minimal valid Garmin .FIT binary buffer containing:
 * - Global msg 18 (Session): start_time, total_elapsed_time, calories, avg_hr, max_hr, training_effect, enhanced_avg_respiration_rate
 * - Global msg 20 (Record): 120 per-second HR samples ramping up then dropping 28 bpm in the final minute (HRR-1m!)
 */
function buildSyntheticFitBuffer() {
  const bytes = [];
  const pushU8 = (v) => bytes.push(v & 0xff);
  const pushU16LE = (v) => { bytes.push(v & 0xff, (v >> 8) & 0xff); };
  const pushU32LE = (v) => {
    bytes.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  };

  // Data payload built first so we know exact dataSize
  const data = [];
  const dU8 = (v) => data.push(v & 0xff);
  const dU16LE = (v) => { data.push(v & 0xff, (v >> 8) & 0xff); };
  const dU32LE = (v) => {
    data.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  };

  // Definition for Local 0 -> Global 18 (Session), 7 fields:
  // (2: u32 start_time), (7: u32 elapsed_ms), (11: u16 cal), (16: u8 avg_hr), (17: u8 max_hr), (24: u8 te10), (169: u16 resp*100)
  dU8(0x40); dU8(0); dU8(0); dU16LE(18); dU8(7);
  dU8(2); dU8(4); dU8(0x86);   // uint32
  dU8(7); dU8(4); dU8(0x86);   // uint32
  dU8(11); dU8(2); dU8(0x84);  // uint16
  dU8(16); dU8(1); dU8(0x02);  // uint8
  dU8(17); dU8(1); dU8(0x02);  // uint8
  dU8(24); dU8(1); dU8(0x02);  // uint8
  dU8(169); dU8(2); dU8(0x84); // uint16

  // Session Data (Local 0)
  const startFitTs = 1167523200; // ~2026-12-30 in FIT epoch seconds
  dU8(0x00);
  dU32LE(startFitTs);
  dU32LE(2700 * 1000); // 45 min
  dU16LE(465);         // 465 kcal
  dU8(146);            // avg HR 146
  dU8(178);            // max HR 178
  dU8(34);             // TE 3.4
  dU16LE(2300);        // 23.0 br/min

  // Definition for Local 1 -> Global 20 (Record), 3 fields:
  // (253: u32 ts), (3: u8 hr), (108: u16 resp*100)
  dU8(0x41); dU8(0); dU8(0); dU16LE(20); dU8(3);
  dU8(253); dU8(4); dU8(0x86);
  dU8(3); dU8(1); dU8(0x02);
  dU8(108); dU8(2); dU8(0x84);

  // 150 seconds of HR data: Z2 -> Z4 peak 176 at t=80 -> cools down to 148 at t=149 (HRR-1m = 28!)
  for (let t = 0; t < 150; t++) {
    let hr = 125;
    if (t < 40) hr = 125;          // Z2
    else if (t < 75) hr = 148;     // Z3
    else if (t < 90) hr = 176;     // Z5 peak (within 45..180s before end!)
    else hr = Math.round(176 - ((t - 89) / 60) * 28);
    dU8(0x01);
    dU32LE(startFitTs + t);
    dU8(hr);
    dU16LE(2200);
  }

  // 14-byte FIT header
  pushU8(14);          // headerSize
  pushU8(0x20);        // protocolVersion
  pushU16LE(2132);     // profileVersion
  pushU32LE(data.length);
  pushU8(0x2e); pushU8(0x46); pushU8(0x49); pushU8(0x54); // ".FIT"
  pushU16LE(0);        // header CRC (ignored)

  const full = new Uint8Array(bytes.length + data.length + 2);
  full.set(bytes, 0);
  full.set(data, bytes.length);
  return full.buffer;
}

// 1. Binary Garmin .FIT parsing test
{
  const buf = buildSyntheticFitBuffer();
  const s = parseGarminFitBuffer(buf);
  assert.equal(s.source, 'garmin-fit');
  assert.equal(s.durationMin, 45);
  assert.equal(s.avgHr, 146);
  assert.equal(s.maxHr, 178);
  assert.equal(s.calories, 465);
  assert.equal(s.trainingEffect, 3.4);
  assert.equal(s.respAvg, 23);
  assert.equal(s.hrr1m, 28, 'Should calculate 28 bpm 1-minute HR recovery drop');
  assert.equal(s.hrZones.length, 5);
  assert.ok(s.hrZones.reduce((a, b) => a + b, 0) >= 145, 'HR zones should accumulate record seconds');
  assert.ok(s.hrZones[4] > 0, 'Peak 176 bpm should register in Zone 5');
}

// 2. Watch JSON parsing + idempotent merge + weight sync
{
  const state = structuredClone(DEFAULT_STATE);
  const payload = JSON.stringify({
    sessions: [
      {
        id: 'w-instinct-1',
        source: 'instinct3',
        dateISO: '2026-12-30',
        dayId: 3,
        durationMin: 45,
        elapsedSec: 2700,
        backStatus: 'green',
        avgHr: 141,
        maxHr: 174,
        hrr1m: 31,
        hrZones: [300, 700, 1000, 500, 200],
        calories: 440,
        te10: 35,
        vo2Run: 48,
        rhr: 54,
        respAvg: 21,
        bodyBattery: 82,
        stress: 22,
        spo2: 98,
        recoveryHrs: 16,
        weights: { goblet_squat: 20, kb_swing: 24 }
      }
    ]
  });

  const parsed = parseWatchJSON(payload);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].trainingEffect, 3.5);

  const r1 = mergeWatchSessions(state, parsed);
  assert.deepEqual(r1, { added: 1, updated: 0 });
  assert.equal(state.biometrics.length, 1);
  assert.equal(state.history.length, 1);
  assert.equal(state.weights.goblet_squat, 20);
  assert.equal(state.weights.kb_swing, 24);

  // Re-merging identical session should update, never duplicate!
  const r2 = mergeWatchSessions(state, parsed);
  assert.deepEqual(r2, { added: 0, updated: 1 });
  assert.equal(state.biometrics.length, 1);
  assert.equal(state.history.length, 1);
}

// 3. Readiness & Trends across Prime, Demo 10-day progression, and Red Lower Back override
{
  const state = structuredClone(DEFAULT_STATE);
  assert.equal(computeReadiness(state).hasData, false);

  const demo = buildDemoInstinctSessions();
  assert.equal(demo.length, 10);
  mergeWatchSessions(state, demo);

  const readiness = computeReadiness(state);
  assert.equal(readiness.hasData, true);
  assert.ok(readiness.score >= 82, `Expected Prime readiness >= 82, got ${readiness.score}`);
  assert.equal(readiness.tier, 'Prime');

  const trends = computeFitnessTrends(state);
  assert.equal(trends.count, 10);
  assert.equal(trends.vo2.latest, 49);
  assert.equal(trends.vo2.delta, 4);
  assert.equal(trends.rhr.latest, 53);
  assert.equal(trends.rhr.delta, -5);
  assert.equal(trends.hrr.latest, 33);
  assert.equal(trends.hrr.tier, 'Elite');
  assert.equal(trends.breathing.latest, 20);
  assert.equal(trends.breathing.spo2, 99);
  assert.ok(trends.efficiency.latest > 0);
  assert.equal(trends.zones.pcts.reduce((a, b) => a + b, 0) >= 98, true);

  // Lower-back HURTS must cap readiness regardless of high Body Battery
  state.settings.backStatus = 'red';
  const backCap = computeReadiness(state);
  assert.equal(backCap.tier, 'Protect Back');
  assert.ok(backCap.score <= 42);
}

// 4. Backup export strips watchSync bearer token safely
{
  const state = structuredClone(DEFAULT_STATE);
  state.watchSync.endpoint = 'https://sync.example.com/sessions';
  state.watchSync.token = 'super-secret-token-123';
  const exported = exportStateJSON(state);
  assert.equal(exported.includes('super-secret-token-123'), false, 'Token must never leak in backups');
  const restored = importStateJSON(exported);
  assert.equal(restored.watchSync.endpoint, 'https://sync.example.com/sessions');
  assert.equal(restored.watchSync.token, '');
}

console.log('ALL BEATHLETIC WATCH SYNC & INSIGHTS TESTS PASSED!');
