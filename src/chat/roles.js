// src/chat/roles.js — The ids the shared chat keeps on the wire and on disk.
//
// These values come from the app's first version: the server (web/server.js,
// /api/device/*) speaks them and the chats already saved on existing PCs
// contain them, so they can't change. Everything else uses these constants.
// Loaded via require() in main and as a plain <script> in the chat window
// (window.ChatRoles).

(function (root) {
  "use strict";

  const roles = {
    // Desktop protocol: who wrote a message (`de`) and who reacted (the keys
    // of `reacciones`), the device's owner or the partner. PARTNER_ID is also
    // the server's `modo` while the partner answers instead of the pet.
    OWNER_ID: "thalia",
    PARTNER_ID: "pool",
    // The partner's messages in the chat history saved on this PC (`rol`).
    PARTNER_ROLE: "pool",
    // The shared chat's state file in the chat data folder (upload queue,
    // mode, hat, look, names, needs), kept by partner-link.js.
    LINK_FILE: "pool.json",
  };

  if (typeof module === "object" && module.exports) module.exports = roles;
  else root.ChatRoles = roles;
})(typeof window !== "undefined" ? window : globalThis);
