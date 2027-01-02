// How often an unchanged presence still says "here" (see Connector.publishPresence).
// The callers tick every second, so a late tick must not cost a whole one more.
const PRESENCE_BEAT_MS = 5_000;
const presenceBeatDue = (last, now) => !last || now < last || now - last >= PRESENCE_BEAT_MS - 300;
// Presence is transient. Repeat the current screen snapshot on the next two
// scheduled beats so a missed transition needn't wait a minute for the next full sync.
function noteFullPresence(state, payload, signature) {
  state.presenceSignature = signature;
  state.presenceFullAt = state.presenceBeatAt = Number(payload.sentAt) || Date.now();
  state.screenBeatsLeft = payload.screen?.supported === true ? 2 : 0;
}

function slimPresence(state, { deviceName, connectorId, sentAt, pcLoad, screen }) {
  state.presenceBeatAt = sentAt;
  const beat = { deviceName, connectorId, sentAt, pcLoad };
  if (state.screenBeatsLeft > 0 && screen?.supported === true) {
    beat.screen = screen;
    state.screenBeatsLeft--;
  }
  return beat;
}

module.exports = { PRESENCE_BEAT_MS, presenceBeatDue, noteFullPresence, slimPresence };
