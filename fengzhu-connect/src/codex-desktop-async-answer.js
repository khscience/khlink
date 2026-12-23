'use strict';

// Native async question replies are ordinary user messages with a structured
// envelope, but putting that envelope in Desktop's rich-text composer makes
// it Markdown-escaped. The native question control sends it unescaped.
const fs = require('node:fs');
const { CodexQuestionTracker, isCodexQuestionReply } = require('./codex-questions');
const MAX_REPLY_BYTES = 16 * 1024 * 1024;

// Desktop renders simple inline code spans as their text, without delimiters.
function displayedQuestion(title) {
  return title.replace(/(?<![\\`])`([^`\r\n]+)`(?!`)/g, '$1');
}

function parseAsyncAnswers(text, allowOmitted = false) {
  const value = String(text || '').trim();
  if (!isCodexQuestionReply(value)) return null;
  const json = value.slice('<send_user_message_question_reply>'.length, -'</send_user_message_question_reply>'.length).trim();
  const rows = JSON.parse(json);
  if (rows.length < 1 || rows.length > 8) return null;
  const replies = [];
  for (const row of rows) {
    let id; try { id = JSON.parse(row.questionItemId); } catch { return null; }
    if (!Array.isArray(id) || id.length !== 3 || id[0] !== 'request_user_input_async' ||
        typeof id[1] !== 'string' || !id[1] || !Number.isSafeInteger(id[2]) || (allowOmitted ? id[2] < 0 || id[2] <= (replies.at(-1)?.index ?? -1) : id[2] !== replies.length) ||
        !row.question.trim() || row.answer.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(row.answer) ||
        (replies.length && replies[0].callId !== id[1])) return null;
    replies.push({ ...(allowOmitted ? { index: id[2] } : {}), questionId: row.questionItemId, callId: id[1], question: row.question, value: row.answer.trim() });
  }
  return replies;
}

function parseAsyncAnswer(text) { const replies = parseAsyncAnswers(text); return replies?.length === 1 ? replies[0] : null; }

// The entire original group must remain live: never skip or partially submit.
function pendingAsyncCall(replies, evidence) {
  if (!Array.isArray(replies) || !replies.length || !evidence?.turnStartMarker) return null;
  const events = evidence.questionEvents || [];
  let completedEnd;
  if (evidence.status === 'completed') {
    // Desktop keeps the last turn's native async panel after task_complete.
    // Ignore only that normal completion for submission, never an older
    // boundary, a cancellation, or a real answer that followed it.
    const start = events.findLast(event => event.type === 'start');
    completedEnd = events.findLast(event => event.type === 'end');
    if (!start?.turnId || completedEnd?.turnId !== start.turnId || evidence.statusTurnId !== start.turnId ||
        completedEnd.at !== evidence.statusMarker?.at || completedEnd.at < start.at ||
        completedEnd.at < evidence.turnStartMarker.at) return null;
  } else if (evidence.status !== 'running') return null;
  const tracker = new CodexQuestionTracker();
  for (const event of events) if (event !== completedEnd) tracker.apply('desktop', event);
  const callId = replies[0].callId;
  const originalAsk = events.findLast(event => event.type === 'ask' && event.callId === callId);
  if (!originalAsk || originalAsk.questions.length !== replies.length) return null;
  if (completedEnd && (originalAsk.at > completedEnd.at || originalAsk.at < evidence.turnStartMarker.at)) return null;
  const questions = tracker.snapshot('desktop', { running: true })?.questions || [];
  const sameCall = questions.filter(q => {
    try { const id = JSON.parse(q.id); return Array.isArray(id) && id[0] === 'request_user_input_async' && id[1] === callId; }
    catch { return false; }
  });
  if (sameCall.length !== replies.length || replies.some((r, i) =>
    originalAsk.questions[i].id !== r.questionId || sameCall[i].id !== r.questionId ||
    sameCall[i].question !== r.question)) return null;
  return { questions, sameCall, turnId: events.findLast(e => e.type === 'start')?.turnId };
}

function prepareAsyncAnswers(replies, evidence, allowSkip = false) {
  const pending = pendingAsyncCall(replies, evidence);
  if (!pending) return null;
  const { questions, sameCall } = pending;
  // The accessible Desktop panel exposes its text and choices, not the call
  // ID. Two live calls with the same heading cannot be distinguished safely,
  // even if the phone has their distinct IDs.
  // A later page with the same heading and choices is indistinguishable from
  // the previous page before Desktop finishes its asynchronous transition.
  const identities = sameCall.map(q => JSON.stringify([displayedQuestion(q.question), q.options]));
  if (new Set(identities).size !== identities.length) return null;
  const prepared = [];
  for (let i = 0; i < replies.length; i++) {
    const reply = replies[i], question = sameCall[i];
    if (questions.some(q => displayedQuestion(q.question) === displayedQuestion(reply.question) && !sameCall.includes(q))) return null;
    const options = question.options || [];
    if ((!allowSkip && options.length < 2) || options.length > 8 ||
        options.some(label => typeof label !== 'string' || !label.trim() || label.length > 512) || new Set(options).size !== options.length) return null;
    prepared.push({ question: { id: question.id, question: question.question, options: options.map(label => ({ label })) },
      answer: { questionId: reply.questionId, value: reply.value, custom: !options.includes(reply.value), ...(allowSkip && reply.skip ? { skip: true } : {}) } });
  }
  return prepared.length === 1 ? prepared[0] : { questions: prepared.map(p => p.question), answers: prepared.map(p => p.answer) };
}

function prepareAsyncAnswer(reply, evidence) { return reply ? prepareAsyncAnswers([reply], evidence) : null; }

// Look only at complete records written after the native action began. A
// Markdown-escaped message does not prove Desktop recognized the question.
function nativeAsyncAnswerAfter(file, offset, expected) {
  return Boolean(nativeAsyncAnswerReceipt(file, offset, expected));
}

function recordedAsyncAnswers(record) {
  const p = record?.payload;
  if (!(record?.type === 'event_msg' && p?.type === 'user_message' ||
      record?.type === 'response_item' && p?.type === 'message' && p.role === 'user')) return null;
  const text = p.message ?? p.text ?? (Array.isArray(p.content) ? p.content.map(part => part?.text || '').join('\n') : p.content);
  return parseAsyncAnswers(text, true);
}

function nativeAsyncAnswerReceipt(file, offset, expected) {
  if (!file || !Number.isSafeInteger(offset) || offset < 0 || !expected) return false;
  const expectedReplies = Array.isArray(expected) ? expected : [expected];
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < offset || size - offset > MAX_REPLY_BYTES) return false;
    let start = offset;
    if (start > 0) {
      const previous = Buffer.alloc(1); fs.readSync(fd, previous, 0, 1, start - 1);
      if (previous[0] !== 0x0a) {
        const probe = Buffer.alloc(size - start); const count = fs.readSync(fd, probe, 0, probe.length, start);
        const newline = probe.subarray(0, count).indexOf(0x0a);
        if (newline < 0) return false;
        start += newline + 1;
      }
    }
    const buffer = Buffer.alloc(size - start); const count = fs.readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, count).toString('utf8');
    const lines = text.split('\n'); if (!text.endsWith('\n')) lines.pop();
    for (const line of lines) {
      let record; try { record = JSON.parse(line); } catch { continue; }
      const replies = recordedAsyncAnswers(record);
      if (replies && replies.length === expectedReplies.length && replies.every((row, i) =>
          row.questionId === expectedReplies[i].questionId && row.question === expectedReplies[i].question && row.value === expectedReplies[i].value)) return { at: Date.parse(record.timestamp) || null };
    }
  } catch { return false; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return false;
}

module.exports = { displayedQuestion, parseAsyncAnswer, parseAsyncAnswers, recordedAsyncAnswers, pendingAsyncCall, prepareAsyncAnswer, prepareAsyncAnswers, nativeAsyncAnswerAfter, nativeAsyncAnswerReceipt };
