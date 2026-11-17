"use strict";

const { app, BrowserWindow, screen, Menu, Tray, nativeImage } = require("electron");
const path = require("path");
const { keepOutOfTaskbar } = require("./platform/taskbar");

const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";

const WIN_TOPMOST_LEVEL = "pop-up-menu"; // above taskbar-level UI

module.exports = function initMenu(ctx) {
  // ── System tray ──
  function createTray() {
    if (ctx.tray) return;
    let icon;
    if (isMac) {
      icon = nativeImage.createFromPath(path.join(__dirname, "../assets/tray-iconTemplate.png"));
      icon.setTemplateImage(true);
    } else {
      icon = nativeImage.createFromPath(path.join(__dirname, "../assets/tray-icon.png")).resize({ width: 32, height: 32 });
    }
    ctx.tray = new Tray(icon);
    ctx.tray.setToolTip("Ericito — doble clic en él para conversar");
    buildTrayMenu();
  }

  function destroyTray() {
    if (!ctx.tray) return;
    ctx.tray.destroy();
    ctx.tray = null;
  }

  function applyDockVisibility() {
    if (!isMac) return;
    if (ctx.showDock) {
      app.setActivationPolicy("regular");
      if (app.dock) app.dock.show();
    } else {
      app.setActivationPolicy("accessory");
      if (app.dock) app.dock.hide();
    }
    // dock.hide()/show() resets NSWindowCollectionBehavior — re-apply fullscreen visibility
    ctx.reapplyMacVisibility();
  }

  function chatItems() {
    return [
      // Not linked to an account yet: that comes first (main.js openLogin).
      ...(ctx.linked === false ? [{ label: "Iniciar sesión o crear cuenta 🔑", click: () => ctx.login() }, { type: "separator" }] : []),
      {
        label: ctx.chatOpen ? "Cerrar el chat" : "Hablar con Ericito",
        click: () => ctx.toggleChat(),
      },
      // The web app in its own window (src/web-window.js).
      { label: "Jugar con Ericito 🎮", click: () => ctx.openWeb("#ericito") },
      { label: "Nuestro jardín 🌱", click: () => ctx.openWeb("#jardin") },
      { label: "Recuerdos 📷", click: () => ctx.openWeb("#recuerdos") },
      {
        label: "Más del chat",
        submenu: [
          { label: "Abrir carpeta del historial y recuerdos", click: () => ctx.openChatFolder() },
          { label: "Configurar API key de Claude", click: () => ctx.openChatSetup() },
        ],
      },
      { type: "separator" },
    ];
  }

  // A new version downloaded: put it in now (src/updater.js).
  function updateItems() {
    if (!ctx.updateReady) return [];
    return [
      { label: `Reiniciar y estrenar la versión ${ctx.updateReady} ✨`, click: () => ctx.installUpdate() },
      { type: "separator" },
    ];
  }

  // Which version he is, and checking for a new one by hand.
  function versionItems() {
    const u = ctx.updateState;
    const items = [{ label: `Ericito ${ctx.appVersion}`, enabled: false }];
    if (u && u.enabled && u.status !== "ready") {
      items.push(u.status === "checking" ? { label: "Buscando actualizaciones…", enabled: false }
        : u.status === "downloading" ? { label: `Bajando la versión ${u.version}… ${u.percent} %`, enabled: false }
        : { label: "Buscar actualizaciones", click: () => ctx.checkUpdates() });
    }
    return [...items, { type: "separator" }];
  }

  function startupItems() {
    if (!ctx.canOpenAtLogin) return [];
    return [
      {
        label: isWin ? "Iniciar con Windows" : "Abrir al iniciar sesión",
        type: "checkbox",
        checked: ctx.openAtLogin,
        click: (menuItem) => { ctx.openAtLogin = menuItem.checked; },
      },
    ];
  }

  function buildTrayMenu() {
    if (!ctx.tray) return;
    const items = [
      ...updateItems(),
      ...chatItems(),
      {
        label: ctx.doNotDisturb ? "Despertar" : "Dormir (No Molestar)",
        click: () => ctx.doNotDisturb ? ctx.disableDoNotDisturb() : ctx.enableDoNotDisturb(),
      },
      { type: "separator" },
      {
        label: "Efectos de Sonido",
        type: "checkbox",
        checked: !ctx.soundMuted,
        click: (menuItem) => { ctx.soundMuted = !menuItem.checked; },
      },
      ...startupItems(),
    ];
    // macOS: Dock and Menu Bar visibility toggles
    if (isMac) {
      items.push(
        { type: "separator" },
        {
          label: "Mostrar en la Barra de Menú",
          type: "checkbox",
          checked: ctx.showTray,
          enabled: ctx.showTray ? ctx.showDock : true,
          click: (menuItem) => { ctx.showTray = menuItem.checked; },
        },
        {
          label: "Mostrar en el Dock",
          type: "checkbox",
          checked: ctx.showDock,
          enabled: ctx.showDock ? ctx.showTray : true,
          click: (menuItem) => { ctx.showDock = menuItem.checked; },
        },
      );
    }
    items.push(
      { type: "separator" },
      {
        label: ctx.petHidden ? "Mostrar Erizo" : "Ocultar Erizo",
        click: () => ctx.togglePetVisibility(),
      },
      { type: "separator" },
      ...versionItems(),
      { label: "Salir", click: () => requestAppQuit() },
    );
    ctx.tray.setContextMenu(Menu.buildFromTemplate(items));
  }

  function rebuildAllMenus() {
    buildTrayMenu();
    buildContextMenu();
  }

  function requestAppQuit() {
    ctx.isQuitting = true;
    app.quit();
  }

  function ensureContextMenuOwner() {
    if (ctx.contextMenuOwner && !ctx.contextMenuOwner.isDestroyed()) return ctx.contextMenuOwner;
    if (!ctx.win || ctx.win.isDestroyed()) return null;

    ctx.contextMenuOwner = new BrowserWindow({
      parent: ctx.win,
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      show: false,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      resizable: false,
      skipTaskbar: true,
      focusable: true,
      closable: false,
      minimizable: false,
      maximizable: false,
      hasShadow: false,
    });

    // Chromium reclaims empty (about:blank) hidden renderers, which defeats
    // the "persistent helper window" design — every right-click ends up
    // re-spawning a renderer process. Load a minimal data: URL so the
    // renderer has a real document and stays alive across menu invocations.
    ctx.contextMenuOwner.loadURL("data:text/html,%3C!doctype%20html%3E");

    // macOS: ensure owner can appear on fullscreen Spaces
    ctx.reapplyMacVisibility();

    ctx.contextMenuOwner.on("close", (event) => {
      if (!ctx.isQuitting) {
        event.preventDefault();
        ctx.contextMenuOwner.hide();
      }
    });

    ctx.contextMenuOwner.on("closed", () => {
      ctx.contextMenuOwner = null;
    });

    return ctx.contextMenuOwner;
  }

  function popupMenuAt(menu) {
    if (ctx.menuOpen) return;
    const owner = ensureContextMenuOwner();
    if (!owner) return;

    const cursor = screen.getCursorScreenPoint();
    owner.setBounds({ x: cursor.x, y: cursor.y, width: 1, height: 1 });
    owner.show();
    keepOutOfTaskbar(owner);
    owner.focus();

    ctx.menuOpen = true;
    menu.popup({
      window: owner,
      callback: () => {
        ctx.menuOpen = false;
        if (owner && !owner.isDestroyed()) owner.hide();
        if (ctx.win && !ctx.win.isDestroyed() && !ctx.petHidden) {
          ctx.win.showInactive();
          keepOutOfTaskbar(ctx.win);
          if (isMac) {
            ctx.reapplyMacVisibility();
          } else if (isWin) {
            ctx.win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
          }
        }
      },
    });
  }

  function buildContextMenu() {
    const template = [
      ...updateItems(),
      ...chatItems(),
      {
        label: ctx.doNotDisturb ? "Despertar" : "Dormir (No Molestar)",
        click: () => ctx.doNotDisturb ? ctx.disableDoNotDisturb() : ctx.enableDoNotDisturb(),
      },
      ...startupItems(),
    ];
    if (isMac) {
      template.push(
        { type: "separator" },
        {
          label: "Mostrar en la Barra de Menú",
          type: "checkbox",
          checked: ctx.showTray,
          enabled: ctx.showTray ? ctx.showDock : true,
          click: (menuItem) => { ctx.showTray = menuItem.checked; },
        },
        {
          label: "Mostrar en el Dock",
          type: "checkbox",
          checked: ctx.showDock,
          enabled: ctx.showDock ? ctx.showTray : true,
          click: (menuItem) => { ctx.showDock = menuItem.checked; },
        },
      );
    }
    template.push(
      { type: "separator" },
      {
        label: ctx.petHidden ? "Mostrar Erizo" : "Ocultar Erizo",
        click: () => ctx.togglePetVisibility(),
      },
      { type: "separator" },
      ...versionItems(),
      { label: "Salir", click: () => requestAppQuit() },
    );
    ctx.contextMenu = Menu.buildFromTemplate(template);
  }

  function showPetContextMenu() {
    if (!ctx.win || ctx.win.isDestroyed()) return;
    buildContextMenu();
    popupMenuAt(ctx.contextMenu);
  }

  return {
    buildContextMenu,
    buildTrayMenu,
    rebuildAllMenus,
    createTray,
    destroyTray,
    getTray: () => ctx.tray,
    applyDockVisibility,
    ensureContextMenuOwner,
    popupMenuAt,
    showPetContextMenu,
    requestAppQuit,
  };
};
