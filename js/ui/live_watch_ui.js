// Live Watch Companion View (60fps interpolated clock + WebSocket real-time biometrics)
// Automatically shows BOTH BeAthletic CrossFit watch workouts (with HD studio animations & 2-way controls)
// AND native Garmin activities (StairMaster, Running, Rowing, Strength via BeAthletic Live Data Field).
import { EXERCISES } from '../data/exercises.js';
import { EXTRA_EXERCISES } from '../data/extra.js';
import { PLAIN_NAMES } from '../data/fullbody.js';
import { renderExerciseAnimation } from './animations.js';
import { SYNC_RELAY_BASE, isValidLinkCode, normalizeLinkCode } from './insights_ui.js';

function exDisplayName(id) {
  if (!id) return '';
  return PLAIN_NAMES[id] || EXERCISES[id]?.name || EXTRA_EXERCISES[id]?.name || id.replaceAll('_', ' ');
}

// Exact 63-exercise index map matching Watch WorkoutData.mc (0 bytes of strings on watch!)
export const WATCH_EX_IDS = [
  'air_bike_intervals', 'air_bike_z2', 'ankle_rock', 'arm_circles', 'back_ext_iso', 'back_ext_reps',
  'banded_pullup', 'battle_ropes', 'bosu_ankle_balance', 'box_jump', 'box_step_up', 'bulgarian_split_squat',
  'burpee_stepback', 'c2_rower_intervals', 'c2_rower_z2', 'cat_cow', 'chest_stretch', 'childs_pose',
  'cossack_squat', 'dead_bug', 'deep_squat_hold', 'double_kb_front_squat', 'double_kb_push_press',
  'down_dog', 'glute_bridge', 'goblet_squat', 'greatest_stretch', 'half_kneeling_kb_press',
  'hanging_knee_raise', 'hip_9090', 'hollow_hold', 'kb_curl', 'kb_floor_press', 'kb_rdl', 'kb_row',
  'kb_swing', 'kb_thruster', 'kb_triceps', 'mcgill_big3', 'mcgill_birddog', 'mcgill_curlup',
  'mcgill_sideplank_left', 'mcgill_sideplank_right', 'neck_circles', 'pallof_press', 'pushup_standard',
  'rig_hang', 'ring_dip', 'ring_pushup', 'ring_row', 'sandbag_carry', 'sandbag_squat', 'scap_pullup',
  'shoulder_band_prep', 'spine_decompression', 'strict_pullup_cluster', 'suitcase_carry', 'toes_to_bar',
  'tspine_rotation', 'wall_ball', 'wall_walk', 'weighted_pullup', 'wrist_rocks'
];

const WATCH_EX_MAP = Object.fromEntries(WATCH_EX_IDS.map((id, i) => [id, i]));
const SLOT_PREFIX_BASE = { w: 0, a: 1, b: 3, p: 5, s: 7, m: 15 };

/**
 * Translates Mobile's Day, Duration, Level, Lower-Back, Swaps (slotKey->exId), Weights, and
 * current segment index into the exact compact integer handoff payload for BeAthletic Watch!
 */
export function buildWatchHandoffPayload({ dayId, durationMin, level, backStatus, segIndex = 0, swaps = {}, weights = {} }) {
  const backMap = { green: 0, yellow: 1, red: 2 };
  const cleanSwaps = {};
  for (const [slotKey, exId] of Object.entries(swaps || {})) {
    const m = /^([wabpsm])(\d+)$/.exec(slotKey);
    if (!m) continue;
    const base = SLOT_PREFIX_BASE[m[1]];
    const exIdx = WATCH_EX_MAP[exId];
    if (base !== undefined && exIdx !== undefined) {
      cleanSwaps[String(base + Number(m[2]))] = exIdx;
    }
  }
  const cleanWts = {};
  for (const [exId, kg] of Object.entries(weights || {})) {
    const exIdx = WATCH_EX_MAP[exId];
    const n = Math.round(Number(kg));
    if (exIdx !== undefined && n >= 2 && n <= 120) {
      cleanWts[String(exIdx)] = n;
    }
  }
  return {
    day: Math.max(1, Math.min(7, Number(dayId) || 1)),
    dur: durationMin <= 30 ? 30 : durationMin >= 60 ? 60 : 45,
    lvl: Math.max(1, Math.min(4, Number(level) || 1)),
    back: backMap[backStatus] ?? 0,
    seg: Math.max(0, Math.round(Number(segIndex) || 0)),
    swaps: cleanSwaps,
    wts: cleanWts
  };
}

/**
 * Sends a configured workout plan (or mid-workout position) from Phone -> Watch via Cloudflare Durable Object.
 * Valid for 30 min; Watch picks it up & auto-launches the instant BeAthletic opens on the wrist!
 */
export async function sendPlanToWatch(state, planParams, fetchImpl = fetch) {
  const code = normalizeLinkCode(state.watchSync?.linkCode || '');
  if (!isValidLinkCode(code)) return { ok: false, error: 'Watch not linked' };
  const payload = buildWatchHandoffPayload({
    ...planParams,
    weights: state.weights || {}
  });
  try {
    const resp = await fetchImpl(`${SYNC_RELAY_BASE}/v1/plan/${code}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    return { ok: true, payload };
  } catch (err) {
    return { ok: false, error: err.message || 'Offline' };
  }
}

const ZONE_META = [
  { name: 'Rest', color: '#94a3b8' },
  { name: 'Z1 Warm', color: '#64748b' },
  { name: 'Z2 Easy', color: '#22d3ee' },
  { name: 'Z3 Aerobic', color: '#34d399' },
  { name: 'Z4 Hard', color: '#fbbf24' },
  { name: 'Z5 Peak', color: '#fb7185' }
];

const KIND_LABELS = ['GET READY', 'WORK', 'REST', 'SWITCH'];

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtClock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function renderLiveHrCurveSVG(hist, color = '#22d3ee') {
  const w = 280;
  const h = 58;
  if (!hist || hist.length < 2) {
    return `<svg viewBox="0 0 ${w} ${h}" class="live-hr-svg"><line x1="6" y1="${h / 2}" x2="${w - 6}" y2="${h / 2}" stroke="rgba(148,163,184,0.22)" stroke-dasharray="4 4" stroke-width="1.5"/></svg>`;
  }
  const mn = Math.max(50, Math.min(...hist) - 6);
  const mx = Math.max(mn + 15, Math.max(...hist) + 4);
  const span = mx - mn;
  const pts = hist.map((v, i) => {
    const x = 6 + (i * (w - 12)) / (hist.length - 1);
    const y = h - 8 - ((v - mn) / span) * (h - 16);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const poly = pts.map(([x, y]) => `${x},${y}`).join(' ');
  const area = `6,${h - 3} ${poly} ${(w - 6).toFixed(1)},${h - 3}`;
  const last = pts[pts.length - 1];
  return `
    <svg viewBox="0 0 ${w} ${h}" class="live-hr-svg" aria-hidden="true">
      <polygon points="${area}" fill="${color}" fill-opacity="0.14" />
      <polyline points="${poly}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
      <circle cx="${last[0]}" cy="${last[1]}" r="4" fill="${color}" />
    </svg>
  `;
}

/**
 * Pure renderer for the compact top banner when a live watch workout is detected.
 */
export function renderLiveWatchBanner(liveState) {
  if (!liveState) return '';
  const z = ZONE_META[liveState.zone || 0] || ZONE_META[0];
  const hrTxt = liveState.hr > 0 ? `${liveState.hr} bpm` : 'Live';
  const modeTxt = liveState.mode === 'garmin' ? liveState.act : `Watch • ${liveState.act}`;
  return `
    <button type="button" id="btn-open-live-watch" class="live-watch-banner">
      <span class="live-pulse-dot" style="background:${z.color}"></span>
      <span class="live-banner-copy">
        <strong>${esc(modeTxt)}</strong>
        <span class="small muted">${esc(hrTxt)}${liveState.zone > 0 ? ` • ${z.name}` : ''}${liveState.resp > 0 ? ` • ${liveState.resp} br/m` : ''}</span>
      </span>
      <span class="live-banner-cta">Live ›</span>
    </button>
  `;
}

/**
 * Pure renderer for the full-screen Live Companion Overlay (both BeAthletic CrossFit & native Garmin).
 */
export function renderLiveWatchOverlayHTML(liveState, hrHist = [], pendingCmd = null) {
  if (!liveState) return '';
  const z = ZONE_META[liveState.zone || 0] || ZONE_META[0];
  const isPaused = liveState.st === 2 || liveState.st === 3;
  const isGarmin = liveState.mode === 'garmin';

  if (isGarmin) {
    // Clean, minimal Garmin Connect+ replacement for StairMaster / Treadmill / Cardio / Strength!
    return `
      <div class="lw-shell">
        <header class="lw-top">
          <button type="button" id="btn-lw-min" class="btn btn-ghost btn-sm">⌄ Minimize</button>
          <div class="lw-title-wrap">
            <strong>${esc(liveState.act || 'Live Activity')}</strong>
            <span class="lw-badge"><i class="live-pulse-dot" style="background:${z.color}"></i> ${isPaused ? 'PAUSED' : 'LIVE'}</span>
          </div>
          <span class="small muted" id="lw-el-clock">${fmtClock(liveState.el)}</span>
        </header>

        <div class="lw-garmin-hero">
          <div class="lw-hr-ring" style="border-color:${z.color}">
            <div class="lw-hr-big" id="lw-hr-val">${liveState.hr || '—'}</div>
            <div class="lw-hr-unit">BPM</div>
            <div class="lw-zone-pill" style="background:${z.color}22; color:${z.color}; border-color:${z.color}55">${esc(z.name)}</div>
          </div>

          <div class="lw-zone-strip" aria-hidden="true">
            ${[1, 2, 3, 4, 5].map((zi) => `<span class="${liveState.zone === zi ? 'on' : ''}" style="background:${ZONE_META[zi].color}"></span>`).join('')}
          </div>
        </div>

        <div class="lw-curve-card">
          <div class="bio-top"><span class="small muted">Live Heart Rate</span><span class="small muted">Avg ${liveState.avgHr || '—'} · Max ${liveState.maxHr || '—'}</span></div>
          ${renderLiveHrCurveSVG(hrHist, z.color)}
        </div>

        <div class="lw-metrics-grid">
          <div class="lw-metric">
            <span class="small muted">Elapsed</span>
            <strong id="lw-el-big">${fmtClock(liveState.el)}</strong>
          </div>
          <div class="lw-metric">
            <span class="small muted">${liveState.resp > 0 ? 'Breathing' : 'Avg / Max HR'}</span>
            <strong>${liveState.resp > 0 ? `${liveState.resp} <small>br/m</small>` : `${liveState.avgHr || '—'} <small>/ ${liveState.maxHr || '—'}</small>`}</strong>
          </div>
          <div class="lw-metric">
            <span class="small muted">Calories</span>
            <strong>${liveState.cal || '—'} <small>kcal</small></strong>
          </div>
          <div class="lw-metric">
            <span class="small muted">${liveState.fl > 0 ? 'Floors' : 'Cadence'}</span>
            <strong>${liveState.fl > 0 ? liveState.fl : (liveState.cad > 0 ? `${liveState.cad} <small>spm</small>` : '—')}</strong>
          </div>
        </div>
      </div>
    `;
  }

  // BeAthletic CrossFit / Functional Live Companion Mode (synced to Watch!)
  const exId = WATCH_EX_IDS[liveState.ex] || '';
  const nexId = WATCH_EX_IDS[liveState.nex] || '';
  const exName = exDisplayName(exId);
  const nexName = exDisplayName(nexId);
  const kindLabel = isPaused ? 'PAUSED' : (KIND_LABELS[liveState.kind] || 'WORK');
  const isRest = liveState.kind === 2;
  const pct = liveState.tot > 0 ? Math.max(0, Math.min(100, ((liveState.tot - liveState.rem) / liveState.tot) * 100)) : 0;

  return `
    <div class="lw-shell">
      <header class="lw-top">
        <button type="button" id="btn-lw-min" class="btn btn-ghost btn-sm">⌄ Minimize</button>
        <div class="lw-title-wrap">
          <strong>${esc(liveState.act || 'BeAthletic')}</strong>
          <span class="small muted">Step ${(liveState.seg || 0) + 1}/${liveState.segN || 1}</span>
        </div>
        <span class="lw-badge"><i class="live-pulse-dot" style="background:${z.color}"></i> LIVE</span>
      </header>

      <div class="lw-phase-row">
        <span class="lw-phase-tag ${isRest ? 'rest' : isPaused ? 'paused' : 'work'}">${esc(kindLabel)}</span>
        <div class="lw-clock" id="lw-rem-clock">${fmtClock(liveState.rem)}</div>
      </div>
      <div class="lw-bar-track"><div class="lw-bar-fill" id="lw-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>

      <div class="lw-stage-card">
        ${exId ? renderExerciseAnimation(exId, false) : ''}
        <div class="lw-ex-name">${esc(exName || (isRest ? 'Recover & Breathe' : 'Active Station'))}</div>
        ${nexName ? `<div class="small muted">Up next: ${esc(nexName)}</div>` : ''}
      </div>

      <!-- Live Biometrics Strip -->
      <div class="lw-bio-row">
        <div class="lw-bio-pill" style="border-color:${z.color}66">
          <span class="small muted">HR</span>
          <strong style="color:${z.color}">${liveState.hr || '—'} <small>${z.name.split(' ')[0]}</small></strong>
        </div>
        <div class="lw-bio-pill">
          <span class="small muted">${liveState.resp > 0 ? 'Breathing' : 'Avg HR'}</span>
          <strong>${liveState.resp > 0 ? `${liveState.resp} <small>br/m</small>` : `${liveState.avgHr || '—'} <small>bpm</small>`}</strong>
        </div>
        <div class="lw-bio-pill">
          <span class="small muted">Calories</span>
          <strong>${liveState.cal || '—'} <small>kcal</small></strong>
        </div>
      </div>

      <div class="lw-curve-card">
        ${renderLiveHrCurveSVG(hrHist, z.color)}
      </div>

      <!-- Smooth 2-Way Watch Controls -->
      ${liveState.kg > 0 ? `
        <div class="kg-row" style="margin:2px 0">
          <button type="button" class="kg-btn" data-lw-cmd="kg_dn">−</button>
          <strong>${liveState.kg} kg</strong>
          <button type="button" class="kg-btn" data-lw-cmd="kg_up">+</button>
        </div>` : ''}

      <div class="lw-controls">
        <button type="button" class="btn btn-secondary" data-lw-cmd="prev">⏮ Prev</button>
        <button type="button" class="btn btn-primary" style="flex:1.4" data-lw-cmd="pause">${isPaused ? '▶ Resume' : '⏸ Pause'}</button>
        <button type="button" class="btn btn-secondary" data-lw-cmd="next">Next ⏭</button>
      </div>
      ${pendingCmd ? `<div class="small muted" style="text-align:center">Sending to watch…</div>` : ''}
    </div>
  `;
}

/**
 * Manages the WebSocket connection to Cloudflare Durable Object LiveRoom,
 * smooth 60fps local clock interpolation, and 2-way remote commands.
 */
export class WatchLiveClient {
  constructor({ getLinkCode, isPhoneWorkoutActive, onStateChange, onWorkoutEnd, onToast }) {
    this.getLinkCode = getLinkCode;
    this.isPhoneWorkoutActive = isPhoneWorkoutActive || (() => false);
    this.onStateChange = onStateChange;
    this.onWorkoutEnd = onWorkoutEnd;
    this.onToast = onToast;

    this.ws = null;
    this.code = '';
    this.liveState = null;
    this.hrHist = [];
    this.receivedAtMs = 0;
    this.overlayOpen = false;
    this._minimizedKey = null;
    this.pendingCmd = null;
    this._reconnectTimer = null;
    this._staleTimer = null;
    this._pingTimer = null;
    this._rafId = null;
    this._retryMs = 1500;
  }

  _sessionKey(st) {
    if (!st) return '';
    return `${st.mode || 'beathletic'}:${st.act || ''}:${st.day || 0}`;
  }

  syncConnection() {
    const code = normalizeLinkCode(this.getLinkCode() || '');
    if (!isValidLinkCode(code) || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
      this.disconnect();
      return;
    }
    if (this.ws && this.code === code && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.disconnect();
    this.code = code;
    const wsUrl = `${SYNC_RELAY_BASE.replace(/^https:/, 'wss:')}/v1/live/${code}`;
    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => {
        this._retryMs = 1500;
        clearInterval(this._pingTimer);
        this._pingTimer = setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            try { this.ws.send('{"type":"ping"}'); } catch {}
          }
        }, 25000);
      });
      ws.addEventListener('message', (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === 'live' && msg.state) {
            const key = this._sessionKey(msg.state);
            const isNewSession = !this.liveState || this._sessionKey(this.liveState) !== key;
            this.liveState = msg.state;
            this.hrHist = Array.isArray(msg.hrHist) ? msg.hrHist : this.hrHist;
            this.receivedAtMs = Date.now();
            this.pendingCmd = null;
            // Auto-open full-screen Live View with ZERO taps on phone unless user minimized this session!
            if (isNewSession && this._minimizedKey !== key && !this.isPhoneWorkoutActive()) {
              this.overlayOpen = true;
            }
            this._armStaleWatchdog();
            this.onStateChange();
            if (this.overlayOpen) this._startClockLoop();
          } else if (msg.type === 'plan_picked_up') {
            if (this.onToast) this.onToast('⌚ Watch started your workout!');
          } else if (msg.type === 'end') {
            const wasActive = !!this.liveState;
            this.liveState = null;
            this.hrHist = [];
            this.overlayOpen = false;
            this._minimizedKey = null;
            this.pendingCmd = null;
            this._stopClockLoop();
            this.onStateChange();
            if (wasActive && this.onWorkoutEnd) this.onWorkoutEnd();
          }
        } catch {}
      });
      ws.addEventListener('close', () => {
        if (this.ws === ws) this.ws = null;
        if (isValidLinkCode(normalizeLinkCode(this.getLinkCode() || '')) && document.visibilityState !== 'hidden') {
          clearTimeout(this._reconnectTimer);
          this._reconnectTimer = setTimeout(() => this.syncConnection(), this._retryMs);
          this._retryMs = Math.min(12000, this._retryMs * 1.5);
        }
      });
      ws.addEventListener('error', () => {
        try { ws.close(); } catch {}
      });
    } catch {}
  }

  disconnect() {
    clearTimeout(this._reconnectTimer);
    clearTimeout(this._staleTimer);
    clearInterval(this._pingTimer);
    this._stopClockLoop();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try { old.close(); } catch {}
    }
  }

  _armStaleWatchdog() {
    clearTimeout(this._staleTimer);
    this._staleTimer = setTimeout(() => {
      if (this.liveState && Date.now() - this.receivedAtMs > 40000) {
        this.liveState = null;
        this.overlayOpen = false;
        this._stopClockLoop();
        this.onStateChange();
      }
    }, 42000);
  }

  openOverlay() {
    if (!this.liveState) return;
    this._minimizedKey = null;
    this.overlayOpen = true;
    this.onStateChange();
    this._startClockLoop();
  }

  closeOverlay() {
    if (this.liveState) this._minimizedKey = this._sessionKey(this.liveState);
    this.overlayOpen = false;
    this._stopClockLoop();
    this.onStateChange();
  }

  sendCmd(cmd) {
    if (!this.code) return;
    this.pendingCmd = cmd;
    this.onStateChange();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'cmd', cmd }));
        return;
      } catch {}
    }
    fetch(`${SYNC_RELAY_BASE}/v1/cmd/${this.code}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd })
    }).catch(() => {});
  }

  _stopClockLoop() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  // Smooth 60fps local clock interpolation between 3s watch packets!
  _startClockLoop() {
    this._stopClockLoop();
    if (typeof requestAnimationFrame === 'undefined') return;
    const step = () => {
      if (!this.overlayOpen || !this.liveState) { this._rafId = null; return; }
      const st = this.liveState;
      const dt = st.st === 1 ? Math.max(0, (Date.now() - this.receivedAtMs) / 1000) : 0;
      const remEl = document.getElementById('lw-rem-clock');
      if (remEl) {
        const rem = Math.max(0, st.rem - dt);
        remEl.textContent = fmtClock(Math.ceil(rem));
        const fill = document.getElementById('lw-bar-fill');
        if (fill && st.tot > 0) {
          const pct = Math.max(0, Math.min(100, ((st.tot - rem) / st.tot) * 100));
          fill.style.width = `${pct.toFixed(1)}%`;
        }
      }
      const elVal = fmtClock(st.el + dt);
      const elTop = document.getElementById('lw-el-clock');
      const elBig = document.getElementById('lw-el-big');
      if (elTop) elTop.textContent = elVal;
      if (elBig) elBig.textContent = elVal;
      this._rafId = requestAnimationFrame(step);
    };
    this._rafId = requestAnimationFrame(step);
  }
}
