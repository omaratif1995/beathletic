// Dark-mode SVG Charts & Garmin Watch Sync / Biometrics Insights Dashboard for BeAthletic Mobile
import { EXERCISES } from '../data/exercises.js';
import { parseGarminFitBuffer, parseWatchJSON } from '../engine/fit_parser.js';
import {
  buildDemoInstinctSessions,
  computeFitnessTrends,
  computeReadiness,
  mergeWatchSessions
} from '../engine/insights.js';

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
 * Compact 1-line Readiness Banner for the Today screen when Watch biometrics are synced.
 */
export function renderTodayReadinessStrip(state) {
  const r = computeReadiness(state);
  if (!r.hasData) return '';
  const summaryFactors = r.factors.slice(0, 3).map((f) => `${f.label} ${f.value}`).join(' • ');
  return `
    <button type="button" id="btn-today-readiness" class="readiness-strip">
      <span class="readiness-badge" style="border-color:${r.color}; color:${r.color}">${r.score}</span>
      <span class="readiness-strip-copy">
        <strong>${esc(r.tier)} Readiness</strong>
        <span class="small muted">${esc(summaryFactors || r.headline)}</span>
      </span>
      <span class="small muted" style="flex-shrink:0">Insights ›</span>
    </button>
  `;
}

/**
 * Full Garmin Watch Sync & Sports-Science Progress Insights section rendered inside the Me tab.
 */
export function renderWatchInsightsSection(state) {
  const readiness = computeReadiness(state);
  const trends = computeFitnessTrends(state);
  const sync = state.watchSync || {};
  const hasDemo = (state.biometrics || []).some((b) => b.source === 'demo-instinct3');
  const zoneColors = ['#64748b', '#22d3ee', '#34d399', '#fbbf24', '#fb7185'];
  const zoneLabels = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5'];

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
    : `<div class="small muted">Import a Garmin .FIT file or sync your watch to see 5-Zone Heart Rate distribution.</div>`;

  const liftHtml = trends.weightEntries.length
    ? `<div class="factor-row" style="margin-top:8px">${trends.weightEntries
        .map(([id, kg]) => {
          const nm = EXERCISES[id]?.name?.split(' ')[0] || id;
          return `<span class="factor-chip good">${esc(nm)}: <strong>${kg} kg</strong></span>`;
        })
        .join('')}</div>`
    : '';

  return `
    <section class="card watch-card">
      <div class="section-header" style="margin-bottom:8px">
        <div>
          <h3 style="font-size:15.5px">⌚ Garmin Watch &amp; Biometrics</h3>
          <div class="small muted">
            ${trends.count > 0 ? `${trends.count} watch sessions tracked${hasDemo ? ' (Demo Preview)' : ''}` : 'Connect Instinct 3 Solar for HR, VO2 Max &amp; Breathing'}
          </div>
        </div>
        <button type="button" id="btn-watch-config" class="btn btn-secondary btn-sm">⚙ Sync</button>
      </div>

      <!-- Readiness Gauge -->
      <div class="readiness-box">
        ${renderReadinessArcSVG(readiness.score, readiness.color)}
        <div style="min-width:0; flex:1">
          <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap">
            <strong style="font-size:15px; color:${readiness.color}">${esc(readiness.tier)}</strong>
            ${readiness.latestDate ? `<span class="small muted">Updated ${esc(readiness.latestDate)}</span>` : ''}
          </div>
          <div class="small" style="margin-top:3px; color:var(--text-muted)">${esc(readiness.headline)}</div>
          ${factorHtml}
        </div>
      </div>

      ${trends.count > 0 ? `
        <!-- VO2 Max & Resting HR Sparkline Cards -->
        <div class="bio-grid">
          <div class="bio-tile">
            <div class="bio-top">
              <span class="small muted">VO2 Max</span>
              <span class="bio-badge" style="color:var(--accent)">${esc(trends.vo2.tier)}</span>
            </div>
            <div class="bio-num">${trends.vo2.latest || '—'} <span class="small muted">${trends.vo2.delta > 0 ? `+${trends.vo2.delta}` : trends.vo2.delta < 0 ? `${trends.vo2.delta}` : ''}</span></div>
            ${renderSparklineSVG(trends.vo2.series, '#c8ff2e')}
          </div>

          <div class="bio-tile">
            <div class="bio-top">
              <span class="small muted">Resting HR</span>
              <span class="bio-badge" style="color:var(--cyan)">${trends.rhr.delta < 0 ? 'Improving' : 'Baseline'}</span>
            </div>
            <div class="bio-num">${trends.rhr.latest ? `${trends.rhr.latest} <small>bpm</small>` : '—'} <span class="small muted">${trends.rhr.delta > 0 ? `+${trends.rhr.delta}` : trends.rhr.delta < 0 ? `${trends.rhr.delta}` : ''}</span></div>
            ${renderSparklineSVG(trends.rhr.series, '#22d3ee')}
          </div>

          <div class="bio-tile">
            <div class="bio-top">
              <span class="small muted">1-Min HR Recovery</span>
              <span class="bio-badge" style="color:var(--green)">${esc(trends.hrr.tier)}</span>
            </div>
            <div class="bio-num">${trends.hrr.latest ? `-${trends.hrr.latest} <small>bpm</small>` : '—'}</div>
            <div class="small muted">Avg drop: ${trends.hrr.avg ? `-${trends.hrr.avg} bpm` : '—'}</div>
          </div>

          <div class="bio-tile">
            <div class="bio-top">
              <span class="small muted">Cardio Efficiency</span>
              <span class="bio-badge" style="color:var(--amber)">${trends.efficiency.delta >= 0 ? '↑ Work/Beat' : 'Strain'}</span>
            </div>
            <div class="bio-num">${trends.efficiency.latest || '—'} <span class="small muted">${trends.efficiency.delta > 0 ? `+${trends.efficiency.delta}` : trends.efficiency.delta < 0 ? `${trends.efficiency.delta}` : ''}</span></div>
            ${renderSparklineSVG(trends.efficiency.series, '#fbbf24')}
          </div>
        </div>

        <!-- 5-Zone HR Mix -->
        <div class="bio-subcard">
          <div class="bio-top" style="margin-bottom:6px">
            <strong style="font-size:13px">Heart Rate Zones (Recent)</strong>
            <span class="small muted">${Math.round(trends.zones.totalSec / 60)} min tracked</span>
          </div>
          ${zoneBarHtml}
        </div>

        <!-- Breathing Rate & Autonomic Recovery -->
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
      ` : ''}

      <!-- Action Row: Sync Endpoint / Offline .FIT Import / Demo Preview -->
      <div class="btn-row" style="margin-top:10px; flex-wrap:wrap">
        ${sync.endpoint ? `<button type="button" id="btn-watch-pull" class="btn btn-primary btn-sm" style="flex:1">🔄 Sync Now</button>` : ''}
        <label class="btn btn-secondary btn-sm" style="flex:1; cursor:pointer">
          📥 Import .FIT / JSON
          <input id="input-fit-import" type="file" accept=".fit,.FIT,.json,application/json,application/octet-stream" multiple style="display:none" />
        </label>
        <button type="button" id="btn-watch-demo" class="btn btn-ghost btn-sm">
          ${hasDemo ? '🗑 Clear Demo' : '✨ Preview Charts'}
        </button>
      </div>
    </section>
  `;
}

/**
 * Wires all event handlers inside the Watch Sync & Insights panel.
 */
export function bindWatchInsightsEvents({ container, state, saveState, showToast, openModal, closeModal, onRefresh }) {
  // 1. Offline Garmin .FIT or Watch JSON import
  container.querySelector('#input-fit-import')?.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    let totalAdded = 0;
    let totalUpdated = 0;
    try {
      for (const file of files) {
        let sessions = [];
        if (file.name.toLowerCase().endsWith('.fit')) {
          const buf = await file.arrayBuffer();
          sessions = [parseGarminFitBuffer(buf)];
        } else {
          sessions = parseWatchJSON(await file.text());
        }
        const res = mergeWatchSessions(state, sessions);
        totalAdded += res.added;
        totalUpdated += res.updated;
      }
      state.watchSync.lastSyncAt = new Date().toISOString();
      saveState(state);
      showToast(`⌚ Imported ${totalAdded} new${totalUpdated ? `, ${totalUpdated} updated` : ''} session(s)`);
      onRefresh();
    } catch (err) {
      showToast(`Import failed: ${err.message || 'invalid file'}`);
    }
  });

  // 2. Toggle 10-day Demo Instinct 3 Preview
  container.querySelector('#btn-watch-demo')?.addEventListener('click', () => {
    const hasDemo = (state.biometrics || []).some((b) => b.source === 'demo-instinct3');
    if (hasDemo) {
      state.biometrics = state.biometrics.filter((b) => b.source !== 'demo-instinct3');
      state.history = state.history.filter((h) => h.source !== 'demo-instinct3');
      state.watchSync.demoLoaded = false;
      saveState(state);
      showToast('Demo data cleared');
    } else {
      mergeWatchSessions(state, buildDemoInstinctSessions());
      state.watchSync.demoLoaded = true;
      saveState(state);
      showToast('✨ Showing 10-day Instinct 3 demo insights');
    }
    onRefresh();
  });

  // 3. Pull from configured HTTPS Sync Endpoint
  container.querySelector('#btn-watch-pull')?.addEventListener('click', async () => {
    const res = await pullFromSyncEndpoint(state);
    if (res.ok) {
      saveState(state);
      showToast(`⌚ Synced: ${res.added} new, ${res.updated} updated`);
      onRefresh();
    } else {
      showToast(res.error || 'Sync failed');
    }
  });

  // 4. Configure Auto-Sync Endpoint Modal
  container.querySelector('#btn-watch-config')?.addEventListener('click', () => {
    const sync = state.watchSync || {};
    openModal(`
      <div class="modal-header">
        <h3>⌚ Garmin Watch Sync</h3>
        <button type="button" class="close-btn" id="m-close">✕</button>
      </div>
      <div class="small muted" style="margin-bottom:10px">
        Paste the same personal Sync URL (e.g. Cloudflare Worker or Private GitHub Gist API URL) you put in your Garmin Connect IQ app settings for automatic post-workout sync — or use <strong>Import .FIT / JSON</strong> offline anytime.
      </div>
      <div class="field" style="margin-bottom:8px">
        <label for="ws-url">Sync Endpoint URL</label>
        <input id="ws-url" type="url" value="${esc(sync.endpoint || '')}" placeholder="https://your-sync-worker.workers.dev/sessions" />
      </div>
      <div class="field" style="margin-bottom:12px">
        <label for="ws-token">Bearer Token (optional, kept local on phone)</label>
        <input id="ws-token" type="password" value="${esc(sync.token || '')}" placeholder="Optional auth token" />
      </div>
      <div class="btn-row">
        <button type="button" id="ws-save" class="btn btn-primary btn-sm" style="flex:1">💾 Save &amp; Sync</button>
        <button type="button" id="ws-clear" class="btn btn-ghost btn-sm">Clear</button>
      </div>
    `);
    document.getElementById('m-close')?.addEventListener('click', closeModal);
    document.getElementById('ws-clear')?.addEventListener('click', () => {
      state.watchSync = { ...state.watchSync, endpoint: '', token: '' };
      saveState(state);
      closeModal();
      showToast('Sync URL cleared');
      onRefresh();
    });
    document.getElementById('ws-save')?.addEventListener('click', async () => {
      state.watchSync = {
        ...state.watchSync,
        endpoint: document.getElementById('ws-url').value.trim(),
        token: document.getElementById('ws-token').value.trim()
      };
      saveState(state);
      closeModal();
      if (state.watchSync.endpoint) {
        const res = await pullFromSyncEndpoint(state);
        if (res.ok) {
          saveState(state);
          showToast(`⌚ Synced: ${res.added} new sessions`);
        } else {
          showToast(`Saved URL (${res.error})`);
        }
      } else {
        showToast('Sync settings saved');
      }
      onRefresh();
    });
  });
}

export async function pullFromSyncEndpoint(state) {
  const url = state.watchSync?.endpoint;
  if (!url) return { ok: false, error: 'No sync URL set' };
  try {
    const headers = { Accept: 'application/json' };
    if (state.watchSync.token) headers.Authorization = `Bearer ${state.watchSync.token}`;
    const resp = await fetch(url, { headers, cache: 'no-store' });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    const text = await resp.text();
    let sessions = [];
    // Support both raw BeAthletic Watch JSON and GitHub Gist API response!
    const parsed = JSON.parse(text);
    if (parsed?.files && typeof parsed.files === 'object') {
      const firstFile = Object.values(parsed.files)[0];
      if (firstFile?.content) sessions = parseWatchJSON(firstFile.content);
    } else {
      sessions = parseWatchJSON(text);
    }
    const merged = mergeWatchSessions(state, sessions);
    state.watchSync.lastSyncAt = new Date().toISOString();
    return { ok: true, ...merged };
  } catch (err) {
    return { ok: false, error: err.message || 'Network error' };
  }
}
