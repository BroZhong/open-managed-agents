#!/usr/bin/env node
// Regression for a Pi SDK upgrade (Pi 1.10). Run inside the oma-test API Pod with
// node --import tsx; it refuses any other schema. It creates its own tenant, uses one
// temporary API key that it revokes, and only reads its own Sessions.
//
//   kubectl -n oma-test cp deploy/scripts/verify-pi-upgrade.mjs <api-pod>:/tmp/verify-pi-upgrade.mjs
//   kubectl -n oma-test exec <api-pod> -- env VERIFY_SCHEMA=oma_test \
//     OMA_LIVE_BASE_URL=https://agentry-test.welltop.tech/api \
//     node --import tsx /tmp/verify-pi-upgrade.mjs [models...]
//
// Checks: thinking options per official model; a sandboxed Turn per model at its highest
// level (bash, write, read); Gemini 4 Neon at every native level; a multi-Turn replay;
// a Session thinking override; a pi@0.83.0 history continued by the new Runner; a named
// subagent with its own thinking.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const { Pool } = require('/app/server/packages/store/node_modules/pg');
const { PgApiKeyStore } = await import('/app/server/packages/store/src/postgres/api-key-store.ts');
const schema = process.env.VERIFY_SCHEMA;
assert.equal(schema, 'oma_test', 'The Pi upgrade regression runs on oma_test only');
const base = process.env.OMA_LIVE_BASE_URL;
assert.equal(base, 'https://agentry-test.welltop.tech/api');
const pool = new Pool({ host: process.env.PG_HOST, port: Number(process.env.PG_PORT), user: process.env.PG_USER,
  password: process.env.PG_PASSWORD, database: process.env.PG_DATABASE, options: `-c search_path=${schema}`, max: 2 });
const keys = new PgApiKeyStore(pool);
const runId = `pi110-${Date.now()}`;
const evidence = { runId, schema, checks: [], sessions: {} };
const file = `/tmp/${runId}.json`;
const key = await keys.create(runId, 'pi-upgrade-regression');
const headers = { 'x-api-key': key.rawKey, 'content-type': 'application/json' };
const failures = [];
const save = () => writeFile(file, JSON.stringify(evidence, null, 2), { mode: 0o600 });
function check(name, ok, details) {
  evidence.checks.push({ name, ok: !!ok, at: new Date().toISOString(), details });
  console.log(JSON.stringify({ check: name, ok: !!ok, details }));
  if (!ok) failures.push(name);
}
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const r = await fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60000) });
  const t = await r.text();
  if (!r.ok) throw Error(`HTTP ${r.status} ${method} ${path}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : undefined;
}
const delay = ms => new Promise(r => setTimeout(r, ms));
async function events(id) {
  let after = 0; const out = [];
  for (let i = 0; i < 50; i++) {
    const r = await api(`/v1/sessions/${id}/events?after_seq=${after}&limit=1000`);
    out.push(...r.data);
    if (!r.has_more || !r.data.length) return out;
    after = r.data.at(-1).seq;
  }
  throw Error('pagination');
}
const ended = e => ['session.turn_completed', 'session.error', 'session.turn_aborted'].includes(e.type);
/** Send one input and wait until its Turn ends; returns the events after the input. */
async function turn(sessionId, text, ms = 600000) {
  const before = await events(sessionId);
  const from = before.at(-1)?.seq ?? 0;
  const done = before.filter(e => e.type === 'session.turn_completed').length;
  await api(`/v1/sessions/${sessionId}/events`, { events: [{ type: 'user.message', data: { content: [{ type: 'text', text }] } }] });
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await delay(3000);
    const all = await events(sessionId);
    if (all.filter(e => e.type === 'session.turn_completed').length > done) return all.filter(e => e.seq > from);
  }
  throw Error(`Timeout waiting for a Turn of ${sessionId}`);
}
const native = (es, role) => es.filter(e => e.type === 'agent.context_entry' && e.data?.entry?.message?.role === role).map(e => e.data.entry.message);
const text = message => (message?.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
function summary(es) {
  const start = es.find(e => e.type === 'agent.context_start')?.data;
  const assistants = native(es, 'assistant');
  return {
    sdk: [...new Set(es.filter(e => e.type.startsWith('agent.context_')).map(e => e.data?.sdk).filter(Boolean))],
    model: start?.model, thinking: start?.thinking,
    requestLevels: [...new Set(assistants.map(m => m.thinkingLevel).filter(Boolean))],
    tools: native(es, 'toolResult').map(m => `${m.toolName}${m.isError ? '!' : ''}`),
    errors: es.filter(e => e.type === 'session.error').map(e => e.data?.error?.message ?? e.data?.message),
    answer: text(assistants.at(-1)).slice(0, 200),
  };
}
async function agent(name, model, extra = {}) {
  return (await api('/v1/agents', { name: `${runId}-${name}`, model, runtime: 'pi-agent', sandbox: { enabled: true }, mcpServers: [], skills: [],
    system: 'Follow the verification instructions exactly. Use only the tools you are asked to use and report their output verbatim. No web, MCP or delegation unless explicitly asked.', ...extra })).id;
}
async function session(name, agentId) {
  const s = await api('/v1/sessions', { agent: agentId, workspace_name: `${runId}-${name}` });
  evidence.sessions[name] = s.id; await save();
  return s.id;
}

const models = process.argv.slice(2).length ? process.argv.slice(2)
  : ['google/gemini-4-neon', 'deepseek/deepseek-flash', 'openai-codex/gpt-5.6-sol', 'bigmodel/glm-5.3', 'kimi-coding-plan/k3'];
// Phases 4 and 5 need a working text model besides Neon.
const helper = process.env.VERIFY_HELPER_MODEL || 'openai-codex/gpt-5.6-sol';
const task = n => `Use bash to compute ${n}*23 and write only the number to answer.txt, then use the read tool on answer.txt and reply with its content only.`;
try {
  // 1. Thinking options come from the Runner's Pi 1.10 catalog. The API asks a
  //    Runner, which KEDA may still be starting from zero: retry for 3 minutes.
  const options = async model => {
    const end = Date.now() + 180000;
    for (;;) {
      try { return await api(`/v1/model-thinking-options?model=${encodeURIComponent(model)}`); }
      catch (error) { if (!/HTTP 503/.test(error.message) || Date.now() > end) throw error; await delay(5000); }
    }
  };
  for (const model of models) {
    try {
      const o = await options(model);
      check(`thinking options ${model}`, o.choices?.length > 0, { choices: o.choices.map(c => c.value), defaultLevel: o.defaultLevel });
      if (model === 'google/gemini-4-neon') check('Neon offers exactly low/medium/high/xhigh, default xhigh',
        JSON.stringify(o.choices.map(c => c.value)) === '["low","medium","high","xhigh"]' && o.defaultLevel === 'xhigh', o);
    } catch (error) { check(`thinking options ${model}`, false, String(error.message)); }
  }

  // 2. One sandboxed Turn per model at its default (highest) level.
  for (const [i, model] of models.entries()) {
    try {
      const sid = await session(`tools-${i}`, await agent(`tools-${i}`, model));
      const es = await turn(sid, task(17 + i));
      const s = summary(es);
      check(`sandboxed Turn ${model}`, s.errors.length === 0 && s.sdk.join() === 'pi@1.10.0' && s.tools.includes('bash') && s.answer.includes(String((17 + i) * 23)), s);
    } catch (error) { check(`sandboxed Turn ${model}`, false, String(error.message)); }
  }

  // 3. Gemini 4 Neon at every native level through the Session override, in one Session.
  const neon = await agent('neon', 'google/gemini-4-neon');
  const neonSession = await session('neon-levels', neon);
  for (const [i, level] of ['low', 'medium', 'high', 'xhigh'].entries()) {
    try {
      await api(`/v1/sessions/${neonSession}`, { thinking: level });
      const es = await turn(neonSession, `What is ${31 + i}*7? Reply with the number only.`);
      const s = summary(es);
      check(`Neon thinking ${level}`, s.errors.length === 0 && s.thinking === level && s.requestLevels.join() === level && s.answer.includes(String((31 + i) * 7)), s);
    } catch (error) { check(`Neon thinking ${level}`, false, String(error.message)); }
  }
  // The four Turns replay as one conversation: the fifth answer needs the earlier ones.
  try {
    await api(`/v1/sessions/${neonSession}`, { thinking: null });
    const es = await turn(neonSession, 'Add up the four numbers you answered in this conversation so far. Reply with the sum only.');
    const s = summary(es);
    const sum = [31, 32, 33, 34].reduce((a, n) => a + n * 7, 0);
    check('multi-Turn replay keeps earlier answers', s.errors.length === 0 && s.thinking === 'xhigh' && s.answer.includes(String(sum)), { ...s, expected: sum });
  } catch (error) { check('multi-Turn replay keeps earlier answers', false, String(error.message)); }

  // 4. A history written by Pi 0.83 continues on Pi 1.10: rewrite this Session's
  //    native records to the old discriminator, then continue it.
  try {
    const sid = await session('legacy-history', await agent('legacy', helper));
    await turn(sid, task(41));
    const rewritten = await pool.query(`UPDATE events SET data = jsonb_set(data, '{sdk}', '"pi@0.83.0"') WHERE session_id = $1 AND type IN ('agent.context_entry', 'agent.context_start') AND data->>'sdk' = 'pi@1.10.0'`, [sid]);
    const es = await turn(sid, 'Add 9 to the number in answer.txt using bash, overwrite answer.txt with the result, and reply with the new number only.');
    const s = summary(es);
    check('pi@0.83.0 history continues on Pi 1.10', rewritten.rowCount > 0 && s.errors.length === 0 && s.answer.includes(String(41 * 23 + 9)), { rewritten: rewritten.rowCount, ...s });
  } catch (error) { check('pi@0.83.0 history continues on Pi 1.10', false, String(error.message)); }

  // 5. A named subagent runs with its own thinking level.
  try {
    const parent = await agent('parent', helper, {
      system: 'When asked, delegate with the Agent tool exactly as instructed and report the child result verbatim.',
      subagents: [{ name: 'echoer', description: 'Replies with a fixed word.', model: 'google/gemini-4-neon', thinking: 'medium', system: 'Reply with the single word PONG and nothing else.' }],
    });
    const sid = await session('subagent', parent);
    const es = await turn(sid, 'Call the Agent tool once with subagent_type "echoer" and prompt "ping", wait for it, then reply with its result only.');
    const delegations = (await api(`/v1/sessions/${sid}/delegations?limit=10`)).data;
    const d = delegations[0];
    check('named subagent with its own thinking', summary(es).errors.length === 0 && d?.status === 'completed'
      && d?.effectiveConfig?.thinking === 'medium' && d?.effectiveConfig?.model === 'google/gemini-4-neon' && /PONG/.test(summary(es).answer),
      { status: d?.status, effectiveConfig: d?.effectiveConfig, answer: summary(es).answer });
  } catch (error) { check('named subagent with its own thinking', false, String(error.message)); }
} catch (error) {
  failures.push(String(error.message));
  console.error(error);
} finally {
  for (const f of [save, () => keys.revoke(runId, key.apiKey.id), () => pool.end()]) {
    try { await f(); } catch (error) { failures.push(String(error.message)); }
  }
}
console.log(JSON.stringify({ runId, evidence: file, passed: evidence.checks.filter(c => c.ok).length, failed: failures }));
process.exitCode = failures.length ? 1 : 0;
