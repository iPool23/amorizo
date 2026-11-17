"use strict";

const SLEEP_SEQUENCE = new Set(["yawning", "dozing", "collapsing", "sleeping", "waking"]);

const STATE_PRIORITY = Object.freeze({
  idle: 1,
  sleeping: 0,
});

const ONESHOT_STATES = new Set([]);

function getStatePriority(state, statePriority = STATE_PRIORITY) {
  return (statePriority && statePriority[state]) || 0;
}

module.exports = {
  SLEEP_SEQUENCE,
  STATE_PRIORITY,
  ONESHOT_STATES,
  getStatePriority,
};
