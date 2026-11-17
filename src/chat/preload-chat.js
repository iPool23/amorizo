const { contextBridge, ipcRenderer } = require("electron");

// Bridge for the chat window (src/chat/chat.html). Every call is handled in
// src/chat/chat-window.js; the API key never reaches this renderer except as
// the value whoever uses this PC types into the setup form.
contextBridge.exposeInMainWorld("chatAPI", {
  init: () => ipcRenderer.invoke("chat:init"),
  older: (beforeId) => ipcRenderer.invoke("chat:older", beforeId),
  send: (text) => ipcRenderer.invoke("chat:send", text),
  sendPhoto: (photo) => ipcRenderer.invoke("chat:send-photo", photo),
  photoFull: (id) => ipcRenderer.invoke("chat:photo-full", id),
  react: (id, emoji) => ipcRenderer.invoke("chat:react", id, emoji),
  retry: () => ipcRenderer.invoke("chat:retry"),
  setApiKey: (key) => ipcRenderer.invoke("chat:set-api-key", key),
  memories: () => ipcRenderer.invoke("chat:memories"),
  deleteMemory: (numero) => ipcRenderer.invoke("chat:delete-memory", numero),
  typing: () => ipcRenderer.send("chat:typing"),
  close: () => ipcRenderer.send("chat:close"),
  markPartnerRead: () => ipcRenderer.send("partner:read"),
  onEvent: (cb) => ipcRenderer.on("chat:event", (_, event) => cb(event)),
  onSide: (cb) => ipcRenderer.on("chat:side", (_, side) => cb(side)),
  onShowSetup: (cb) => ipcRenderer.on("chat:show-setup", () => cb()),
  onLook: (cb) => ipcRenderer.on("chat:look", (_, look) => cb(look)),
});
