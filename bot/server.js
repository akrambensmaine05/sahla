// Sahla bot: receives orders from the Mini App, posts them to a Telegram group,
// lets staff move them forward with buttons, and tells the customer in DM.
// No dependencies. Node 20+.  Run: node --env-file=.env server.js
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';

const E = process.env;
const TOKEN = E.BOT_TOKEN;
if (!TOKEN) { console.error('BOT_TOKEN missing (see .env.example)'); process.exit(1); }
const GROUP = E.GROUP_CHAT_ID || '';
const PORT = Number(E.PORT || 3000);
const ORIGIN = E.ALLOWED_ORIGIN || 'https://akrambensmaine05.github.io';
const MINI_APP_URL = E.MINI_APP_URL || 'https://akrambensmaine05.github.io/sahla/';
const STAFF = (E.STAFF_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
const TG = (E.TG_API || 'https://api.telegram.org') + '/bot' + TOKEN;
const DB_FILE = E.DB_FILE || './data.json';

const FEE_PRE = 150, FEE_CASH = 250, CASH_LIMIT = 3000, MAX_PENDING = 3;

// ---------- storage: one JSON file, fine for 15 restaurants ----------
let db = { seq: 0, orders: {}, users: {}, blockedPhones: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch {}
const save = () => { fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DB_FILE + '.tmp', DB_FILE); };

// ---------- Telegram API ----------
async function tg(method, params = {}) {
  const r = await fetch(`${TG}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`${method}: ${j.description || r.status}`);
  return j.result;
}
const safe = (p) => p.catch(e => console.error(e.message));

// Check that initData really comes from Telegram for this bot (HMAC), and is recent.
function verifyInitData(initData) {
  if (typeof initData !== 'string' || initData.length > 4096) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash'); p.delete('hash');
  if (!hash) return null;
  const dcs = [...p.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  const good = crypto.createHmac('sha256', secret).update(dcs).digest();
  let given; try { given = Buffer.from(hash, 'hex'); } catch { return null; }
  if (given.length !== good.length || !crypto.timingSafeEqual(given, good)) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date')) > 86400) return null;
  try { const u = JSON.parse(p.get('user')); return u && u.id ? u : null; } catch { return null; }
}

// ---------- order text and buttons ----------
const da = n => n.toLocaleString('fr-FR').replace(/ | /g, ' ') + ' DA';
const h = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const STATUS = {
  awaiting: '⏳ En attente de paiement', paid: '✅ Payé', cash: '💵 Espèces (client autorisé)',
  accepted: '👨‍🍳 En préparation', ready: '🍽 Prête, attend le livreur', picked: '🛵 En livraison',
  delivered: '📦 Livrée', noshow: '🚫 Client absent', cancelled: '❌ Annulée',
};
// status -> allowed next actions [action, button label, new status]
const NEXT = {
  awaiting: [['paid', '✅ Paiement reçu', 'paid'], ['cancel', '❌ Annuler', 'cancelled']],
  paid: [['accepted', '👨‍🍳 Accepté', 'accepted']],
  cash: [['accepted', '👨‍🍳 Accepté', 'accepted'], ['cancel', '❌ Annuler', 'cancelled']],
  accepted: [['ready', '🍽 Prête', 'ready']],
  ready: [['picked', '🛵 Récupérée', 'picked']],
  picked: [['delivered', '📦 Livrée', 'delivered'], ['noshow', '🚫 Client absent', 'noshow']],
};
const CUSTOMER_MSG = {
  paid: 'Paiement reçu. Votre commande part au restaurant.',
  accepted: 'Le restaurant prépare votre commande.',
  ready: 'Votre commande est prête, le livreur arrive la chercher.',
  picked: 'Votre livreur est en route.',
  delivered: 'Livrée. Bon appétit !',
  noshow: 'Livreur arrivé, client absent. Les paiements en espèces sont désormais bloqués pour ce numéro.',
  cancelled: 'Votre commande a été annulée.',
};
function orderText(o) {
  const payLine = o.pay === 'card' ? '💳 Carte (Chargily)' : o.pay === 'transfer' ? `🏦 Virement, référence <b>${o.ref}</b>` : `💵 Espèces : le livreur encaisse <b>${da(o.total)}</b>`;
  return `<b>Commande ${o.id}</b> · ${h(o.rname)}\n` +
    o.lines.map(l => `${l.q} × ${h(l.name)} — ${da(l.q * l.price)}`).join('\n') +
    `\nLivraison ${da(o.fee)} · <b>Total ${da(o.total)}</b>\n${payLine}\n` +
    `📍 ${h(o.addr)}\n📞 ${h(o.phone)}\n👤 ${h(o.customer)}\n\n<b>${STATUS[o.status]}</b>`;
}
const keyboard = o => ({ inline_keyboard: [(NEXT[o.status] || []).map(([a, label]) => ({ text: label, callback_data: `o:${o.id}:${a}` }))].filter(r => r.length) });
const refresh = o => safe(tg('editMessageText', { chat_id: GROUP, message_id: o.msgId, text: orderText(o), parse_mode: 'HTML', reply_markup: keyboard(o) }));

// ---------- order creation ----------
const normPhone = p => String(p).replace(/\D/g, '').replace(/^213/, '0');
const isInt = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
const str = (s, lo, hi) => typeof s === 'string' && s.trim().length >= lo && s.length <= hi;
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

async function createOrder(user, b) {
  if (!GROUP) throw new HttpError(503, 'group_not_configured');
  if (!b || !str(b.cid, 1, 40) || !str(b.rid, 1, 20) || !str(b.rname, 1, 60) || !['card', 'transfer', 'cash'].includes(b.pay)
    || !str(b.addr, 4, 200) || !str(b.phone, 9, 20) || !Array.isArray(b.lines) || !b.lines.length || b.lines.length > 30
    || b.lines.some(l => !l || !str(l.name, 1, 80) || !isInt(l.price, 0, 20000) || !isInt(l.q, 1, 50)))
    throw new HttpError(400, 'bad_order');
  const dup = Object.values(db.orders).find(o => o.uid === user.id && o.cid === b.cid);
  if (dup) return dup;                                        // retry of the same order
  const phone = normPhone(b.phone);
  if (phone.length < 9) throw new HttpError(400, 'bad_phone');
  const sub = b.lines.reduce((a, l) => a + l.q * l.price, 0);
  const u = db.users[user.id] ||= { prepaid: 0, blocked: false };
  if (b.pay === 'cash' && (u.blocked || db.blockedPhones[phone] || u.prepaid < 1 || sub > CASH_LIMIT))
    throw new HttpError(403, 'cash_not_allowed');             // the core rule, enforced server-side
  if (Object.values(db.orders).filter(o => o.uid === user.id && o.status === 'awaiting').length >= MAX_PENDING)
    throw new HttpError(429, 'too_many_pending');
  const fee = b.pay === 'cash' ? FEE_CASH : FEE_PRE;
  const id = 'S' + String(++db.seq).padStart(3, '0');
  const o = {
    id, cid: b.cid, uid: user.id, rid: b.rid, rname: b.rname.trim(), lines: b.lines.map(l => ({ name: l.name, price: l.price, q: l.q })),
    sub, fee, total: sub + fee, pay: b.pay, addr: b.addr.trim(), phone: b.phone.trim(), phoneN: phone,
    customer: [user.first_name, user.last_name].filter(Boolean).join(' ') + (user.username ? ` (@${user.username})` : ''),
    ref: 'SH-' + crypto.randomInt(1000, 10000), status: b.pay === 'cash' ? 'cash' : 'awaiting', at: Date.now(),
  };
  const m = await tg('sendMessage', { chat_id: GROUP, text: orderText(o), parse_mode: 'HTML', reply_markup: keyboard(o) });
  o.msgId = m.message_id;
  db.orders[id] = o; save();
  return o;
}

// ---------- status changes (button taps in the group) ----------
async function onCallback(q) {
  const [, id, action] = (q.data || '').split(':');
  const o = db.orders[id];
  if (STAFF.length && !STAFF.includes(String(q.from.id))) return safe(tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Réservé à l’équipe.', show_alert: true }));
  const step = o && (NEXT[o.status] || []).find(s => s[0] === action);
  if (!step) return safe(tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Déjà traité.' }));
  o.status = step[2];
  const u = db.users[o.uid] ||= { prepaid: 0, blocked: false };
  if (o.status === 'delivered' && o.pay !== 'cash') u.prepaid++;   // trust is earned by a delivered prepaid order
  if (o.status === 'noshow') { u.blocked = true; db.blockedPhones[o.phoneN] = true; }
  save();
  await Promise.all([
    safe(tg('answerCallbackQuery', { callback_query_id: q.id })),
    refresh(o),
    CUSTOMER_MSG[o.status] && safe(tg('sendMessage', { chat_id: o.uid, text: `Commande ${o.id} : ${CUSTOMER_MSG[o.status]}` })),
  ]);
}

async function onMessage(m) {
  const t = (m.text || '').split(/[@\s]/)[0];
  if (t === '/id') return safe(tg('sendMessage', { chat_id: m.chat.id, text: `chat_id: ${m.chat.id}\nvotre user_id: ${m.from.id}` }));
  if (t === '/start' && m.chat.type === 'private')
    return safe(tg('sendMessage', { chat_id: m.chat.id, text: 'Salam ! Commandez ici 👇', reply_markup: { inline_keyboard: [[{ text: '🍕 Commander', web_app: { url: MINI_APP_URL } }]] } }));
}

async function poll() {
  await safe(tg('deleteWebhook'));
  let offset = 0;
  for (;;) {
    try {
      const ups = await tg('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] });
      for (const u of ups) {
        offset = u.update_id + 1;
        try { if (u.callback_query) await onCallback(u.callback_query); else if (u.message) await onMessage(u.message); }
        catch (e) { console.error('update', u.update_id, e); }
      }
    } catch (e) { console.error(e.message); await new Promise(r => setTimeout(r, 3000)); }
  }
}

// ---------- HTTP API for the Mini App ----------
const send = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const server = http.createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', ORIGIN);
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-allow-methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.method === 'GET' && req.url === '/') return send(res, 200, { ok: true });
  if (req.method !== 'POST') return send(res, 404, { error: 'not_found' });
  try {
    let raw = '';
    for await (const c of req) { raw += c; if (raw.length > 20000) throw new HttpError(413, 'too_big'); }
    let b; try { b = JSON.parse(raw); } catch { throw new HttpError(400, 'bad_json'); }
    const user = verifyInitData(b.initData);
    if (!user) throw new HttpError(401, 'bad_init_data');

    if (req.url === '/order') {
      const o = await createOrder(user, b.order);
      return send(res, 200, { sid: o.id, ref: o.ref, status: o.status });
    }
    if (req.url === '/status') {                       // the Mini App polls this to follow its orders
      const mine = Object.values(db.orders).filter(o => o.uid === user.id).sort((a, c) => c.at - a.at).slice(0, 20);
      return send(res, 200, { orders: mine.map(o => ({ sid: o.id, status: o.status })) });
    }
    if (req.url === '/claim') {                        // customer taps "J'ai payé": ping the group
      const o = db.orders[b.sid];
      if (!o || o.uid !== user.id || o.status !== 'awaiting') throw new HttpError(404, 'not_found');
      if (!o.claimed) { o.claimed = true; save(); await safe(tg('sendMessage', { chat_id: GROUP, reply_to_message_id: o.msgId, text: `💬 Le client dit avoir payé ${o.id} (${o.pay === 'transfer' ? 'réf ' + o.ref : 'carte'}, ${da(o.total)}). À vérifier.` })); }
      return send(res, 200, { ok: true });
    }
    throw new HttpError(404, 'not_found');
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    send(res, e.code || 500, { error: e instanceof HttpError ? e.message : 'server_error' });
  }
});

server.listen(PORT, () => console.log(`Sahla bot on :${PORT}  group=${GROUP || '(not set: send /id in the group)'}  staff=${STAFF.join(',') || '(anyone in group)'}`));
poll();
