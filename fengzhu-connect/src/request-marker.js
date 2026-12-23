'use strict';

// Each instruction from the phone carries its request id, so the connector
// can match the turn Codex records to the request that sent it (receipts,
// duplicates, queued rows). It used to be a visible "[KH_LINK_REQUEST_ID:…]"
// line, which Codex Desktop showed under every message from the phone. It is
// now written in zero-width characters: Codex Desktop shows nothing, and the
// connector still matches it exactly. The old line is still read and removed.
const EDGE = '⁣';
const DIGITS = ['​', '‌', '‍', '⁠'];
const LEGACY_END_RE = /\n?\n?\[KH_LINK_REQUEST_ID:([0-9a-f-]{36})\]\s*$/i;
const LEGACY_ANY_RE = /\[KH_LINK_REQUEST_ID:([0-9a-f-]{36})\]/i;
const INVISIBLE_RE = /⁣([​‌‍⁠]{64})⁣/;
const INVISIBLE_ALL_RE = /⁣[​‌‍⁠]{64}⁣/g;
// Claude Desktop's editor removes U+200B. Use only the three zero-width
// characters that survive its composer and encode the UUID in base three.
const CLAUDE_DIGITS = ['\u200c', '\u200d', '\u2060'];
const CLAUDE_RE = /\u2063([\u200c\u200d\u2060]{81})\u2063/;
const CLAUDE_ALL_RE = /\u2063[\u200c\u200d\u2060]{81}\u2063/g;
const DAMAGED_CLAUDE_RE = /\u2063[\u200c\u200d\u2060]{1,63}\u2063/g;

function encodeRequestMarker(requestId) {
  const hex = String(requestId || '').replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  let body = '';
  for (const digit of hex) { const value = parseInt(digit, 16); body += DIGITS[value >> 2] + DIGITS[value & 3]; }
  return EDGE + body + EDGE;
}

function encodeClaudeRequestMarker(requestId) {
  const hex = String(requestId || '').replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  const digits = BigInt(`0x${hex}`).toString(3).padStart(81, '0');
  return EDGE + [...digits].map(digit => CLAUDE_DIGITS[Number(digit)]).join('') + EDGE;
}

function decodeBody(body) {
  let hex = '';
  for (let index = 0; index < body.length; index += 2) {
    hex += ((DIGITS.indexOf(body[index]) << 2) | DIGITS.indexOf(body[index + 1])).toString(16);
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The text with the request id appended (invisibly for a UUID; ids of other shapes keep the old line). */
function withRequestMarker(text, requestId) {
  const id = String(requestId || '').trim();
  // An answer to a Codex question is sent exactly as Codex Desktop sends it,
  // so the app can read it as one; its question id already makes it unique.
  if (!id || /^\s*<send_user_message_question_reply>[\s\S]*<\/send_user_message_question_reply>\s*$/.test(String(text || ''))) return String(text || '');
  const marker = encodeRequestMarker(id);
  return marker ? `${String(text || '').trim()}${marker}` : `${String(text || '').trim()}\n\n[KH_LINK_REQUEST_ID:${id}]`;
}

/** The request id a text carries, in either form, or null. */
function requestMarkerId(text) {
  const value = String(text || '');
  const invisible = value.match(INVISIBLE_RE);
  if (invisible) return decodeBody(invisible[1]);
  const claude = value.match(CLAUDE_RE);
  if (claude) {
    let number = 0n;
    for (const digit of claude[1]) number = number * 3n + BigInt(CLAUDE_DIGITS.indexOf(digit));
    if (number >= (1n << 128n)) return null;
    const hex = number.toString(16).padStart(32, '0');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return value.match(LEGACY_ANY_RE)?.[1] || null;
}

function stripRequestMarker(text) {
  return String(text || '').replace(INVISIBLE_ALL_RE, '').replace(CLAUDE_ALL_RE, '').replace(ANSWER_TAG_ALL_RE, '').replace(LEGACY_END_RE, '').trim();
}

// An early local Claude trial used the Codex alphabet; its editor removed
// some digits. The identity is unrecoverable, but the residue must not leak.
function stripClaudeRequestMarker(text) {
  const raw = String(text || '');
  const clean = raw.replace(DAMAGED_CLAUDE_RE, '');
  // Untagged desktop messages can deliberately start or end with whitespace.
  // Leave them untouched; marker handling must not reformat someone else's text.
  return requestMarkerId(raw) ? stripRequestMarker(clean) : clean;
}

// An answer to a Codex async question sent as a plain message after its turn
// ended (Codex Desktop 26.1117 removes the question panel then). The tag
// keeps which question it answers, invisibly, so the history can show it as
// that answer: "<callId>|<index>,<index>" as UTF-8 in base-4 zero-width digits.
const ANSWER_EDGE = '⁢';
const ANSWER_TAG_RE = /⁢([​‌‍⁠]{4,4096})⁢/;
const ANSWER_TAG_ALL_RE = /⁢[​‌‍⁠]{4,4096}⁢/g;

function encodeAnswerTag(callId, indexes) {
  const value = `${callId}|${indexes.join(',')}`;
  if (!callId || /[|s]/.test(callId) || !indexes.length || !indexes.every(Number.isSafeInteger)) return '';
  let body = '';
  for (const byte of Buffer.from(value, 'utf8')) for (let shift = 6; shift >= 0; shift -= 2) body += DIGITS[(byte >> shift) & 3];
  return ANSWER_EDGE + body + ANSWER_EDGE;
}

/** {callId, indexes} of the question a plain-message answer carries, or null. */
function answerTag(text) {
  const match = String(text || '').match(ANSWER_TAG_RE);
  if (!match || match[1].length % 4) return null;
  const bytes = [];
  for (let i = 0; i < match[1].length; i += 4) {
    let byte = 0; for (let j = 0; j < 4; j++) byte = (byte << 2) | DIGITS.indexOf(match[1][i + j]);
    bytes.push(byte);
  }
  const [callId, list] = Buffer.from(bytes).toString('utf8').split('|');
  const indexes = String(list || '').split(',').map(Number);
  return callId && indexes.length && indexes.every(Number.isSafeInteger) ? { callId, indexes } : null;
}

module.exports = { encodeRequestMarker, encodeClaudeRequestMarker, withRequestMarker, requestMarkerId, stripRequestMarker, stripClaudeRequestMarker, encodeAnswerTag, answerTag };
