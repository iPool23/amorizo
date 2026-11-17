"use strict";

// src/chat/pet-needs.js — Tells her when the shared pet needs something.
//
// The desktop pet and the web/phone pet are the same one (web/server.js keeps
// his meters). When the server says he got hungry, dirty, sleepy, bored or
// sick, the desktop pet shows it (src/pixel-renderer.js) and this sends one
// Windows notification per new need — like the phone's push. A need is told
// once until it's over (the same thresholds as the server's petAlerts), and
// the "already told" marks live in partner-link.js's state file so a restart
// doesn't repeat them.

// [key, starts, is over, what he has]
const RULES = [
  ["enfermo", (e) => e.enfermo, (e) => !e.enfermo, "está enfermito"],
  ["hambre", (e) => e.comida < 25, (e) => e.comida > 50, "tiene hambre"],
  ["sucio", (e) => e.limpieza < 20, (e) => e.limpieza > 50, "está sucio"],
  ["sueno", (e) => !e.dormido && e.energia < 20, (e) => e.dormido || e.energia > 40, "tiene sueño"],
  ["aburrido", (e) => e.alegria < 20, (e) => e.alegria > 50, "está aburrido"],
];

// What to do about each one (the body of a single-need notification).
const ASKS = {
  enfermo: "Necesita su medicina 💊",
  hambre: "¿Le das algo de comer? 🍎",
  sucio: "Necesita un bañito 🛁",
  sueno: "Apágale la luz para que duerma 🌙",
  aburrido: "Juega con él un ratito 🎮",
};

const SPECIES_EMOJI = { erizo: "🦔", perro: "🐶", gato: "🐱", conejo: "🐰", vaca: "🐮", jirafa: "🦒" };

function petEmoji(look) {
  return (look && SPECIES_EMOJI[look.especie]) || "🦔";
}

// "tiene hambre, está sucio y tiene sueño"
function joinSpanish(parts) {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`;
}

// The notification for the needs that just started (null: none).
function needsNotice(keys, { name = "Ericito", look = null } = {}) {
  const rules = RULES.filter(([key]) => keys.includes(key));
  if (!rules.length) return null;
  const emoji = petEmoji(look);
  if (rules.length === 1) {
    const [key, , , what] = rules[0];
    return { title: key === "enfermo" ? `🤒 ${name} se enfermó` : `${emoji} ${name} ${what}`, body: ASKS[key] };
  }
  return { title: `${emoji} ${name} te necesita`, body: `${capital(joinSpanish(rules.map((r) => r[3])))}. ¿Lo cuidas un ratito? 💛` };
}

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// estado → the needs that start now (marked as told) and the ones that ended
// (unmarked). `canTell`: false while she asked not to be bothered — nothing
// is marked then, so she hears it later.
function updateNeeds(estado, avisos, { canTell = true } = {}) {
  const next = { ...avisos };
  const started = [];
  if (!estado) return { avisos: next, started };
  for (const [key, on, off] of RULES) {
    if (on(estado) && !next[key]) {
      if (!canTell) continue;
      next[key] = true;
      started.push(key);
    } else if (off(estado) && next[key]) {
      delete next[key];
    }
  }
  return { avisos: next, started };
}

module.exports = { updateNeeds, needsNotice, petEmoji, RULES };
