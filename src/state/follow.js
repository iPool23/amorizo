// src/follow.js — Optional continuous cursor-chase movement (theme.followMouse)
// Self-contained: does not touch src/tick.js's adaptive scheduler or src/state.js's
// state machine. Only ever swaps the displayed visual while currentState === "idle",
// the same way tick.js's own idle-look-away animation swaps visuals without a formal
// state transition — so mouseStillSince / the 60s sleep timer stay untouched.

const { screen } = require("electron");
const { computeCrossingCorridor } = require("../window/work-area");
const { snapBoundsToDevicePixels } = require("../window/device-pixel-snap");

module.exports = function initFollow(ctx) {

let cfg = null;
let chasing = false;
let stepTimer = null;
let watchdogTimer = null;
let lastWatchdogCursor = null;
let showingWalkVisual = false;
let awaitingResume = false;

function refreshTheme() {
  cfg = (ctx.theme && ctx.theme.followMouse) || null;
  const active = !!(cfg && cfg.enabled && cfg.file);
  if (!active) {
    stopChase();
    if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = null; }
    return;
  }
  if (!watchdogTimer) scheduleWatchdog();
}

function gateOk() {
  return !!(
    cfg && cfg.enabled && cfg.file
    && ctx.win && !ctx.win.isDestroyed()
    && ctx.currentState === "idle"
    && !ctx.miniMode
    && !ctx.dragLocked
    && !ctx.menuOpen
    && !ctx.doNotDisturb
    && !ctx.lowPowerIdlePaused
    && !ctx.chatOpen // stays put next to the chat bubble while she talks to him
    && !ctx.petResting // dizzy, or asleep on the web
  );
}

function setVisual(walk) {
  if (walk === showingWalkVisual) return;
  showingWalkVisual = walk;
  const idleFile = ctx.theme.states.idle[0];
  const svg = walk ? cfg.file : idleFile;
  ctx.sendToRenderer("state-change", "idle", svg);
  ctx.sendToHitWin("hit-state-sync", { currentSvg: svg });
}

function scheduleWatchdog() {
  if (!cfg) return;
  watchdogTimer = setTimeout(watchdogTick, cfg.watchdogIntervalMs);
}

function watchdogTick() {
  watchdogTimer = null;
  if (!gateOk()) {
    lastWatchdogCursor = null;
    awaitingResume = false;
    scheduleWatchdog();
    return;
  }

  const cursor = screen.getCursorScreenPoint();

  if (awaitingResume) {
    const bounds = ctx.win.getBounds();
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height;
    if (Math.hypot(cursor.x - cx, cursor.y - cy) > cfg.resumeDistance) awaitingResume = false;
  }

  if (!chasing && !awaitingResume && lastWatchdogCursor) {
    const dist = Math.hypot(cursor.x - lastWatchdogCursor.x, cursor.y - lastWatchdogCursor.y);
    if (dist > 2) startChase();
  }
  lastWatchdogCursor = cursor;
  scheduleWatchdog();
}

function startChase() {
  if (chasing || !gateOk()) return;
  chasing = true;
  awaitingResume = false;
  setVisual(true);
  step();
}

function stopChase() {
  chasing = false;
  if (stepTimer) { clearTimeout(stepTimer); stepTimer = null; }
  setVisual(false);
}

function step() {
  stepTimer = null;
  if (!gateOk()) { stopChase(); return; }

  // Position from the window, size from the setting: on Windows at 125 %/150 %
  // getBounds() comes back a pixel bigger now and then, and writing it back
  // every step made him grow while he walked (and each resize blanked the
  // canvas: the flicker). Drag and the clamps do the same.
  const live = ctx.win.getBounds();
  const size = (typeof ctx.getCurrentPixelSize === "function" && ctx.getCurrentPixelSize()) || live;
  const bounds = { x: live.x, y: live.y, width: size.width, height: size.height };
  const cursor = screen.getCursorScreenPoint();
  let targetX = cursor.x - bounds.width / 2 + cfg.anchorOffsetX;
  let targetY = cursor.y - bounds.height + cfg.anchorOffsetY;

  // Cursor on another monitor: first line up inside the strip both screens
  // share, then walk across clamped to that strip; past the border the
  // normal per-display clamp takes over again.
  let clampOptions;
  let liningUp = false;
  const corridor = computeCrossingCorridor(screen.getAllDisplays(), bounds, cursor);
  if (corridor) {
    const lined = ctx.clampToScreenVisual(bounds.x, bounds.y, bounds.width, bounds.height, { workArea: corridor });
    if (lined.x === bounds.x && lined.y === bounds.y) {
      clampOptions = { workArea: corridor };
    } else {
      liningUp = true;
      targetX = lined.x;
      targetY = lined.y;
    }
  }

  const dx = targetX - bounds.x;
  const dy = targetY - bounds.y;
  const dist = Math.hypot(dx, dy);

  if (!liningUp && dist <= cfg.stopDistance) {
    // Arrived — hold position until the cursor wanders far enough away again.
    awaitingResume = true;
    stopChase();
    return;
  }

  const maxStep = cfg.speed * (cfg.stepIntervalMs / 1000);
  const moveBy = Math.min(dist, maxStep);
  const nx = Math.round(bounds.x + (dx / dist) * moveBy);
  const ny = Math.round(bounds.y + (dy / dist) * moveBy);
  const clamped = ctx.clampToScreenVisual(nx, ny, bounds.width, bounds.height, clampOptions);
  // Never teleport: right after crossing a border the new display's clamp can
  // sit a little ahead of him, so he walks into it at his normal speed.
  const jump = Math.hypot(clamped.x - bounds.x, clamped.y - bounds.y);
  if (jump > maxStep + 1) {
    clamped.x = Math.round(bounds.x + ((clamped.x - bounds.x) / jump) * maxStep);
    clamped.y = Math.round(bounds.y + ((clamped.y - bounds.y) / jump) * maxStep);
  }

  // On whole device pixels (src/window/device-pixel-snap.js) so Windows doesn't
  // round the size up. If the snap would land him back where he is, take the
  // exact spot instead: a last small step must not leave him stuck.
  let next = snapBoundsToDevicePixels({ x: clamped.x, y: clamped.y, width: bounds.width, height: bounds.height });
  if (next.x === bounds.x && next.y === bounds.y && (clamped.x !== bounds.x || clamped.y !== bounds.y)) {
    next = { x: clamped.x, y: clamped.y, width: bounds.width, height: bounds.height };
  }
  try {
    ctx.win.setBounds(next);
  } catch {
    stopChase();
    return;
  }
  ctx.syncHitWin();

  stepTimer = setTimeout(step, cfg.stepIntervalMs);
}

function cleanup() {
  if (stepTimer) { clearTimeout(stepTimer); stepTimer = null; }
  if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = null; }
  chasing = false;
  awaitingResume = false;
  lastWatchdogCursor = null;
  showingWalkVisual = false;
}

refreshTheme();
scheduleWatchdog();

return {
  refreshTheme,
  cleanup,
  startChase,
  stopChase,
  isChasing: () => chasing,
};

};
