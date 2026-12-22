// End-to-end test with a fake Telegram API.  Run: node bot/test.mjs
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOKEN = '111:test', MOCK = 4101, BOT = 4102;
const calls = []; let updates = [];
const mock = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const method = req.url.split('/').pop(), p = raw ? JSON.parse(raw) : {};
  calls.push({ method, p });
  let result = true;
  if (method === 'sendMessage') result = { message_id: 100 + calls.length };
  if (method === 'getUpdates') { await new Promise(r => setTimeout(r, 100)); result = updates; updates = []; }
  res.end(JSON.stringify({ ok: true, result }));
}).listen(MOCK);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sahla-'));
const bot = spawn('node', ['bot/server.js'], { env: { ...process.env, BOT_TOKEN: TOKEN, GROUP_CHAT_ID: '-100', STAFF_IDS: '7', PORT: BOT, TG_API: `http://localhost:${MOCK}`, DB_FILE: path.join(dir, 'd.json') }, stdio: 'inherit' });
await new Promise(r => setTimeout(r, 600));

const sign = (user, ageSec = 0) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000) - ageSec), user: JSON.stringify(user) });
  const dcs = [...p.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${k}=${v}`).join('\n');
  const sec = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  p.set('hash', crypto.createHmac('sha256', sec).update(dcs).digest('hex'));
  return p.toString();
};
const post = async (url, body) => { const r = await fetch(`http://localhost:${BOT}${url}`, { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()]; };
const alice = { id: 42, first_name: 'Alice' };
const order = (pay, cid, extra = {}) => ({ cid, rid: 'r1', rname: 'Pizzeria <b>', pay, addr: 'Cité 500, bât 12', phone: '0555 12 34 56', lines: [{ name: 'Pizza', price: 700, q: 2 }], ...extra });
const tap = async (id, action, from = 7) => { updates.push({ update_id: calls.length + 1, callback_query: { id: 'q', from: { id: from }, data: `o:${id}:${action}` } }); await new Promise(r => setTimeout(r, 400)); };
const last = m => calls.filter(c => c.method === m).at(-1)?.p;

try {
  // auth
  assert.equal((await post('/order', { initData: 'hash=bad', order: order('card', 'a') }))[0], 401);
  assert.equal((await post('/order', { initData: sign(alice, 90000), order: order('card', 'a') }))[0], 401, 'stale initData');
  // validation
  assert.equal((await post('/order', { initData: sign(alice), order: order('card', 'a', { lines: [{ name: 'x', price: -5, q: 1 }] }) }))[0], 400);
  // cash refused for a new customer
  let [s, b] = await post('/order', { initData: sign(alice), order: order('cash', 'c0') });
  assert.equal([s, b.error].join(), '403,cash_not_allowed');
  // card order -> group
  [s, b] = await post('/order', { initData: sign(alice), order: order('card', 'c1') });
  assert.equal(s, 200); assert.equal(b.sid, 'S001'); assert.equal(b.status, 'awaiting');
  assert.match(last('sendMessage').text, /Total 1 550 DA/);
  assert.match(last('sendMessage').text, /Pizzeria &lt;b&gt;/, 'HTML escaped');
  // retry is idempotent
  assert.equal((await post('/order', { initData: sign(alice), order: order('card', 'c1') }))[1].sid, 'S001');
  // client claim pings group
  await post('/claim', { initData: sign(alice), sid: 'S001' });
  assert.match(last('sendMessage').text, /dit avoir payé S001/);
  // non-staff cannot press
  await tap('S001', 'paid', 99);
  assert.equal((await post('/status', { initData: sign(alice) }))[1].orders[0].status, 'awaiting');
  // full flow by staff, with stale tap ignored
  for (const a of ['paid', 'accepted', 'ready', 'picked']) await tap('S001', a);
  await tap('S001', 'paid');
  assert.equal((await post('/status', { initData: sign(alice) }))[1].orders[0].status, 'picked');
  await tap('S001', 'delivered');
  assert.match(last('sendMessage').text, /Bon appétit/);
  assert.equal(last('sendMessage').chat_id, 42, 'customer notified');
  // now cash is allowed, but not above the limit
  [s, b] = await post('/order', { initData: sign(alice), order: order('cash', 'c2') });
  assert.equal([s, b.status, b.ref.length].join(), '200,cash,7');
  assert.equal((await post('/order', { initData: sign(alice), order: order('cash', 'c3', { lines: [{ name: 'Gros', price: 3100, q: 1 }] }) }))[0], 403);
  // no-show blocks cash, also for the same phone from another account
  for (const a of ['accepted', 'ready', 'picked', 'noshow']) await tap('S002', a);
  assert.equal((await post('/order', { initData: sign(alice), order: order('cash', 'c4') }))[0], 403);
  const bob = { id: 43, first_name: 'Bob' };
  await post('/order', { initData: sign(bob), order: order('card', 'b1', { phone: '+213555123456' }) });
  for (const a of ['paid', 'accepted', 'ready', 'picked', 'delivered']) await tap('S003', a);
  assert.equal((await post('/order', { initData: sign(bob), order: order('cash', 'b2', { phone: '0555123456' }) }))[0], 403, 'blocked phone');
  console.log('all tests passed');
} catch (e) { console.error(e); process.exitCode = 1; }
bot.kill(); mock.close(); fs.rmSync(dir, { recursive: true });
