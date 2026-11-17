"use strict";

// src/web-window.js — The couple's web app (the chat, Ericito's rooms,
// garden and games, the album) in a window of its own, so the Windows app has
// everything the web has. It's the real page (the server's URL, from
// erizo.env) in a persistent session, so she logs in once. Sandboxed: no
// Node, no camera or microphone; links to other sites open in the browser.
// The page knows it's here by "EricitoEscritorio/<version>" in the user agent
// and leaves notifications to the desktop app. `open(hash)` goes to a tab:
// #chat, #ericito, #jardin or #recuerdos.

const { BrowserWindow, session, shell, screen } = require("electron");

const PARTITION = "persist:erizo-web";
const ALLOWED = new Set(["clipboard-sanitized-write", "fullscreen"]);

function createWebWindow({ getUrl, iconPath, version }) {
  let win = null;
  let ready = false;

  function webSession() {
    const ses = session.fromPartition(PARTITION);
    if (!ready) {
      ready = true;
      ses.setUserAgent(`${ses.getUserAgent()} EricitoEscritorio/${version}`);
      ses.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED.has(permission)));
      ses.setPermissionCheckHandler((_wc, permission) => ALLOWED.has(permission));
    }
    return ses;
  }

  function open(hash = "") {
    const base = getUrl().replace(/\/+$/, "");
    const url = `${base}/${hash}`;
    if (win && !win.isDestroyed()) {
      if (hash) win.loadURL(url); // same page: only the hash changes
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
    const { height } = screen.getPrimaryDisplay().workAreaSize;
    win = new BrowserWindow({
      width: 430,
      height: Math.min(820, height - 40),
      minWidth: 340,
      minHeight: 520,
      title: "Ericito",
      icon: iconPath,
      autoHideMenuBar: true,
      backgroundColor: "#fff4e0",
      webPreferences: { session: webSession(), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    const origin = new URL(base).origin;
    const outside = (target) => {
      try { return new URL(target).origin !== origin; } catch { return true; }
    };
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (/^https?:\/\//i.test(target)) shell.openExternal(target);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event, target) => {
      if (!outside(target)) return;
      event.preventDefault();
      if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    });
    win.on("page-title-updated", (event) => event.preventDefault());
    win.on("closed", () => { win = null; });
    win.loadURL(url);
  }

  return { open, isOpen: () => !!(win && !win.isDestroyed()), session: webSession };
}

module.exports = { createWebWindow };
