// Clean, Zero-Clutter Automatic Garmin Watch Sync & Health Progress Insights for BeAthletic Mobile
import { EXERCISES } from '../data/exercises.js';
import { parseWatchJSON } from '../engine/fit_parser.js';
import {
  computeFitnessTrends,
  computeReadiness,
  mergeWatchSessions
} from '../engine/insights.js';

export const SYNC_RELAY_BASE = 'https://beathletic-sync.omaratif1995.workers.dev';
const CODE_RE = /^[2-9A-HJ-NP-Z]{8}$/;

export function normalizeLinkCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

export function formatLinkCode(raw) {
  const c = normalizeLinkCode(raw);
  return c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

export function isValidLinkCode(raw) {
  return CODE_RE.test(normalizeLinkCode(raw));
}

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderSparklineSVG(series, color, width = 128, height = 38) {
  if (!series || series.length < 2) {
    return `<svg viewBox="0 0 ${width} ${height}" class="spark-svg"><line x1="4" y1="${height / 2}" x2="${width - 4}" y2="${height / 2}" stroke="rgba(148,163,184,0.22)" stroke-dasharray="3 3" stroke-width="1.5"/></svg>`;
  }
  const vals = series.map((p) => p.val);
  const mn = Math.min(...vals);
  const mx = Math.max(...vals);
  const span = Math.max(1, mx - mn);
  const padX = 5;
  const padY = 6;
  const pts = vals.map((v, i) => {
    const x = padX + (i * (width - padX * 2)) / (vals.length - 1);
    const y = height - padY - ((v - mn) / span) * (height - padY * 2);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const poly = pts.map(([x, y]) => `${x},${y}`).join(' ');
  const area = `${padX},${height - 2} ${poly} ${(width - padX).toFixed(1)},${height - 2}`;
  const last = pts[pts.length - 1];
  return `
    <svg viewBox="0 0 ${width} ${height}" class="spark-svg" aria-hidden="true">
      <polygon points="${area}" fill="${color}" fill-opacity="0.12" />
      <polyline points="${poly}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      <circle cx="${last[0]}" cy="${last[1]}" r="3.2" fill="${color}" />
    </svg>
  `;
}

function renderReadinessArcSVG(score, color) {
  const r = 34;
  const circ = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, score || 0));
  const dash = (pct / 100) * circ;
  return `
    <svg viewBox="0 0 84 84" class="readiness-ring" aria-hidden="true">
      <circle cx="42" cy="42" r="${r}" fill="none" stroke="rgba(148,163,184,0.16)" stroke-width="7" />
      <circle cx="42" cy="42" r="${r}" fill="none" stroke="${color}" stroke-width="7"
        stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}"
        transform="rotate(-90 42 42)" />
      <text x="42" y="45" text-anchor="middle" fill="#f8fafc" font-size="20" font-weight="800">${score ?? '—'}</text>
    </svg>
  `;
}

/**
 * Compact 1-line Health Snapshot Strip on Today (shown ONLY once watch sessions exist).
 */
export function renderTodayReadinessStrip(state) {
  const r = computeReadiness(state);
  if (!r.hasData) return '';
  const summaryFactors = r.factors.slice(0, 3).map((f) => `${f.label} ${f.value}`).join(' • ');
  return `
    <button type="button" id="btn-today-readiness" class="readiness-strip">
      <span class="readiness-badge" style="border-color:${r.color}; color:${r.color}">${r.score}</span>
      <span class="readiness-strip-copy">
        <strong>${esc(r.tier)} Health Snapshot</strong>
        <span class="small muted">${esc(summaryFactors || r.headline)}</span>
      </span>
      <span class="small muted" style="flex-shrink:0">Progress ›</span>
    </button>
  `;
}

/**
 * Clean Garmin Watch Auto-Sync & Health Progress Section rendered inside the Me tab.
 * Zero URL fields, zero file-import clutter — works seamlessly via 8-char Link Code.
 */
export function renderWatchInsightsSection(state) {
  const code = normalizeLinkCode(state.watchSync?.linkCode || '');
  const isLinked = isValidLinkCode(code);
  const readiness = computeReadiness(state);
  const trends = computeFitnessTrends(state);

  // State A: Not linked yet -> ultra-clean 1-row card (never clutters non-watch users!)
  if (!isLinked && trends.count === 0) {
    return `
      <section class="card watch-card-compact">
        <div class="plan-day" style="margin:0">
          <div style="min-width:0">
            <div class="plan-day-title">⌚ Garmin Watch</div>
            <div class="plan-day-sub">Auto-sync workout HR, VO2 Max &amp; breathing</div>
          </div>
          <button type="button" id="btn-watch-link" class="btn btn-primary btn-sm watch-action-btn">Link</button>
        </div>
      </section>
    `;
  }

  // State B: Linked, waiting for first saved watch workout
  if (trends.count === 0) {
    return `
      <section class="card watch-card">
        <div class="watch-head">
          <div style="min-width:0">
            <h3 style="font-size:15.5px">⌚ Watch Linked</h3>
            <div class="small muted">Code <strong>${esc(formatLinkCode(code))}</strong> • Syncs automatically after Save</div>
          </div>
          <div class="watch-head-btns">
            <button type="button" id="btn-watch-refresh" class="btn btn-secondary btn-sm watch-action-btn" title="Check now">↻</button>
            <button type="button" id="btn-watch-link" class="btn btn-ghost btn-sm watch-action-btn">Edit</button>
          </div>
        </div>
        <div class="small muted" style="line-height:1.45">
          Finish and tap <strong>Save</strong> on your Instinct 3 after your next workout. Your health snapshot, heart rate zones, VO2 Max, breathing &amp; progress charts will appear here automatically once your watch reconnects to your phone.
        </div>
      </section>
    `;
  }

  // State C: Synced workout biometrics -> Health Snapshot + Workout-over-Workout Progress!
  const zoneColors = ['#64748b', '#22d3ee', '#34d399', '#fbbf24', '#fb7185'];
  const zoneLabels = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5'];
  const recentBios = [...(state.biometrics || [])]
    .sort((a, b) => b.dateISO.localeCompare(a.dateISO) || (b.ts || 0) - (a.ts || 0))
    .slice(0, 5);

  const factorHtml = readiness.factors.length
    ? `<div class="factor-row">${readiness.factors
        .map((f) => `<span class="factor-chip ${f.status}">${esc(f.label)}: <strong>${esc(f.value)}</strong></span>`)
        .join('')}</div>`
    : '';

  const zoneBarHtml = trends.zones.totalSec > 0
    ? `
      <div class="hz-bar" role="img" aria-label="Heart rate zone distribution">
        ${trends.zones.pcts
          .map((p, i) => (p > 0 ? `<span style="width:${p}%; background:${zoneColors[i]}" title="${zoneLabels[i]}: ${p}%"></span>` : ''))
          .join('')}
      </div>
      <div class="hz-legend">
        ${trends.zones.pcts
          .map((p, i) => `<span><i style="background:${zoneColors[i]}"></i>${zoneLabels[i]} ${p}%</span>`)
          .join('')}
      </div>
    `
    : `<div class="small muted">Heart rate zones will populate as workouts are saved.</div>`;

  const hrrSeries = [...(state.biometrics || [])]
    .sort((a, b) => a.dateISO.localeCompare(b.dateISO) || (a.ts || 0) - (b.ts || 0))
    .slice(-14)
    .map((b) => ({ dateISO: b.dateISO, val: b.hrr1m || 0 }))
    .filter((p) => p.val > 0);

  const liftHtml = trends.weightEntries.length
    ? `<div class="factor-row" style="margin-top:8px">${trends.weightEntries
        .map(([id, kg]) => {
          const nm = EXERCISES[id]?.name?.split(' ')[0] || id;
          return `<span class="factor-chip good">${esc(nm)}: <strong>${kg} kg</strong></span>`;
        })
        .join('')}</div>`
    : '';

  const coach = state.coachInsight;
  const coachHtml = coach && Array.isArray(coach.cards) && coach.cards.length
    ? `
      <div class="bio-subcard coach-card">
        <div class="bio-top" style="margin-bottom:6px">
          <strong style="font-size:13px">✨ Biometrics Coach</strong>
          <button type="button" id="btn-coach-refresh" class="link-btn" style="font-size:11.5px">Refresh</button>
        </div>
        <div class="coach-list">
          ${coach.cards.map((c) => `
            <div class="coach-item">
              <div class="coach-item-head">
                <span class="coach-tag">${esc(c.tag)}</span>
                <strong>${esc(c.title)}</strong>
              </div>
              <div class="small muted">${esc(c.body)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `
    : `
      <div class="bio-subcard coach-card" style="display:flex; align-items:center; justify-content:space-between; gap:8px">
        <div class="small muted">✨ Ready to analyze your biometrics across saved workouts.</div>
        <button type="button" id="btn-coach-refresh" class="btn btn-secondary btn-sm watch-action-btn">Analyze</button>
      </div>
    `;

  return `
    <section class="card watch-card">
      <div class="watch-head">
        <div style="min-width:0">
          <h3 style="font-size:15.5px">⌚ Health &amp; Progress</h3>
          <div class="small muted">
            ${trends.count} saved workout${trends.count === 1 ? '' : 's'}${isLinked ? ` • ${esc(formatLinkCode(code))}` : ''}
          </div>
        </div>
        <div class="watch-head-btns">
          ${isLinked ? `<button type="button" id="btn-watch-refresh" class="btn btn-secondary btn-sm watch-action-btn" title="Refresh sync">↻</button>` : ''}
          <button type="button" id="btn-watch-link" class="btn btn-ghost btn-sm watch-action-btn">${isLinked ? 'Watch' : 'Link'}</button>
        </div>
      </div>

      <!-- Health Snapshot Gauge -->
      <div class="readiness-box">
        ${renderReadinessArcSVG(readiness.score, readiness.color)}
        <div style="min-width:0; flex:1">
          <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap">
            <strong style="font-size:15px; color:${readiness.color}">${esc(readiness.tier)}</strong>
            ${readiness.latestDate ? `<span class="small muted">${esc(readiness.latestDate)}</span>` : ''}
          </div>
          <div class="small" style="margin-top:3px; color:var(--text-muted)">${esc(readiness.headline)}</div>
          ${factorHtml}
        </div>
      </div>

      <!-- Workout-over-Workout Biometric Progress Grid -->
      <div class="bio-grid">
        <div class="bio-tile">
          <div class="bio-top">
            <span class="small muted">${trends.vo2.estimated ? 'Est. VO2 Max' : 'VO2 Max'}</span>
            <span class="bio-badge" style="color:var(--accent)">${esc(trends.vo2.tier)}</span>
          </div>
          <div class="bio-num">${trends.vo2.latest || '—'} <span class="small muted">${trends.vo2.delta > 0 ? `+${trends.vo2.delta}` : trends.vo2.delta < 0 ? `${trends.vo2.delta}` : ''}</span></div>
          ${renderSparklineSVG(trends.vo2.series, '#c8ff2e')}
        </div>

        <div class="bio-tile">
          <div class="bio-top">
            <span class="small muted">Resting HR</span>
            <span class="bio-badge" style="color:var(--cyan)">${trends.rhr.delta < 0 ? 'Improving' : 'Trend'}</span>
          </div>
          <div class="bio-num">${trends.rhr.latest ? `${trends.rhr.latest} <small>bpm</small>` : '—'} <span class="small muted">${trends.rhr.delta > 0 ? `+${trends.rhr.delta}` : trends.rhr.delta < 0 ? `${trends.rhr.delta}` : ''}</span></div>
          ${renderSparklineSVG(trends.rhr.series, '#22d3ee')}
        </div>

        <div class="bio-tile">
          <div class="bio-top">
            <span class="small muted">HR Recovery</span>
            <span class="bio-badge" style="color:var(--green)">${esc(trends.hrr.tier)}</span>
          </div>
          <div class="bio-num">${trends.hrr.latest ? `-${trends.hrr.latest} <small>bpm</small>` : '—'}</div>
          ${renderSparklineSVG(hrrSeries, '#34d399')}
        </div>

        <div class="bio-tile">
          <div class="bio-top">
            <span class="small muted">Cardio Eff.</span>
            <span class="bio-badge" style="color:var(--amber)">${trends.efficiency.delta >= 0 ? '↑ Fit' : 'Load'}</span>
          </div>
          <div class="bio-num">${trends.efficiency.latest || '—'} <span class="small muted">${trends.efficiency.delta > 0 ? `+${trends.efficiency.delta}` : trends.efficiency.delta < 0 ? `${trends.efficiency.delta}` : ''}</span></div>
          ${renderSparklineSVG(trends.efficiency.series, '#fbbf24')}
        </div>
      </div>

      <!-- 5-Zone HR Mix -->
      <div class="bio-subcard">
        <div class="bio-top" style="margin-bottom:6px">
          <strong style="font-size:13px">Workout Heart Rate Zones</strong>
          <span class="small muted">${Math.round(trends.zones.totalSec / 60)} min</span>
        </div>
        ${zoneBarHtml}
      </div>

      <!-- Breathing Rate & Oxygen -->
      <div class="bio-subcard">
        <div class="bio-top" style="margin-bottom:4px">
          <strong style="font-size:13px">Breathing &amp; Oxygen</strong>
          <span class="small muted">${trends.breathing.spo2 ? `SpO2 ${trends.breathing.spo2}%` : ''}</span>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px">
          <div>
            <div class="bio-num" style="font-size:18px">${trends.breathing.latest ? `${trends.breathing.latest} <small>br/min</small>` : '—'}</div>
            <div class="small muted">${esc(trends.breathing.note)}</div>
          </div>
          ${renderSparklineSVG(trends.breathing.series, '#34d399', 100, 34)}
        </div>
        ${liftHtml}
      </div>

      <!-- AI / Smart Biometrics Coach Insights -->
      ${coachHtml}

      <!-- Recent Saved Watch Sessions Comparison -->
      <div class="bio-subcard">
        <div class="bio-top" style="margin-bottom:6px">
          <strong style="font-size:13px">Recent Watch Workouts</strong>
          <span class="small muted">Saved sessions</span>
        </div>
        <div class="watch-recent-list">
          ${recentBios
            .map((b) => {
              const dot = b.backStatus === 'green' ? '🟢' : b.backStatus === 'yellow' ? '🟡' : '🔴';
              const parts = [];
              if (b.avgHr) parts.push(`${b.avgHr}/${b.maxHr || b.avgHr} bpm`);
              if (b.respAvg) parts.push(`${b.respAvg} br/m`);
              if (b.calories) parts.push(`${b.calories} kcal`);
              return `
                <div class="watch-recent-row">
                  <span><strong>${esc(b.dateISO)}</strong> • ${b.durationMin}m</span>
                  <span class="small muted">${esc(parts.join(' · ') || 'Saved')} ${dot}</span>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    </section>
  `;
}

/**
 * Pulls pending saved workouts from the ephemeral BeAthletic Cloudflare Worker relay,
 * merges them locally into state, and immediately ACKs so the relay deletes them!
 */
export async function syncFromWatchRelay(state, fetchImpl = fetch) {
  const code = normalizeLinkCode(state.watchSync?.linkCode || '');
  if (!isValidLinkCode(code)) return { ok: false, skipped: true };
  try {
    const resp = await fetchImpl(`${SYNC_RELAY_BASE}/v1/sync/${code}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    const text = await resp.text();
    const sessions = parseWatchJSON(text);
    const merged = mergeWatchSessions(state, sessions);
    state.watchSync.lastSyncAt = new Date().toISOString();

    // Immediately acknowledge synced IDs so Cloudflare deletes them from temporary KV storage!
    if (sessions.length > 0) {
      const ids = sessions.map((s) => s.id).filter(Boolean);
      if (ids.length > 0) {
        fetchImpl(`${SYNC_RELAY_BASE}/v1/ack/${code}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids })
        }).catch(() => {});
      }
    }
    return { ok: true, ...merged };
  } catch (err) {
    return { ok: false, error: err.message || 'Offline' };
  }
}

/**
 * Requests structured Biometrics Coach insights from Cloudflare Worker
 * (uses Gemini 2.5 Flash when GEMINI_API_KEY secret is set, with Smart Coach fallback).
 */
export async function refreshCoachInsights(state, fetchImpl = fetch) {
  const code = normalizeLinkCode(state.watchSync?.linkCode || '');
  const bios = [...(state.biometrics || [])].sort((a, b) => (a.ts || 0) - (b.ts || 0)).slice(-14);
  if (!isValidLinkCode(code) || !bios.length) return { ok: false, skipped: true };
  try {
    const resp = await fetchImpl(`${SYNC_RELAY_BASE}/v1/coach/${code}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessions: bios })
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    const data = await resp.json();
    if (!data?.ok || !Array.isArray(data.cards)) return { ok: false, error: 'Bad response' };
    state.coachInsight = {
      engine: data.engine || 'smart-coach',
      generatedAt: data.generatedAt || new Date().toISOString(),
      headline: data.headline || '',
      cards: data.cards
    };
    return { ok: true, insight: state.coachInsight };
  } catch (err) {
    return { ok: false, error: err.message || 'Offline' };
  }
}

/**
 * Wires the minimal Link Watch modal & refresh action.
 */
export function bindWatchInsightsEvents({ container, state, saveState, showToast, openModal, closeModal, onRefresh }) {
  container.querySelector('#btn-watch-refresh')?.addEventListener('click', async () => {
    const res = await syncFromWatchRelay(state);
    if (res.ok) {
      if (res.added > 0 || !state.coachInsight) {
        await refreshCoachInsights(state);
      }
      saveState(state);
      showToast(res.added > 0 ? `⌚ Synced ${res.added} new workout${res.added === 1 ? '' : 's'}` : 'Up to date');
      onRefresh();
    } else {
      showToast('No internet right now');
    }
  });

  container.querySelector('#btn-coach-refresh')?.addEventListener('click', async () => {
    showToast('Analyzing biometrics…');
    const res = await refreshCoachInsights(state);
    if (res.ok) {
      saveState(state);
      showToast('✨ Biometrics insights updated');
      onRefresh();
    } else {
      showToast('Could not analyze right now');
    }
  });

  container.querySelector('#btn-watch-link')?.addEventListener('click', () => {
    const curCode = normalizeLinkCode(state.watchSync?.linkCode || '');
    openModal(`
      <div class="modal-header">
        <h3>⌚ ${curCode ? 'Garmin Watch Linked' : 'Link Garmin Watch'}</h3>
        <button type="button" class="close-btn" id="m-close">✕</button>
      </div>
      <div class="small muted" style="line-height:1.45">
        On your Garmin watch, open <strong>BeAthletic</strong> → hold <strong>MENU</strong> → <strong>Link Phone</strong>, then enter your 8-character code once. Saved workouts sync automatically whenever your watch connects to your phone.
      </div>
      <div class="field">
        <label for="watch-code-input">Watch Code</label>
        <input id="watch-code-input" class="watch-code-input" type="text" maxlength="9" autocomplete="off" spellcheck="false"
          value="${esc(formatLinkCode(curCode))}" placeholder="XXXX-XXXX" />
      </div>
      <div class="btn-row">
        <button type="button" id="btn-watch-save-code" class="btn btn-primary" style="flex:1">Connect Watch</button>
        ${curCode ? `<button type="button" id="btn-watch-unlink" class="btn btn-ghost">Unlink</button>` : ''}
      </div>
    `);

    const inp = document.getElementById('watch-code-input');
    inp?.addEventListener('input', () => {
      inp.value = formatLinkCode(inp.value);
    });
    document.getElementById('m-close')?.addEventListener('click', closeModal);

    document.getElementById('btn-watch-unlink')?.addEventListener('click', () => {
      state.watchSync = { linkCode: '', lastSyncAt: null };
      saveState(state);
      closeModal();
      showToast('Watch unlinked');
      onRefresh();
    });

    document.getElementById('btn-watch-save-code')?.addEventListener('click', async () => {
      const clean = normalizeLinkCode(inp?.value || '');
      if (!isValidLinkCode(clean)) {
        showToast('Enter the 8-character code from your watch');
        return;
      }
      state.watchSync = { linkCode: clean, lastSyncAt: null };
      saveState(state);
      closeModal();
      showToast('⌚ Watch linked! Checking for workouts…');
      onRefresh();
      const res = await syncFromWatchRelay(state);
      if (res.ok && (res.added > 0 || res.updated > 0)) {
        saveState(state);
        showToast(`⌚ Synced ${res.added} workout${res.added === 1 ? '' : 's'}!`);
        onRefresh();
      }
    });
  });
}
