const { app, BrowserWindow, screen, ipcMain, globalShortcut, safeStorage, shell, Notification, powerMonitor } = require("electron");
// ── Linux/Wayland: relaunch under XWayland so the pet is draggable (issue #441) ──
// Native Wayland ignores client-side window positioning and blocks global cursor
// queries, so the pet spawns centered, can't be dragged, and has no tracking;
// --ozone-platform=x11 (XWayland) restores positioning + drag.
//
// This canNOT be done with app.commandLine.appendSwitch from here: Electron
// selects AND instantiates the Ozone backend in C++ PreEarlyInitialization
// (ui::SetOzonePlatformForLinuxIfNeeded + ui::OzonePlatform::PreEarlyInitialization),
// which runs BEFORE this main script (PostEarlyInitialization → JoinAppCode) —
// so any in-process switch change lands after the backend is already chosen.
// SetOzonePlatformForLinuxIfNeeded DOES honor a --ozone-platform already on argv,
// so the fix is to relaunch ourselves with that flag: this first process selects
// Wayland but exits before creating any window; the second boots into XWayland.
const { planXWaylandRelaunch } = require("./platform/linux-ozone");
const _xwaylandRelaunch = planXWaylandRelaunch({
  platform: process.platform,
  env: process.env,
  argv: process.argv,
});
if (_xwaylandRelaunch) {
  console.log(
    "Clawd: Linux — relaunching under XWayland (--ozone-platform=x11) " +
    "(issue #441; override with CLAWD_OZONE_PLATFORM=wayland|x11|auto)"
  );
  process.env.CLAWD_OZONE_RELAUNCHED = "1";
  // Spawn the replacement ourselves instead of app.relaunch(). Electron's
  // relauncher helper is a process run from the binary INSIDE the AppImage's
  // FUSE mount, and it deliberately waits for this process to die before it
  // execs the replacement — but our exit also kills the AppImage runtime,
  // which IS the FUSE daemon, so the mount vanishes and the helper loses its
  // own code pages and dies without ever launching anything (reproduced on a
  // real Wayland compositor in CI: the helper outlives us by <1s, no child).
  // spawn() avoids both traps: the exec happens NOW, while this process and
  // its mount are still alive, and the exec target is the on-disk .AppImage
  // (process.env.APPIMAGE) or real binary — never the doomed mount path.
  // detached gives the child its own process group so it survives us;
  // stdio "inherit" keeps its logs on the user's terminal (the relauncher
  // piped them to /dev/null, which made field reports needlessly blind).
  let _xwaylandChild = null;
  try {
    _xwaylandChild = require("child_process").spawn(
      process.env.APPIMAGE || process.execPath,
      _xwaylandRelaunch.args,
      { detached: true, stdio: "inherit" },
    );
  } catch {
    _xwaylandChild = null;
  }
  if (_xwaylandChild && typeof _xwaylandChild.on === "function") {
    _xwaylandChild.on("error", (err) => {
      console.error("Clawd: XWayland relaunch spawn error:", err && err.message ? err.message : err);
    });
  }
  if (_xwaylandChild && typeof _xwaylandChild.pid === "number") {
    _xwaylandChild.unref();
    app.exit(0);
    return; // throwaway first process — stop before loading the rest of main.js
  }
  // No pid ⇒ the spawn failed before creating a child. Do NOT exit into
  // nothing — clear the sentinel and fall through to a normal (native Wayland)
  // startup so the app still runs, just without drag (issue #441). The error
  // listener above also prevents async exec failures (ENOENT/EACCES) from
  // crashing this fallback path.
  delete process.env.CLAWD_OZONE_RELAUNCHED;
  console.error("Clawd: XWayland relaunch failed; continuing under native Wayland (issue #441).");
}

const path = require("path");
const fs = require("fs");
const { registerPetInteractionIpc } = require("./window/pet-interaction-ipc");
const createShortcutRuntime = require("./shortcut-runtime");
const {
  findNearestWorkArea,
  buildDisplaySnapshot,
  SYNTHETIC_WORK_AREA,
} = require("./window/work-area");
const {
  getLaunchPixelSize,
  getLaunchSizingWorkArea,
  getProportionalPixelSize,
} = require("./window/size-utils");
const { keepOutOfTaskbar } = require("./platform/taskbar");
const createTopmostRuntime = require("./window/topmost-runtime");
const { WIN_TOPMOST_LEVEL } = createTopmostRuntime;
const createThemeRuntime = require("./theme/theme-runtime");
const createPetWindowRuntime = require("./window/pet-window-runtime");
const createMacHideController = require("./platform/mac-hide");
const { createChatStore, readEnvValue, seedPrivateFiles } = require("./chat/chat-store");
const { createUpdater } = require("./updater");
const { createWebWindow } = require("./web-window");
const { createPartnerLink } = require("./chat/partner-link");
const { PARTNER_ROLE } = require("./chat/roles");
const { updateNeeds, needsNotice } = require("./chat/pet-needs");
const { createDizzy } = require("./state/dizzy");
const { createClaudeService } = require("./chat/claude-service");
const { createChatWindow } = require("./chat/chat-window");
const { loadProfile } = require("./chat/persona");

// ── Autoplay policy: allow sound playback without user gesture ──
// MUST be set before any BrowserWindow is created (before app.whenReady)
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

const isMac = process.platform === "darwin";
const isLinux = process.platform === "linux";
const isWin = process.platform === "win32";
const LINUX_WINDOW_TYPE = "toolbar";

const WINDOWS_APP_USER_MODEL_ID = "com.erizo.on-desk";
// The Microsoft Store package (process.windowsStore) already has its own
// AppUserModelID from the package identity: a different one would leave its
// notifications without an app to open.
function applyWindowsAppUserModelId(electronApp, platform = process.platform) {
  if (platform !== "win32" || process.windowsStore) return;
  if (!electronApp || typeof electronApp.setAppUserModelId !== "function") return;
  electronApp.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
}
applyWindowsAppUserModelId(app, process.platform);

// ── Windows: switch the dev console to UTF-8 ──
//
// `npm start` attaches Clawd to a parent PowerShell/cmd console. That
// console defaults to the system codepage (CP936 on zh-CN), so any
// Chinese string we console.log lands as mojibake — the strings are
// already UTF-8 in memory (after the GBK stderr decode fix), but the
// console interprets the bytes as GBK on the way out.
//
// SetConsoleOutputCP(65001) tells the attached console to interpret
// stdout/stderr as UTF-8 while Clawd is running. Packaged builds run under
// the Windows GUI subsystem with no console attached, so this call is a
// no-op there.
let _restoreConsoleOutputCP = null;
if (isWin) {
  try {
    const koffi = require("koffi");
    const kernel32 = koffi.load("kernel32.dll");
    const getConsoleOutputCP = kernel32.func("uint __stdcall GetConsoleOutputCP()");
    const setConsoleOutputCP = kernel32.func("bool __stdcall SetConsoleOutputCP(uint wCodePageID)");
    const previousOutputCP = getConsoleOutputCP();
    if (setConsoleOutputCP(65001) && previousOutputCP && previousOutputCP !== 65001) {
      let restored = false;
      _restoreConsoleOutputCP = () => {
        if (restored) return;
        restored = true;
        try { setConsoleOutputCP(previousOutputCP); } catch {}
      };
      app.once("will-quit", _restoreConsoleOutputCP);
      process.once("exit", _restoreConsoleOutputCP);
    }
  } catch (err) {
    // Best-effort — mojibake in dev console is annoying but not fatal.
    console.warn("Clawd: SetConsoleOutputCP(65001) failed:", err && err.message);
  }
}

// ── Window size presets ──
const SIZES = {
  S: { width: 200, height: 200 },
  M: { width: 280, height: 280 },
  L: { width: 360, height: 360 },
};

// ── Settings (prefs.js + settings-controller.js) ──
const prefsModule = require("./settings/prefs");
const { createSettingsController } = require("./settings/settings-controller");
const PREFS_PATH = path.join(app.getPath("userData"), "clawd-prefs.json");
const _initialPrefsLoad = prefsModule.load(PREFS_PATH);

let shortcutRuntime = null;
const shortcutHandlers = {
  togglePet: () => togglePetVisibility(),
};
const _settingsController = createSettingsController({
  prefsPath: PREFS_PATH,
  loadResult: _initialPrefsLoad,
});

// Capture window state into the controller and write to disk.
function flushRuntimeStateToPrefs() {
  if (!win || win.isDestroyed()) return;
  const bounds = getPetWindowBounds();
  const theme = getActiveTheme();
  _settingsController.applyBulk({
    x: bounds.x,
    y: bounds.y,
    positionSaved: true,
    positionThemeId: theme ? theme._id : "",
    positionVariantId: theme ? theme._variantId : "",
    positionDisplay: captureCurrentDisplaySnapshot(bounds),
    savedPixelWidth: bounds.width,
    savedPixelHeight: bounds.height,
    size: currentSize,
  });
}

// Snapshot the display the pet is currently on so the next launch can tell
// whether the same physical monitor is still attached. Returns null if
// screen.* is unavailable — any truthy snapshot here unlocks the "trust saved
// position" path, so we fail closed.
function captureCurrentDisplaySnapshot(bounds) {
  try {
    const display = screen.getDisplayNearestPoint({
      x: Math.round(bounds.x + bounds.width / 2),
      y: Math.round(bounds.y + bounds.height / 2),
    });
    return buildDisplaySnapshot(display);
  } catch {
    return null;
  }
}

function safeConsoleError(...args) {
  try {
    console.error(...args);
  } catch (err) {
    try {
      const line = `${new Date().toISOString()} ${args.map((x) => String(x)).join(" ")}\n`;
      fs.appendFileSync(path.join(app.getPath("userData"), "clawd-main.log"), line);
    } catch {}
  }
}

// ── Theme loader — single theme, loaded once at startup ──
const themeLoader = require("./theme/theme-loader");
themeLoader.init(__dirname, app.getPath("userData"));
const themeRuntime = createThemeRuntime({ themeLoader });
themeLoader.bindActiveThemeRuntime(themeRuntime);

function getActiveTheme() {
  return themeRuntime.getActiveTheme();
}

themeRuntime.loadInitialTheme("ericito", { strict: true });

// ── Pet window geometry / bounds runtime ──
const petWindowRuntime = createPetWindowRuntime({
  screen,
  isWin,
  isMac,
  isLinux,
  linuxWindowType: LINUX_WINDOW_TYPE,
  topmostLevel: WIN_TOPMOST_LEVEL,
  getRenderWindow: () => win,
  getHitWindow: () => hitWin,
  getActiveTheme: () => getActiveTheme(),
  getCurrentState: () => _state.getCurrentState(),
  getCurrentSvg: () => _state.getCurrentSvg(),
  getCurrentHitBox: () => _state.getCurrentHitBox(),
  getCurrentPixelSize: () => getCurrentPixelSize(),
  getEffectiveCurrentPixelSize: (workArea) => getCurrentPixelSize(workArea),
  isProportionalMode: () => isProportionalMode(),
  getPrimaryWorkAreaSafe: () => getPrimaryWorkAreaSafe(),
  getNearestWorkArea,
  sendToRenderer,
  keepOutOfTaskbar,
  buildTrayMenu: () => buildTrayMenu(),
  buildContextMenu: () => buildContextMenu(),
  reapplyMacVisibility: () => reapplyMacVisibility(),
  reassertWinTopmost: () => reassertWinTopmost(),
  scheduleHwndRecovery: () => scheduleHwndRecovery(),
  isNearWorkAreaEdge: (bounds) => isNearWorkAreaEdge(bounds),
  flushRuntimeStateToPrefs: () => flushRuntimeStateToPrefs(),
});

function getObjRect(bounds) {
  return petWindowRuntime.getObjRect(bounds);
}

function getAssetPointerPayload(bounds, point) {
  return petWindowRuntime.getAssetPointerPayload(bounds, point);
}

let win;
let hitWin; // input window — small opaque rect over hitbox, receives all pointer events
let tray = null;
let contextMenuOwner = null;
let currentSize = _settingsController.get("size");

// ── Proportional size mode ──
// currentSize = "P:<ratio>" means the pet occupies <ratio>% of the display long edge,
// so rotating the same monitor to portrait does not suddenly shrink the pet.
function isProportionalMode(size) {
  return typeof (size || currentSize) === "string" && (size || currentSize).startsWith("P:");
}

function getProportionalRatio(size) {
  return parseFloat((size || currentSize).slice(2)) || 10;
}

function getPixelSizeFor(sizeKey, overrideWa) {
  if (!isProportionalMode(sizeKey)) return SIZES[sizeKey] || SIZES.S;
  const ratio = getProportionalRatio(sizeKey);
  let wa = overrideWa;
  if (!wa && win && !win.isDestroyed()) {
    const { x, y, width, height } = getPetWindowBounds();
    wa = getNearestWorkArea(x + width / 2, y + height / 2);
  }
  if (!wa) wa = getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA;
  return getProportionalPixelSize(ratio, wa);
}

function getCurrentPixelSize(overrideWa) {
  if (!isProportionalMode()) return SIZES[currentSize] || SIZES.S;
  return getPixelSizeFor(currentSize, overrideWa);
}

let doNotDisturb = false;
let isQuitting = false;
// Mirror caches: kept in sync with the settings store via settings-effect-router
// further down. Read freely; never assign directly (writes go through ctx
// setters → controller.applyUpdate).
let showTray = _settingsController.get("showTray");
let showDock = _settingsController.get("showDock");
let soundMuted = _settingsController.get("soundMuted");
let soundVolume = _settingsController.get("soundVolume");
let lowPowerIdleMode = _settingsController.get("lowPowerIdleMode");
let openAtLogin = _settingsController.get("openAtLogin");

// Start-at-login only makes sense for an installed build: in dev the
// executable is electron.exe and the entry would launch a bare Electron.
// The Microsoft Store package starts with Windows through the StartupTask in
// its manifest (scripts/empaquetar-store.js), switched on and off in Windows
// (Configuración › Aplicaciones › Inicio), so the menu doesn't offer it there.
const CAN_OPEN_AT_LOGIN = app.isPackaged && (isWin || isMac) && !process.windowsStore;
function applyOpenAtLogin(enabled) {
  if (!CAN_OPEN_AT_LOGIN) return;
  try {
    app.setLoginItemSettings({ openAtLogin: !!enabled });
  } catch (err) {
    console.warn("Erizo: could not update start-at-login:", err && err.message);
  }
}

let macHideController = null; // macOS app-hidden ↔ pet visibility bridge; created in whenReady
// Shared mac prep for any manual "show / move the pet" entry point (tray,
// shortcut): release OS-hide ownership so a later activate/unhide won't
// falsely restore, and if the app is OS-hidden, unhide it first.
function prepManualPetVisibility() {
  if (macHideController) macHideController.noteManualChange();
  if (isMac && petWindowRuntime.isPetHidden() && typeof app.isHidden === "function" && app.isHidden()) {
    try { app.show(); } catch (_) {}
  }
}
function togglePetVisibility() {
  prepManualPetVisibility();
  return petWindowRuntime.togglePetVisibility();
}

function sendToRenderer(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}
function sendToHitWin(channel, ...args) {
  if (hitWin && !hitWin.isDestroyed()) hitWin.webContents.send(channel, ...args);
}

function getThemeSoundPreloadUrls() {
  const urls = [];
  for (const name of ["complete", "confirm"]) {
    const url = themeRuntime.getSoundUrl(name);
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

function syncSoundPreloads() {
  const urls = getThemeSoundPreloadUrls();
  if (urls.length) sendToRenderer("preload-sounds", { urls });
}

function getPetWindowBounds() { return petWindowRuntime.getPetWindowBounds(); }
function applyPetWindowBounds(bounds) { return petWindowRuntime.applyPetWindowBounds(bounds); }
function applyPetWindowPosition(x, y) { return petWindowRuntime.applyPetWindowPosition(x, y); }

function syncHitStateAfterLoad() {
  sendToHitWin("hit-state-sync", {
    currentSvg: _state.getCurrentSvg(),
    currentState: _state.getCurrentState(),
    dndEnabled: doNotDisturb,
  });
}

function syncRendererStateAfterLoad() {
  syncSoundPreloads();
  sendToRenderer("low-power-idle-mode-change", lowPowerIdleMode);
  if (doNotDisturb) {
    sendToRenderer("dnd-change", true);
    applyState("sleeping");
    return;
  }
  applyState("idle", getSvgOverride("idle"));
}

// ── Sound playback ──
let lastSoundTime = 0;
const SOUND_COOLDOWN_MS = 10000;

function playSound(name) {
  if (soundMuted || doNotDisturb) return;
  const now = Date.now();
  if (now - lastSoundTime < SOUND_COOLDOWN_MS) return;
  const url = themeRuntime.getSoundUrl(name);
  if (!url) return;
  lastSoundTime = now;
  sendToRenderer("play-sound", { url, volume: soundVolume });
}

function syncHitWin() { return petWindowRuntime.syncHitWin(); }

let mouseOverPet = false;
let menuOpen = false;
let idlePaused = false;
let lowPowerIdlePaused = false;
let forceEyeResend = false;
let forceEyeResendBoostUntil = 0;
let requestFastTick = () => {};

function setForceEyeResend(value) {
  forceEyeResend = !!value;
  if (forceEyeResend) {
    forceEyeResendBoostUntil = Math.max(forceEyeResendBoostUntil, Date.now() + 2000);
    requestFastTick(100);
  }
}

function setLowPowerIdlePaused(value) {
  const next = !!value;
  if (lowPowerIdlePaused === next) return;
  lowPowerIdlePaused = next;
  if (!next) setForceEyeResend(true);
}

function beginDragSnapshot() { return petWindowRuntime.beginDragSnapshot(); }
function clearDragSnapshot() { return petWindowRuntime.clearDragSnapshot(); }
function moveWindowForDrag() { return petWindowRuntime.moveWindowForDrag(); }

// ── alwaysOnTop recovery — delegated to src/topmost-runtime.js ──
const topmostRuntime = createTopmostRuntime({
  isWin,
  isMac,
  getWin: () => win,
  getHitWin: () => hitWin,
  getContextMenuOwner: () => contextMenuOwner,
  getNearestWorkArea,
  getPetWindowBounds,
  getShowDock: () => showDock,
  isDragLocked: () => petWindowRuntime.isDragLocked(),
  keepOutOfTaskbar,
  setForceEyeResend,
  applyPetWindowPosition,
  syncHitWin,
});
const {
  reassertWinTopmost,
  reapplyMacVisibility,
  isNearWorkAreaEdge,
  scheduleHwndRecovery,
  guardAlwaysOnTop,
  startTopmostWatchdog,
} = topmostRuntime;

// ── State machine — delegated to src/state.js ──
const _stateCtx = {
  get theme() { return getActiveTheme(); },
  get win() { return win; },
  get hitWin() { return hitWin; },
  get doNotDisturb() { return doNotDisturb; },
  set doNotDisturb(v) { doNotDisturb = v; },
  get idlePaused() { return idlePaused; },
  set idlePaused(v) { idlePaused = v; },
  get forceEyeResend() { return forceEyeResend; },
  set forceEyeResend(v) { setForceEyeResend(v); },
  get mouseStillSince() { return _tick ? _tick._mouseStillSince : Date.now(); },
  sendToRenderer,
  sendToHitWin,
  syncHitWin,
  playSound,
  buildContextMenu: () => buildContextMenu(),
  buildTrayMenu: () => buildTrayMenu(),
};
const _state = require("./state/state")(_stateCtx);
const {
  setState, applyState, getSvgOverride,
  enableDoNotDisturb, disableDoNotDisturb,
} = _state;

function getHitRectScreen(bounds) { return petWindowRuntime.getHitRectScreen(bounds); }

// ── Main tick — delegated to src/tick.js ──
const _tickCtx = {
  get theme() { return getActiveTheme(); },
  get win() { return win; },
  getPetWindowBounds,
  get currentState() { return _state.getCurrentState(); },
  get currentSvg() { return _state.getCurrentSvg(); },
  get dragLocked() { return petWindowRuntime.isDragLocked(); },
  get menuOpen() { return menuOpen; },
  get idlePaused() { return idlePaused; },
  get lowPowerIdlePaused() { return lowPowerIdlePaused; },
  get mouseOverPet() { return mouseOverPet; },
  set mouseOverPet(v) { mouseOverPet = v; },
  get forceEyeResend() { return forceEyeResend; },
  set forceEyeResend(v) { setForceEyeResend(v); },
  get forceEyeResendBoostUntil() { return forceEyeResendBoostUntil; },
  sendToRenderer,
  sendToHitWin,
  setState,
  applyState,
  getObjRect,
  getHitRectScreen,
  getAssetPointerPayload,
};
const _tick = require("./state/tick")(_tickCtx);
requestFastTick = (maxDelay) => _tick.scheduleSoon(maxDelay);
const { startMainTick } = _tick;

// ── Mouse-follow (chase) — delegated to src/follow.js, opt-in via theme.followMouse ──
const _followCtx = {
  get theme() { return getActiveTheme(); },
  get win() { return win; },
  get currentState() { return _state.getCurrentState(); },
  get miniMode() { return false; },
  get dragLocked() { return petWindowRuntime.isDragLocked(); },
  get menuOpen() { return menuOpen; },
  get doNotDisturb() { return doNotDisturb; },
  get lowPowerIdlePaused() { return lowPowerIdlePaused; },
  get chatOpen() { return chatWindow.isOpen(); },
  // Dizzy, or asleep on the web: he stays where he is.
  get petResting() { return dizzy.isDizzy() || sharedPetAsleep(); },
  getCurrentPixelSize: () => getCurrentPixelSize(),
  sendToRenderer,
  sendToHitWin,
  syncHitWin,
  clampToScreenVisual,
};
const _follow = require("./state/follow")(_followCtx);

// ── Chat with Ericito (Claude API) — delegated to src/chat/ ──
const CHAT_DIR = path.join(app.getPath("userData"), "erizo-chat");
const CHAT_ENV_FILES = [path.join(CHAT_DIR, "erizo.env"), path.join(__dirname, "..", "perfil", "erizo.env")];
// Updates are public and carry no keys or profile: copy hers to her data
// folder from the build that does (see seedPrivateFiles).
try { seedPrivateFiles(CHAT_DIR, path.join(__dirname, "..", "perfil")); } catch (err) { console.warn("Erizo chat: no pude copiar sus archivos:", err.message); }
const serverUrl = () => process.env.ERIZO_SERVER_URL || readEnvValue(CHAT_ENV_FILES, "ERIZO_SERVER_URL") || "https://erizo.pooldeza.com";
// Everything the web has (rooms, garden, games, album) in a window of its own.
const webWindow = createWebWindow({
  getUrl: serverUrl,
  iconPath: path.join(__dirname, "..", "assets", "icons", "256x256.png"),
  version: app.getVersion(),
});
const chatStore = createChatStore({ dir: CHAT_DIR, safeStorage, keyFiles: CHAT_ENV_FILES });

// ── Chat shared with the partner (web/server.js) — the partner's messages arrive as Windows notifications ──
const partnerLink = createPartnerLink({
  dir: CHAT_DIR,
  store: chatStore,
  getConfig: () => ({
    url: serverUrl(),
    token: process.env.ERIZO_DEVICE_TOKEN || chatStore.getDeviceToken() || readEnvValue(CHAT_ENV_FILES, "ERIZO_DEVICE_TOKEN"),
  }),
  onChange: (update) => chatWindow.handlePartnerChange(update),
  onPartnerMessages: (added, quiet) => {
    chatWindow.handlePartnerMessages(added);
    // Only the partner's messages are letters (not hers or Ericito's from the web).
    const letters = added.filter((m) => m.rol === PARTNER_ROLE);
    if (!quiet && letters.length) notifyLetters(letters);
  },
  onModo: (modo, live) => chatWindow.handleModo(modo, live),
  // The server's Ericito is writing (an answer for this desktop, maybe).
  onEricitoTyping: (on) => chatWindow.handleEricitoTyping(on),
  // The partner reacted to one of her messages: the pet gets all heart-eyed.
  onPartnerReaction: () => { keepPetAwake(); sendToRenderer("pet-action", "enamorado"); },
  // The shared web pet changed hats: this Ericito wears the same one.
  onGorro: (gorro) => sendToRenderer("pet-hat", gorro),
  // …and changed species or colors: this one too.
  onApariencia: (apariencia) => { sendToRenderer("pet-look", apariencia); chatWindow.setPetLook(apariencia); },
  // …and how he's doing (hungry, dirty, sleepy, sick): shown and told.
  onEstado: (estado, before) => {
    sendToRenderer("pet-needs", estado);
    tellNeeds(estado);
    // Fell asleep on the web: no chasing the mouse; woke up there: a stretch.
    if (estado && before && before.dormido && !estado.dormido) sendToRenderer("pet-action", "stretch");
  },
});

// ── His needs: a Windows notification per new one (src/chat/pet-needs.js) ──
function tellNeeds(estado) {
  const { avisos, started } = updateNeeds(estado, partnerLink.avisos(), { canTell: !doNotDisturb });
  partnerLink.setAvisos(avisos);
  if (!started.length || !Notification.isSupported()) return;
  const notice = needsNotice(started, { name: petName(), look: partnerLink.apariencia() });
  if (!notice) return;
  const notification = new Notification({
    title: notice.title,
    body: notice.body,
    icon: path.join(__dirname, "..", "assets", "icons", "256x256.png"),
  });
  notification.on("click", () => webWindow.open("#ericito"));
  notification.show();
}

const petName = () => {
  const names = partnerLink.status().nombres;
  return names && names.mascota ? names.mascota : "Ericito";
};

// He's asleep on the web (the light is off there): the desktop pet sleeps too.
const sharedPetAsleep = () => {
  const estado = partnerLink.estado();
  return !!(estado && estado.dormido);
};

// ── Dizzy: too many clicks at once, or shaken / dragged around a lot ──
const dizzy = createDizzy({
  isBlocked: () => doNotDisturb || sharedPetAsleep(),
  onDizzy: () => {
    _follow.stopChase();
    keepPetAwake();
    sendToRenderer("pet-action", "mareado");
  },
});
ipcMain.on("pet-poke", () => dizzy.poke());
ipcMain.on("drag-lock", (_event, locked) => { if (locked) dizzy.dragStart(); });
ipcMain.on("start-drag-reaction", (_event, direction) => dizzy.dragDirection(direction));
ipcMain.on("drag-move", () => dizzy.dragMove(screen.getCursorScreenPoint()));
// After the landing (end-drag-reaction comes right behind drag-end).
ipcMain.on("drag-end", () => setTimeout(() => dizzy.dragEnd(), 60));

const partnerName = () => {
  const names = partnerLink.status().nombres;
  return (names && names.pareja) || "Tu pareja";
};

// ── Linking: the desktop follows whoever is logged in on its web window ──
// The installers carry no token: with that window's session cookie, main asks
// the server for one (/api/dispositivo) and keeps it encrypted in the chat
// config. Again on every login there, so it follows a change of account.
const SESSION_COOKIE = "erizo_sesion";
let linking = null;
function linkFromWeb() {
  if (linking) return linking;
  linking = (async () => {
    const base = serverUrl().replace(/\/+$/, "");
    const [cookie] = await webWindow.session().cookies.get({ url: base, name: SESSION_COOKIE });
    if (!cookie || !cookie.value) return false;
    const previous = chatStore.getDeviceToken();
    const res = await fetch(`${base}/api/dispositivo`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `${SESSION_COOKIE}=${cookie.value}` },
      body: JSON.stringify(previous ? { anterior: previous } : {}),
    });
    if (!res.ok) return false;
    const { token } = await res.json();
    if (typeof token !== "string" || !token) return false;
    chatStore.setDeviceToken(token);
    partnerLink.relink();
    loggedIn();
    return true;
  })()
    .catch((err) => { console.warn("Erizo: no pude vincular con la web:", err && err.message); return false; })
    .finally(() => { linking = null; });
  return linking;
}

function watchWebLogin() {
  // Not linked yet: already logged in there (before this version)? Then now.
  // If not, logging in comes first: the web window opens on its login.
  // The Microsoft Store package only asks when there's no key either.
  if (!partnerLink.enabled()) {
    linkFromWeb().then((ok) => {
      if (ok || partnerLink.enabled()) return;
      if (!process.windowsStore) openLogin();
      else if (needsLogin()) firstStep();
    });
  }
  webWindow.session().cookies.on("changed", (_event, cookie, _cause, removed) => {
    if (!removed && cookie.name === SESSION_COOKIE && cookie.value) linkFromWeb();
  });
}

// ── Logging in first ──
// The public installer knows nobody: without an account (and with no Claude
// key of its own) the pet can't be theirs, the chat goes nowhere and he can't
// say he's hungry. So the web window opens on its login before anything else.
const needsLogin = () => !partnerLink.enabled() && !chatStore.getApiKey();
let loginAsked = false;
let loginRetry = null;
function openLogin() {
  loginAsked = true;
  webWindow.open();
  // Creating or joining an espacio after logging in doesn't touch the
  // session cookie: keep trying to link while that window is open.
  if (!loginRetry) {
    loginRetry = setInterval(() => {
      if (partnerLink.enabled()) { clearInterval(loginRetry); loginRetry = null; return; }
      if (webWindow.isOpen()) linkFromWeb();
    }, 5000);
  }
  rebuildAllMenus();
}

// The Microsoft Store package carries no Claude key, and most of the people
// who get it have no account on the web (accounts are made by hand): its
// first step is the chat's setup, where they paste their own key.
// "Iniciar sesión o crear cuenta" in the menus still opens the web's login.
function firstStep() {
  if (process.windowsStore) chatWindow.openSetup();
  else openLogin();
}

// Linked to an account (by logging in there, or already logged in).
function loggedIn() {
  if (loginRetry) { clearInterval(loginRetry); loginRetry = null; }
  rebuildAllMenus();
  if (!loginAsked) return;
  loginAsked = false;
  keepPetAwake();
  setTimeout(() => sendToRenderer("pet-action", "saludo"), 600);
  if (!Notification.isSupported()) return;
  const notice = new Notification({
    title: "💛 ¡Listo, ya están conectados!",
    body: "Tu mascota del escritorio es la misma de la web: si tiene hambre, sueño o se enferma, te aviso aquí.",
    icon: path.join(__dirname, "..", "assets", "icons", "256x256.png"),
  });
  notice.on("click", () => webWindow.open("#ericito"));
  notice.show();
}

function notifyLetters(letters) {
  // If he was asleep he wakes up first, then the letter drops in.
  const wasAsleep = isPetAsleep();
  keepPetAwake();
  setTimeout(() => sendToRenderer("pet-action", "carta"), wasAsleep ? 1600 : 0);
  if (!Notification.isSupported()) return;
  const last = letters[letters.length - 1];
  const notification = new Notification({
    title: letters.length > 1 ? `💌 ${partnerName()} te escribió ${letters.length} mensajes` : `💌 ${partnerName()} te escribió`,
    body: last.texto.length > 180 ? `${last.texto.slice(0, 177)}…` : last.texto,
    icon: path.join(__dirname, "..", "assets", "icons", "256x256.png"),
  });
  notification.on("click", () => chatWindow.open());
  notification.show();
}
const chatService = createClaudeService({
  store: chatStore,
  loadProfile: () => loadProfile({ dataDir: CHAT_DIR, appRoot: path.join(__dirname, "..") }),
  onEvent: (event) => chatWindow.handleServiceEvent(event),
  // Who he is and who he talks to: the linked espacio's names (null: nobody yet).
  getNames: () => partnerLink.status().nombres,
});

function isPetAsleep() {
  const state = _state.getCurrentState();
  return state === "sleeping" || state === "dozing" || state === "yawning" || state === "collapsing";
}

// Chat activity counts as presence: no dozing off while she's talking to him.
function keepPetAwake() {
  _tick.resetIdleTimer();
  if (isPetAsleep() && !doNotDisturb) _state.applyState("waking");
}

const chatWindow = createChatWindow({
  BrowserWindow,
  ipcMain,
  shell,
  isWin,
  topmostLevel: WIN_TOPMOST_LEVEL,
  store: chatStore,
  service: chatService,
  partnerLink,
  getPetWindowBounds: () => getPetWindowBounds(),
  getHitRectScreen: (bounds) => getHitRectScreen(bounds),
  getNearestWorkArea: (x, y) => getNearestWorkArea(x, y),
  sendToRenderer: (channel, payload) => sendToRenderer(channel, payload),
  keepOutOfTaskbar,
  keepPetAwake,
  isQuitting: () => isQuitting,
  onOpenChange: (open) => {
    if (open) {
      _follow.stopChase();
      if (doNotDisturb) disableDoNotDisturb();
      keepPetAwake();
    }
    rebuildAllMenus();
  },
  // No account linked and no Claude key: the chat would go nowhere.
  needsLogin: () => needsLogin(),
  openLogin: () => firstStep(),
});

// ── System tray / context menu — delegated to src/menu.js ──
let _contextMenu = null;
let updater = null; // src/updater.js, once the app is ready
const _menuCtx = {
  get tray() { return tray; },
  set tray(v) { tray = v; },
  get contextMenu() { return _contextMenu; },
  set contextMenu(v) { _contextMenu = v; },
  get contextMenuOwner() { return contextMenuOwner; },
  set contextMenuOwner(v) { contextMenuOwner = v; },
  get win() { return win; },
  get menuOpen() { return menuOpen; },
  set menuOpen(v) { menuOpen = v; },
  get isQuitting() { return isQuitting; },
  set isQuitting(v) { isQuitting = v; },
  get doNotDisturb() { return doNotDisturb; },
  enableDoNotDisturb: () => enableDoNotDisturb(),
  disableDoNotDisturb: () => disableDoNotDisturb(),
  get soundMuted() { return soundMuted; },
  set soundMuted(v) { _settingsController.applyUpdate("soundMuted", !!v); },
  get showTray() { return showTray; },
  set showTray(v) { _settingsController.applyUpdate("showTray", !!v); },
  get showDock() { return showDock; },
  set showDock(v) { _settingsController.applyUpdate("showDock", !!v); },
  get canOpenAtLogin() { return CAN_OPEN_AT_LOGIN; },
  get openAtLogin() { return openAtLogin; },
  set openAtLogin(v) { _settingsController.applyUpdate("openAtLogin", !!v); },
  get petHidden() { return petWindowRuntime.isPetHidden(); },
  togglePetVisibility: () => togglePetVisibility(),
  reapplyMacVisibility: () => reapplyMacVisibility(),
  get chatOpen() { return chatWindow.isOpen(); },
  toggleChat: () => chatWindow.toggle(),
  openChatSetup: () => chatWindow.openSetup(),
  openChatFolder: () => chatWindow.openDataFolder(),
  get updateReady() { return updater ? updater.ready : null; },
  get updateState() { return updater ? updater.state : null; },
  get appVersion() { return app.getVersion(); },
  installUpdate: () => { if (updater) updater.install(); },
  checkUpdates: () => { if (updater) updater.check(true); },
  openWeb: (hash) => webWindow.open(hash),
  get linked() { return partnerLink.enabled(); },
  login: () => openLogin(),
};
const _menu = require("./menu")(_menuCtx);
const {
  buildContextMenu, buildTrayMenu, rebuildAllMenus, createTray,
  showPetContextMenu,
} = _menu;

const SETTINGS_MIRROR_SETTERS = {
  showTray: (v) => { showTray = v; },
  showDock: (v) => { showDock = v; },
  soundMuted: (v) => { soundMuted = v; },
  soundVolume: (v) => { soundVolume = v; },
  lowPowerIdleMode: (v) => { lowPowerIdlePaused = v; setLowPowerIdlePaused(v); },
  openAtLogin: (v) => { openAtLogin = v; applyOpenAtLogin(v); },
};
function updateSettingsMirrors(changes) {
  for (const [key, value] of Object.entries(changes)) {
    if (SETTINGS_MIRROR_SETTERS[key]) SETTINGS_MIRROR_SETTERS[key](value);
  }
}

const createSettingsEffectRouter = require("./settings/settings-effect-router");
const settingsEffectRouter = createSettingsEffectRouter({
  settingsController: _settingsController,
  BrowserWindow,
  updateMirrors: updateSettingsMirrors,
  createTray,
  destroyTray: () => _menu.destroyTray(),
  applyDockVisibility: () => _menu.applyDockVisibility(),
  sendToRenderer,
  rebuildAllMenus,
});
settingsEffectRouter.start();

shortcutRuntime = createShortcutRuntime({
  ipcMain,
  globalShortcut,
  settingsController: _settingsController,
  getSettingsWindow: () => null,
  shortcutHandlers,
});

function clampToScreenVisual(x, y, w, h, options = {}) { return petWindowRuntime.clampToScreenVisual(x, y, w, h, options); }
function computeFinalDragBounds(bounds, size, clampPosition = clampToScreenVisual) {
  return petWindowRuntime.computeFinalDragBounds(bounds, size, clampPosition);
}

// Read primary display safely — getPrimaryDisplay() can also throw during
// display topology changes, so wrap it. Returns null on failure; the pure
// helpers in work-area.js will fall through to a synthetic last-resort.
function getPrimaryWorkAreaSafe() {
  try {
    const primary = screen.getPrimaryDisplay();
    return (primary && primary.workArea) || null;
  } catch {
    return null;
  }
}

function getNearestWorkArea(cx, cy) {
  return findNearestWorkArea(screen.getAllDisplays(), getPrimaryWorkAreaSafe(), cx, cy);
}

function createWindow() {
  let prefs = _settingsController.getSnapshot();
  // Legacy S/M/L → P:N migration. Only kicks in for prefs files that haven't
  // been touched since v0; new files always store the proportional form.
  if (SIZES[prefs.size]) {
    const wa = getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA;
    const px = SIZES[prefs.size].width;
    const ratio = Math.round(px / wa.width * 100);
    const migrated = `P:${Math.max(1, Math.min(75, ratio))}`;
    _settingsController.applyUpdate("size", migrated);
    prefs = _settingsController.getSnapshot();
  }
  if (isMac) _menu.applyDockVisibility();

  const launchSizingWorkArea = getLaunchSizingWorkArea(
    prefs,
    getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA,
    getNearestWorkArea,
  );
  const proportionalSize = getCurrentPixelSize(launchSizingWorkArea);
  const size = getLaunchPixelSize(prefs, proportionalSize);

  const {
    initialVirtualBounds,
    initialWindowBounds,
  } = petWindowRuntime.resolveStartupPlacement(prefs, size);

  petWindowRuntime.createRenderWindow({
    BrowserWindow,
    size,
    initialWindowBounds,
    initialVirtualBounds,
    preloadPath: path.join(__dirname, "preload.js"),
    loadFilePath: path.join(__dirname, "index.html"),
    themeConfig: themeRuntime.getRendererConfig(),
    setRenderWindow: (createdWindow) => { win = createdWindow; },
    isQuitting: () => isQuitting,
    applyDockVisibility: () => _menu.applyDockVisibility(),
  });

  buildContextMenu();
  if (!isMac || showTray) createTray();
  _menu.ensureContextMenuOwner();

  // ── Create input window (hitWin) — small rect over hitbox, receives all pointer events ──
  hitWin = petWindowRuntime.createHitWindow({
    BrowserWindow,
    preloadPath: path.join(__dirname, "preload-hit.js"),
    loadFilePath: path.join(__dirname, "hit.html"),
    hitThemeConfig: themeRuntime.getHitRendererConfig(),
    guardAlwaysOnTop,
    onDidFinishLoad: () => {
      sendToHitWin("theme-config", themeRuntime.getHitRendererConfig());
      syncHitStateAfterLoad();
    },
    onRenderProcessGone: (details, ownedHitWin) => {
      safeConsoleError("hitWin renderer crashed:", details.reason);
      petWindowRuntime.reloadWindowWebContents(ownedHitWin);
    },
  });

  // Event-level safety net for position sync (the chat bubble rides along)
  win.on("move", () => {
    petWindowRuntime.syncFloatingWindowsAfterPetBoundsChange();
    chatWindow.reposition();
  });
  win.on("resize", () => {
    petWindowRuntime.syncFloatingWindowsAfterPetBoundsChange();
    chatWindow.reposition();
  });

  registerPetInteractionIpc({
    ipcMain,
    showContextMenu: () => showPetContextMenu(),
    moveWindowForDrag: () => moveWindowForDrag(),
    setIdlePaused: (value) => { idlePaused = !!value; },
    setLowPowerIdlePaused,
    getCurrentState: () => _state.getCurrentState(),
    getCurrentSvg: () => _state.getCurrentSvg(),
    sendToRenderer,
    setDragLocked: (value) => { petWindowRuntime.setDragLocked(value); },
    setMouseOverPet: (value) => { mouseOverPet = !!value; },
    beginDragSnapshot: () => beginDragSnapshot(),
    clearDragSnapshot: () => clearDragSnapshot(),
    syncHitWin: () => syncHitWin(),
    hasPetWindow: () => !!(win && !win.isDestroyed()),
    getPetWindowBounds: () => getPetWindowBounds(),
    getCurrentPixelSize: () => getCurrentPixelSize(),
    computeDragEndBounds: (virtualBounds, size) =>
      computeFinalDragBounds(virtualBounds, size, clampToScreenVisual),
    applyPetWindowBounds: (bounds) => applyPetWindowBounds(bounds),
    flushRuntimeStateToPrefs: () => flushRuntimeStateToPrefs(),
    reassertWinTopmost: () => reassertWinTopmost(),
    scheduleHwndRecovery: () => scheduleHwndRecovery(),
  });

  startMainTick();

  win.webContents.on("did-start-loading", () => {
    setLowPowerIdlePaused(false);
  });
  win.webContents.on("did-finish-load", () => {
    sendToRenderer("theme-config", themeRuntime.getRendererConfig());
    sendToRenderer("viewport-offset", petWindowRuntime.getViewportOffsetY());
    sendToRenderer("pet-hat", partnerLink.gorro(), { initial: true });
    sendToRenderer("pet-look", partnerLink.apariencia());
    sendToRenderer("pet-needs", partnerLink.estado());
    syncRendererStateAfterLoad();
  });

  // ── Crash recovery: renderer process can die from <object> churn ──
  win.webContents.on("render-process-gone", (_event, details) => {
    safeConsoleError("Renderer crashed:", details.reason);
    setLowPowerIdlePaused(false);
    petWindowRuntime.setDragLocked(false);
    idlePaused = false;
    mouseOverPet = false;
    petWindowRuntime.reloadWindowWebContents(win);
  });

  guardAlwaysOnTop(win);
  startTopmostWatchdog();

  screen.on("display-metrics-changed", () => petWindowRuntime.handleDisplayMetricsChanged());
  screen.on("display-removed", () => petWindowRuntime.handleDisplayRemoved());
  screen.on("display-added", () => petWindowRuntime.handleDisplayAdded());
}

ipcMain.on("sound-playback-error", (_event, payload) => {
  console.warn("Clawd: sound playback error:", payload && payload.message);
});

// ── Single instance lock ──
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      win.showInactive();
      keepOutOfTaskbar(win);
    }
    if (hitWin && !hitWin.isDestroyed()) {
      hitWin.showInactive();
      keepOutOfTaskbar(hitWin);
    }
    reapplyMacVisibility();
  });

  // macOS: hide dock icon early if user previously disabled it
  if (isMac && app.dock) {
    if (_settingsController.get("showDock") === false) {
      app.dock.hide();
    }
  }

  app.whenReady().then(() => {
    // The chat history and the shared chat state are encrypted with a key that
    // Electron safeStorage keeps, which works only from here on.
    chatStore.open();
    partnerLink.load();

    // macOS: override the dock icon with a version padded to the macOS icon
    // grid so the Dock tile matches neighbor apps.
    if (isMac && app.dock && _settingsController.get("showDock") !== false) {
      try {
        app.dock.setIcon(path.join(__dirname, "..", "assets", "dock-icon.png"));
      } catch (_) {
        // non-fatal: fall back to the bundled icon
      }
    }

    createWindow();
    // macOS: bridge the OS app-hidden state (⌘H / Dock right-click → Hide) to
    // the pet. Pet windows are setCanHide:NO, so the OS marks the app hidden
    // but the windows refuse to vanish, and an inactive-app Dock Hide fires no
    // did-resign-active — so we poll app.isHidden() and drive setPetHidden().
    if (isMac) {
      macHideController = createMacHideController({
        isMac,
        app,
        getShowDock: () => showDock,
        isPetHidden: () => petWindowRuntime.isPetHidden(),
        setPetHidden: (hidden) => petWindowRuntime.setPetHidden(hidden),
      });
      macHideController.start();
      app.on("activate", () => { if (macHideController) macHideController.onActivate(); });
    }

    // Register persistent global shortcuts from the validated prefs snapshot.
    shortcutRuntime.registerPersistentShortcutsFromSettings();

    partnerLink.start();
    watchWebLogin();

    updater = createUpdater({
      app, Notification, powerMonitor,
      iconPath: path.join(__dirname, "..", "assets", "icons", "256x256.png"),
      isChatOpen: () => chatWindow.isOpen(),
      onChange: () => rebuildAllMenus(),
    });

    // Once: tell her the games are here now (the first version with them).
    if (app.isPackaged && !chatStore.getConfig().webAvisada && Notification.isSupported()) {
      setTimeout(() => {
        if (!partnerLink.enabled()) return; // not before logging in (next launch)
        chatStore.setConfig({ webAvisada: true });
        const notice = new Notification({
          title: "🎮 Ahora puedes jugar con Ericito aquí",
          body: "Clic derecho en él → «Jugar con Ericito»: sus cuartos, el jardín, los juegos y los recuerdos.",
          icon: path.join(__dirname, "..", "assets", "icons", "256x256.png"),
        });
        notice.on("click", () => webWindow.open("#ericito"));
        notice.show();
      }, 20000);
    }

    // Re-assert on every launch: keeps the entry pointing at the current
    // install after an update or a move. Disabling it from Task Manager's
    // Startup tab still wins (Windows keeps that override separately).
    applyOpenAtLogin(openAtLogin);

    // First launch: open the chat by itself so she discovers Ericito can talk
    // (once she's logged in: before that, the login is what's on screen).
    if (!chatStore.getMessages().length) {
      setTimeout(() => { if (!chatWindow.isOpen() && !needsLogin() && !webWindow.isOpen()) chatWindow.open(); }, 2500);
    }
  });

  app.on("before-quit", () => {
    isQuitting = true;
    flushRuntimeStateToPrefs();
    globalShortcut.unregisterAll();
    _state.cleanup();
    _tick.cleanup();
    _follow.cleanup();
    chatWindow.destroy();
    partnerLink.stop();
    if (macHideController) macHideController.stop();
    topmostRuntime.cleanup();
    themeRuntime.cleanup();
    if (hitWin && !hitWin.isDestroyed()) hitWin.destroy();
  });

  app.on("window-all-closed", () => {
    if (!isQuitting) return;
    app.quit();
  });
}
