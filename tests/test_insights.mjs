import assert from 'node:assert/strict';
import { parseGarminFitBuffer, parseWatchJSON } from '../js/engine/fit_parser.js';
import {
  buildDemoInstinctSessions,
  computeFitnessTrends,
  computeReadiness,
  mergeWatchSessions,
  resolveSessionVo2
} from '../js/engine/insights.js';
import { DEFAULT_STATE, exportStateJSON, importStateJSON } from '../js/engine/storage.js';
import {
  SYNC_RELAY_BASE,
  formatLinkCode,
  isValidLinkCode,
  normalizeLinkCode,
  refreshCoachInsights,
  renderTodayReadinessStrip,
  renderWatchInsightsSection,
  syncFromWatchRelay
} from '../js/ui/insights_ui.js';
import {
  WATCH_EX_IDS,
  buildWatchHandoffPayload,
  renderLiveWatchBanner,
  renderLiveWatchOverlayHTML,
  sendPlanToWatch
} from '../js/ui/live_watch_ui.js';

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

// 6. Live Watch Companion rendering (BeAthletic CrossFit + Native Garmin StairMaster) & Coach API
{
  assert.equal(WATCH_EX_IDS.length, 63);
  const crossfitSnap = {
    mode: 'beathletic', act: 'Sandbag & Push-Up', hr: 152, avgHr: 141, maxHr: 168,
    zone: 4, resp: 23, cal: 210, el: 840, rem: 28, tot: 45, st: 1, day: 3, seg: 10, segN: 42,
    ex: 51, nex: 45, kind: 1, kg: 15
  };
  const banner = renderLiveWatchBanner(crossfitSnap);
  assert.ok(banner.includes('152 bpm') && banner.includes('Z4 Hard'));
  const cfHtml = renderLiveWatchOverlayHTML(crossfitSnap, [120, 136, 148, 152]);
  assert.ok(cfHtml.includes('Sandbag Squat') && cfHtml.includes('15 kg') && cfHtml.includes('Pause') && !cfHtml.includes('NaN'));

  const stairSnap = {
    mode: 'garmin', act: 'Stair Stepper', hr: 161, avgHr: 149, maxHr: 165,
    zone: 4, resp: 26, cal: 310, el: 1200, st: 1, fl: 42, cad: 68
  };
  const stHtml = renderLiveWatchOverlayHTML(stairSnap, [132, 145, 158, 161]);
  assert.ok(stHtml.includes('Stair Stepper') && stHtml.includes('161') && stHtml.includes('Floors') && stHtml.includes('42') && !stHtml.includes('NaN'));

  const st = structuredClone(DEFAULT_STATE);
  st.watchSync.linkCode = 'K7M9P4X2';
  mergeWatchSessions(st, buildDemoInstinctSessions());
  const coachRes = await refreshCoachInsights(st, async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      engine: 'smart-coach',
      headline: 'Strong aerobic trend',
      cards: [{ tag: 'Heart Health', title: 'HRR Improving', body: 'Drop improved +11 bpm.' }]
    })
  }));
  assert.equal(coachRes.ok, true);
  assert.equal(st.coachInsight.cards.length, 1);
  assert.ok(renderWatchInsightsSection(st).includes('HRR Improving'));

  // 7. Indoor VO2 Max Estimator (Uth-Sorensen + HRR) when Garmin native VO2 is 0
  const est = resolveSessionVo2({ vo2Run: 0, vo2Bike: 0, rhr: 56, hrMaxRef: 190, maxHr: 178, hrr1m: 30 });
  assert.equal(est.estimated, true);
  assert.ok(est.val >= 48 && est.val <= 56, `Expected realistic indoor VO2 estimate, got ${est.val}`);
  const nat = resolveSessionVo2({ vo2Run: 47, rhr: 56, hrMaxRef: 190 });
  assert.deepEqual(nat, { val: 47, estimated: false });
  // 8. Bidirectional Phone -> Watch Handoff payload & POST /v1/plan
  const plan = buildWatchHandoffPayload({
    dayId: 3, durationMin: 45, level: 2, backStatus: 'yellow', segIndex: 7,
    swaps: { a0: 'ring_row', s1: 'air_bike_intervals' },
    weights: { sandbag_squat: 18 }
  });
  assert.equal(plan.day, 3);
  assert.equal(plan.dur, 45);
  assert.equal(plan.lvl, 2);
  assert.equal(plan.back, 1);
  assert.equal(plan.seg, 7);
  assert.equal(plan.swaps['1'], WATCH_EX_IDS.indexOf('ring_row'));
  assert.equal(plan.swaps['8'], WATCH_EX_IDS.indexOf('air_bike_intervals'));
  assert.equal(plan.wts[String(WATCH_EX_IDS.indexOf('sandbag_squat'))], 18);

  let postedUrl = '';
  const handoffRes = await sendPlanToWatch(st, { dayId: 3, durationMin: 45, level: 2, backStatus: 'green', segIndex: 0 }, async (u) => {
    postedUrl = u;
    return { ok: true, status: 200 };
  });
  assert.equal(handoffRes.ok, true);
  assert.equal(postedUrl, `${SYNC_RELAY_BASE}/v1/plan/K7M9P4X2`);
}

console.log('ALL BEATHLETIC v1.12 BIDIRECTIONAL HANDOFF & VO2 MAX TESTS PASSED!');
