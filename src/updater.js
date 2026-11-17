"use strict";

// src/updater.js — Ericito updates himself. The installers are releases of
// the public updates repo erizo-actualizaciones (package.json → build.publish),
// built without her keys or profile by scripts/publicar-actualizacion.js.
// A minute after starting and every 4 hours he checks, downloads in the
// background and tells her with a notification; the new version goes in
// when she taps it (or "Reiniciar y estrenar…" in the menus), when she's
// been away from the PC for a while with the chat closed, or when the app
// quits. "Buscar actualizaciones" in the menus checks right away and says
// how it went. The menus show `state` (onChange rebuilds them). Only in the
// installed app (not `npm start`), and never in the Microsoft Store package
// (process.windowsStore, true whenever he runs with the package identity):
// there the Store updates him, and the Store's policies forbid an app
// updating itself.

const FIRST_CHECK_MS = 60 * 1000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const AWAY_SECONDS = 15 * 60;

function createUpdater({ app, Notification, powerMonitor, iconPath, isChatOpen, onChange }) {
  // status: idle | checking | downloading (version, percent) | ready (version)
  const enabled = app.isPackaged && !process.windowsStore;
  const state = { enabled, status: "idle", version: null, percent: 0 };
  if (!enabled) return { state, ready: null, check() {}, install() {} };

  const { autoUpdater } = require("electron-updater");
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  let manual = false; // she asked: say how it went
  let lastPercent = -1;

  const notify = (title, body, onClick) => {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body, icon: iconPath });
    if (onClick) notification.on("click", onClick);
    notification.show();
  };
  const set = (patch) => { Object.assign(state, patch); onChange(); };

  function install() {
    if (state.status !== "ready") return;
    autoUpdater.quitAndInstall(true, true); // silent, and open him again
  }

  autoUpdater.on("checking-for-update", () => { if (state.status !== "ready") set({ status: "checking" }); });
  autoUpdater.on("update-available", (info) => {
    set({ status: "downloading", version: info.version, percent: 0 });
    if (manual) notify("🦔 Hay una versión nueva", `Bajando la versión ${info.version}… te aviso cuando esté lista.`);
  });
  autoUpdater.on("download-progress", (p) => {
    const percent = Math.floor(p.percent / 10) * 10; // the menu changes every 10 %
    if (percent !== lastPercent) { lastPercent = percent; set({ percent }); }
  });
  autoUpdater.on("update-not-available", () => {
    set({ status: "idle" });
    if (manual) notify("🦔 Ericito está al día", `Ya tienes la última versión (${app.getVersion()}) ✨`);
    manual = false;
  });
  autoUpdater.on("update-downloaded", (info) => {
    manual = false;
    set({ status: "ready", version: info.version });
    notify("🦔 Ericito tiene una versión nueva",
      "Toca aquí para estrenarla ahora. Si no, se pone sola cuando no estés usando la compu.", install);
  });
  autoUpdater.on("error", (err) => {
    console.warn("Erizo actualización:", err && err.message);
    if (state.status !== "ready") set({ status: "idle" });
    if (manual) notify("🦔 No pude buscar actualizaciones", "¿Hay internet? Lo vuelvo a intentar más tarde.");
    manual = false;
  });

  function check(byHand = false) {
    if (state.status === "checking" || state.status === "downloading") return;
    if (state.status === "ready") { if (byHand) install(); return; }
    manual = byHand;
    autoUpdater.checkForUpdates().catch((err) => console.warn("Erizo actualización:", err.message));
  }

  setTimeout(check, FIRST_CHECK_MS);
  setInterval(check, CHECK_EVERY_MS);
  // Away from the PC with the chat closed: the quiet moment to restart him.
  setInterval(() => {
    if (state.status === "ready" && !isChatOpen() && powerMonitor.getSystemIdleTime() >= AWAY_SECONDS) install();
  }, 60 * 1000);

  return { state, get ready() { return state.status === "ready" ? state.version : null; }, check, install };
}

module.exports = { createUpdater };
