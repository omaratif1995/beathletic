import assert from 'node:assert/strict';
import { parseGarminFitBuffer, parseWatchJSON } from '../js/engine/fit_parser.js';
import {
  buildDemoInstinctSessions,
  computeFitnessTrends,
  computeReadiness,
  mergeWatchSessions
} from '../js/engine/insights.js';
import { DEFAULT_STATE, exportStateJSON, importStateJSON } from '../js/engine/storage.js';
import {
  SYNC_RELAY_BASE,
  formatLinkCode,
  isValidLinkCode,
  normalizeLinkCode,
  renderTodayReadinessStrip,
  renderWatchInsightsSection,
  syncFromWatchRelay
} from '../js/ui/insights_ui.js';

// 1. Link Code validation & formatting
{
  assert.equal(normalizeLinkCode('k7m9-p4x2'), 'K7M9P4X2');
  assert.equal(formatLinkCode('k7m9p4x2'), 'K7M9-P4X2');
  assert.equal(isValidLinkCode('K7M9-P4X2'), true);
  assert.equal(isValidLinkCode('K7M9-P4X'), false);
  assert.equal(isValidLinkCode('0O1IL234'), false, 'Ambiguous 0/O/1/I/L rejected');
}

// 2. Watch Relay Sync (GET -> merge -> immediate ACK delete!)
{
  const state = structuredClone(DEFAULT_STATE);
  state.watchSync.linkCode = 'K7M9P4X2';
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, method: opts?.method || 'GET', body: opts?.body || null });
    if ((opts?.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          sessions: [{
            id: 'garmin-1798660000',
            source: 'instinct3',
            dateISO: '2026-12-30',
            ts: 1798660000,
            archetypeId: 'FB3',
            dayId: 3,
            phase: 1,
            durationMin: 45,
            elapsedSec: 2700,
            backStatus: 'green',
            avgHr: 145,
            maxHr: 177,
            hrr1m: 31,
            hrZones: [300, 700, 1000, 500, 200],
            calories: 460,
            te10: 35,
            vo2Run: 48,
            rhr: 54,
            respAvg: 21,
            bodyBattery: 82,
            stress: 22,
            spo2: 98,
            recoveryHrs: 16
          }]
        })
      };
    }
    return { ok: true, status: 200, text: async () => '{"ok":true,"remaining":0}' };
  };

  const res = await syncFromWatchRelay(state, mockFetch);
  assert.equal(res.ok, true);
  assert.equal(res.added, 1);
  assert.equal(state.biometrics.length, 1);
  assert.equal(state.history.length, 1);
  assert.equal(calls.length, 2, 'Should GET pending sessions then immediately POST ack');
  assert.equal(calls[0].url, `${SYNC_RELAY_BASE}/v1/sync/K7M9P4X2`);
  assert.equal(calls[1].url, `${SYNC_RELAY_BASE}/v1/ack/K7M9P4X2`);
  assert.deepEqual(JSON.parse(calls[1].body), { ids: ['garmin-1798660000'] });
}

// 3. Clean 3-State UI Render Check (zero clutter, zero undefined/NaN)
{
  // State A: Unlinked -> slim 1-row card, zero Import .FIT / Preview Charts / Sync URL clutter
  const st = structuredClone(DEFAULT_STATE);
  assert.equal(renderTodayReadinessStrip(st), '');
  const htmlA = renderWatchInsightsSection(st);
  assert.ok(htmlA.includes('Garmin Watch') && htmlA.includes('Link'));
  assert.equal(htmlA.includes('Import .FIT'), false);
  assert.equal(htmlA.includes('Preview Charts'), false);

  // State B: Linked, waiting for first saved workout
  st.watchSync.linkCode = 'K7M9P4X2';
  const htmlB = renderWatchInsightsSection(st);
  assert.ok(htmlB.includes('Watch Linked') && htmlB.includes('K7M9-P4X2'));

  // State C: Synced workouts -> Health Snapshot + Progress Charts
  mergeWatchSessions(st, buildDemoInstinctSessions());
  const strip = renderTodayReadinessStrip(st);
  assert.ok(strip.includes('Health Snapshot') && !strip.includes('NaN'));
  const htmlC = renderWatchInsightsSection(st);
  for (const tok of ['Health &amp; Progress', 'VO2 Max', 'Resting HR', 'HR Recovery', 'Cardio Eff.', 'Workout Heart Rate Zones', 'Breathing &amp; Oxygen', 'Recent Watch Workouts', '<svg']) {
    assert.ok(htmlC.includes(tok), `Missing expected UI token: ${tok}`);
  }
  assert.equal(htmlC.includes('undefined'), false);
  assert.equal(htmlC.includes('NaN'), false);

  // Readiness & Red Lower Back override
  const readiness = computeReadiness(st);
  assert.equal(readiness.tier, 'Prime');
  st.settings.backStatus = 'red';
  assert.equal(computeReadiness(st).tier, 'Protect Back');

  const trends = computeFitnessTrends(st);
  assert.equal(trends.vo2.latest, 49);
  assert.equal(trends.rhr.latest, 53);
}

// 4. Backup export/import preserves linkCode cleanly
{
  const st = structuredClone(DEFAULT_STATE);
  st.watchSync.linkCode = 'K7M9P4X2';
  const exported = exportStateJSON(st);
  const restored = importStateJSON(exported);
  assert.equal(restored.watchSync.linkCode, 'K7M9P4X2');
}

// 5. Watch JSON parser & FIT buffer sanity
{
  const parsed = parseWatchJSON(JSON.stringify({ id: 'w-1', dateISO: '2026-12-30', avgHr: 140 }));
  assert.equal(parsed.length, 1);
  assert.throws(() => parseGarminFitBuffer(new ArrayBuffer(8)));
}

console.log('ALL BEATHLETIC v1.8 AUTO-SYNC & INSIGHTS TESTS PASSED!');
