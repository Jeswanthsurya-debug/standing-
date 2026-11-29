import 'dotenv/config';
import express from 'express';
import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const PROD = process.env.NODE_ENV === 'production';
const SECRET = process.env.SESSION_SECRET || (PROD ? '' : 'dev-only-secret');
if (!SECRET) throw new Error('Set SESSION_SECRET in production.');

const GID = /\.apps\.googleusercontent\.com$/.test(process.env.GOOGLE_CLIENT_ID || '') ? process.env.GOOGLE_CLIENT_ID : '';
const OTP_TTL = 10 * 60e3, MAX_TRIES = 5, SESSION_TTL = 7 * 864e5;
const hmac = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ---------- tiny JSON store (swap for a real DB later) ----------
const dbFile = path.join(dir, 'data', 'db.json');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = fs.existsSync(dbFile) ? JSON.parse(fs.readFileSync(dbFile, 'utf8')) : { users: {} };
const save = () => { const t = dbFile + '.tmp'; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, dbFile); }; // atomic write: no half-saved data

// Storage: Firestore (permanent, works from any device) or a local file (dev only)
let store;
if (process.env.USE_FIRESTORE === 'true') {
  const { Firestore } = await import('@google-cloud/firestore');
  const fsdb = new Firestore();
  store = {
    kind: 'Firestore',
    getUser: async (e) => (await fsdb.collection('users').doc(e).get()).data() || null,
    saveUser: (e, d) => fsdb.collection('users').doc(e).set(d, { merge: true }),
    addFeedback: (f) => fsdb.collection('feedback').add(f),
    listFeedback: async () => (await fsdb.collection('feedback').orderBy('at', 'desc').limit(200).get()).docs.map((d) => d.data()),
  };
} else {
  store = {
    kind: 'local file',
    getUser: async (e) => db.users[e] || null,
    saveUser: async (e, d) => { db.users[e] = { ...(db.users[e] || {}), ...d }; save(); },
    addFeedback: async (f) => { (db.feedback ||= []).push(f); save(); },
    listFeedback: async () => [...(db.feedback || [])].reverse().slice(0, 200),
  };
}

// ---------- email ----------
const mailer = process.env.SMTP_HOST && process.env.SMTP_USER && !/^you@gmail\.com$/.test(process.env.SMTP_USER) ? nodemailer.createTransport({
  host: process.env.SMTP_HOST, port: +process.env.SMTP_PORT || 465,
  secure: (+process.env.SMTP_PORT || 465) === 465,
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
}) : null;

async function sendCode(email, code) {
  if (process.env.RESEND_API_KEY) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.MAIL_FROM || 'Standing <onboarding@resend.dev>', to: [email],
        subject: `${code} is your Standing code`,
        html: `<div style="font-family:-apple-system,Segoe UI,sans-serif;max-width:420px;margin:auto;padding:32px;color:#0e1512"><p style="font-size:15px;margin:0 0 20px">Your sign-in code</p><p style="font-size:40px;letter-spacing:10px;font-weight:600;margin:0 0 20px">${code}</p><p style="font-size:13px;color:#5b6761;margin:0">Expires in 10 minutes. If you didn't ask for it, ignore this email.</p></div>`,
      }),
    });
    if (!r.ok) throw new Error('Resend ' + r.status + ': ' + (await r.text()));
    return;
  }
  if (!mailer) { console.log(`\n  [dev] sign-in code for ${email}: ${code}\n`); return; }
  await mailer.sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER, to: email,
    subject: `${code} is your Standing code`,
    text: `Your Standing sign-in code is ${code}. It expires in 10 minutes. If you didn't ask for it, ignore this email.`,
    html: `<div style="font-family:-apple-system,Segoe UI,sans-serif;max-width:420px;margin:auto;padding:32px;color:#0e1512">
      <p style="font-size:15px;margin:0 0 20px">Your sign-in code</p>
      <p style="font-size:40px;letter-spacing:10px;font-weight:600;margin:0 0 20px">${code}</p>
      <p style="font-size:13px;color:#5b6761;margin:0">Expires in 10 minutes. If you didn't ask for it, ignore this email.</p></div>`,
  });
}

const emailOn = Boolean(process.env.RESEND_API_KEY || mailer);
async function notifySignIn(email, name) {
  if (!emailOn) return;
  const when = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const subject = 'New sign-in to Standing';
  const text = `Hi ${name || ''}, your Google account ${email} just signed in to Standing on ${when} IST. If this wasn't you, you can ignore this email, since only you can sign in with your Google account.`;
  const html = `<div style="font-family:-apple-system,Segoe UI,sans-serif;max-width:420px;margin:auto;padding:32px;color:#0e1512"><p style="font-size:18px;font-weight:600;margin:0 0 12px">You signed in to Standing</p><p style="font-size:14px;margin:0 0 8px">${email}</p><p style="font-size:13px;color:#5b6761;margin:0">${when} IST. If this wasn't you, you can ignore this email.</p></div>`;
  try {
    if (process.env.RESEND_API_KEY) {
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: process.env.MAIL_FROM || 'Standing <onboarding@resend.dev>', to: [email], subject, html, text }) });
      if (!r.ok) throw new Error('Resend ' + r.status);
    } else await mailer.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: email, subject, text, html });
  } catch (e) { console.error('Notice email failed:', e.message); }
}

// ---------- limits ----------
const hits = new Map();
function limited(key, max, ms) {
  const now = Date.now(), list = (hits.get(key) || []).filter((t) => now - t < ms);
  list.push(now); hits.set(key, list); return list.length > max;
}

// ---------- sessions (signed, httpOnly cookie) ----------
function setSession(res, email) {
  const body = Buffer.from(JSON.stringify({ e: email, x: Date.now() + SESSION_TTL })).toString('base64url');
  res.cookie = `s=${body}.${hmac(body)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL / 1000}${PROD ? '; Secure' : ''}`;
  res.setHeader('Set-Cookie', res.cookie);
}
function sessionEmail(req) {
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith('s='));
  if (!raw) return null;
  const [body, sig] = raw.slice(2).split('.');
  if (!body || !sig || !same(sig, hmac(body))) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url')); return p.x > Date.now() ? p.e : null; } catch { return null; }
}
const needAuth = (req, res, next) => { const e = sessionEmail(req); if (!e) return res.status(401).json({ error: 'Sign in required.' }); req.email = e; next(); };

// ---------- scoring (educational estimate, not a bureau score) ----------
const num = (v, max = 1e9) => Math.min(max, Math.max(0, Math.round(Number(v) || 0)));
const tier = (v, steps, scores) => scores[steps.findIndex((s) => v <= s) === -1 ? steps.length : steps.findIndex((s) => v <= s)];

function evaluate(p) {
  const util = p.limit > 0 ? (p.balance / p.limit) * 100 : 0;
  const dti = p.income > 0 ? (p.emis / p.income) * 100 : 100;
  const f = [
    { key: 'Payment history', w: .35, s: [100, 70, 45, 25, 10][Math.min(p.missed, 4)],
      tip: 'Set autopay for every minimum due. One missed payment costs more than any other habit.' },
    { key: 'Card utilization', w: .30, s: tier(util, [10, 30, 50, 75], [100, 85, 60, 35, 15]),
      tip: `Pay card balances down to under 30% of your limit (now ${util.toFixed(0)}%).` },
    { key: 'Debt load', w: .20, s: tier(dti, [15, 30, 45, 60], [100, 80, 55, 30, 10]),
      tip: `Your EMIs take ${dti.toFixed(0)}% of income. Lenders prefer under 30%. Close the smallest loan first.` },
    { key: 'Credit age', w: .10, s: tier(-p.age, [-84, -48, -24, -12], [100, 80, 60, 40, 20]),
      tip: 'Keep your oldest account open. Age only grows if you don’t close it.' },
    { key: 'Recent inquiries', w: .05, s: [100, 80, 60, 40, 20][Math.min(p.inq, 4)],
      tip: 'Pause new applications for 6 months. Each hard inquiry leaves a mark.' },
  ];
  const total = f.reduce((a, x) => a + x.s * x.w, 0);
  const score = 300 + Math.round((total / 100) * 600);
  const band = score >= 780 ? 'Excellent' : score >= 730 ? 'Very good' : score >= 670 ? 'Good' : score >= 600 ? 'Fair' : 'Needs work';
  const actions = [...f].sort((a, b) => (100 - b.s) * b.w - (100 - a.s) * a.w).filter((x) => x.s < 100).slice(0, 3).map((x) => ({ area: x.key, tip: x.tip }));
  return {
    score, band, util: +util.toFixed(1), dti: +dti.toFixed(1),
    surplus: p.income - p.expenses - p.emis,
    safeEmi: Math.max(0, Math.min(Math.round(p.income * 0.4 - p.emis), p.income - p.expenses - p.emis)),
    factors: f.map((x) => ({ name: x.key, weight: x.w * 100, score: x.s })), actions,
  };
}

// ---------- app ----------
const app = express();
for (const m of ['post', 'put']) { // catch errors from async handlers so a failure never crashes or hangs the server
  const orig = app[m].bind(app);
  app[m] = (p, ...hs) => orig(p, ...hs.map((h) => (req, res, next) => {
    const fail = (e) => { console.error(e); if (!res.headersSent) res.status(500).json({ error: 'Server error. Please try again.' }); };
    try { const r = h(req, res, next); if (r?.catch) r.catch(fail); } catch (e) { fail(e); }
  }));
}
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));
app.use((_, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }); next(); });
app.use(express.static(path.join(dir, 'public')));

const guests = new Map(); // guest id -> profile (memory only, never saved)
const isGuest = (e) => e.startsWith('guest:');
const getProfile = async (e) => (isGuest(e) ? guests.get(e) : (await store.getUser(e))?.profile) || null;
app.post('/api/auth/guest', (req, res) => {
  if (limited('g:' + req.ip, 30, 36e5)) return res.status(429).json({ error: 'Too many guest sessions. Try later.' });
  setSession(res, 'guest:' + crypto.randomBytes(6).toString('hex'));
  res.json({ ok: true });
});

app.get('/api/config', (_, res) => res.json({ googleClientId: GID || null, emailEnabled: emailOn || !GID }));
app.post('/api/auth/google', async (req, res) => {
  const cid = GID;
  if (!cid) return res.status(503).json({ error: 'Google sign-in is not configured.' });
  if (limited('gg:' + req.ip, 30, 36e5)) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
  try {
    const cred = String(req.body.credential || '');
    if (!cred || cred.length > 4096) throw new Error('bad token');
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(cred));
    const t = await r.json();
    const verified = t.email_verified === true || t.email_verified === 'true';
    if (!r.ok || t.aud !== cid || !/^(https:\/\/)?accounts\.google\.com$/.test(t.iss) || !verified || !t.email) throw new Error('rejected');
    const email = t.email.toLowerCase();
    const old = await store.getUser(email);
    const u = { name: String(t.name || '').slice(0, 80), picture: /^https:\/\//.test(t.picture || '') ? t.picture : '', created: old?.created || Date.now(), lastLogin: Date.now() };
    await store.saveUser(email, u); // merge: never overwrites saved numbers
    setSession(res, email); res.json({ ok: true }); notifySignIn(email, u.name);
  } catch (e) { console.error('Google auth:', e.message); res.status(401).json({ error: 'Google sign-in could not be verified. Try again.' }); }
});

// Demo sign-in: email only, no verification. For demos; real users should use Google sign-in.
app.post('/api/auth/demo', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (limited('demo:' + req.ip, 40, 36e5)) return res.status(429).json({ error: 'Too many sign-ins. Try again later.' });
  const old = await store.getUser(email);
  const nice = email.split('@')[0].replace(/[._\d]+/g, ' ').trim().split(' ')[0] || 'Friend';
  await store.saveUser(email, {
    name: old?.name || nice[0].toUpperCase() + nice.slice(1),
    picture: old?.picture || `https://www.gravatar.com/avatar/${crypto.createHash('md5').update(email).digest('hex')}?s=200&d=404`,
    created: old?.created || Date.now(), lastLogin: Date.now(),
  });
  setSession(res, email); res.json({ ok: true }); notifySignIn(email, old?.name);
});

app.post('/api/auth/logout', (_, res) => { res.setHeader('Set-Cookie', 's=; HttpOnly; Path=/; Max-Age=0'); res.json({ ok: true }); });

app.get('/api/me', needAuth, async (req, res) => {
  try {
  const p = await getProfile(req.email);
  const u = isGuest(req.email) ? null : await store.getUser(req.email);
  res.json({ email: req.email, name: u?.name || '', picture: u?.picture || '', guest: isGuest(req.email), profile: p, result: p ? evaluate(p) : null });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not load your data.' }); }
});

app.put('/api/profile', needAuth, async (req, res) => {
  const b = req.body || {};
  const p = { income: num(b.income), expenses: num(b.expenses), emis: num(b.emis), limit: num(b.limit), balance: num(b.balance),
    age: num(b.age, 1200), missed: num(b.missed, 12), inq: num(b.inq, 20) };
  if (p.income < 1) return res.status(400).json({ error: 'Monthly income is required.' });
  if (isGuest(req.email)) guests.set(req.email, p); else await store.saveUser(req.email, { profile: p, updated: Date.now() });
  res.json({ profile: p, result: evaluate(p) });
});

app.post('/api/loan', needAuth, async (req, res) => {
  const p = await getProfile(req.email);
  if (!p) return res.status(400).json({ error: 'Calculate your score first.' });
  const P = num(req.body.amount), n = Math.min(360, Math.max(1, num(req.body.months))), rate = Math.min(40, Math.max(0, Number(req.body.rate) || 0));
  if (P < 1) return res.status(400).json({ error: 'Enter the loan amount.' });
  const r = rate / 1200, k = Math.pow(1 + r, n);
  const emi = Math.round(r ? (P * r * k) / (k - 1) : P / n);
  const ev = evaluate(p), after = +(((p.emis + emi) / p.income) * 100).toFixed(1);
  const maxAmount = Math.round(r ? (ev.safeEmi * (k - 1)) / (r * k) : ev.safeEmi * n);
  let tone, verdict;
  if (emi <= ev.safeEmi && ev.score >= 670) { tone = 'good'; verdict = 'Looks affordable and your score is healthy. Lenders are likely to approve.'; }
  else if (emi <= ev.safeEmi) { tone = 'ok'; verdict = 'Affordable, but your score may mean a higher rate or a co-applicant. Improve the moves above first.'; }
  else { tone = 'bad'; verdict = 'Too heavy for your income. A lender is likely to reject or cut the amount.'; }
  res.json({ emi, after, maxAmount, safeEmi: ev.safeEmi, tone, verdict });
});

app.post('/api/feedback', needAuth, async (req, res) => {
  if (!req.body.rating) return res.status(400).json({ error: 'Pick a star rating.' });
  if (limited('fb:' + req.email, 5, 36e5)) return res.status(429).json({ error: 'Thanks! You have sent a lot of feedback. Try again later.' });
  await store.addFeedback({ at: Date.now(), email: isGuest(req.email) ? 'guest' : req.email, rating: Math.min(5, Math.max(1, num(req.body.rating))), message: String(req.body.message || '').trim().slice(0, 1000) });
  res.json({ ok: true });
});
app.get('/api/admin/feedback', needAuth, async (req, res) => {
  try {
    if (!process.env.ADMIN_EMAIL || req.email !== process.env.ADMIN_EMAIL.toLowerCase()) return res.status(403).json({ error: 'Not allowed.' });
    res.json(await store.listFeedback());
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not load feedback.' }); }
});

app.post('/api/advisor', needAuth, async (req, res) => {
  const msg = String(req.body.message || '').trim().slice(0, 500);
  if (!msg) return res.status(400).json({ error: 'Type a question.' });
  if (limited('ai:' + req.email, 15, 36e5)) return res.status(429).json({ error: 'Advisor limit reached. Try again in an hour.' });
  const aKey = process.env.ANTHROPIC_API_KEY, gKey = process.env.GEMINI_API_KEY;
  if (!aKey && !gKey) return res.status(503).json({ error: 'AI advisor is not configured. Add ANTHROPIC_API_KEY or GEMINI_API_KEY to .env.' });
  const p = await getProfile(req.email), r = p && evaluate(p);
  const system = `You are Standing's credit advisor for users in India. Be concise (under 120 words), specific and practical. Use ₹. This is educational guidance, not a bureau score or loan approval; never promise outcomes.
User profile: ${p ? JSON.stringify(p) : 'not entered yet'}. Estimated score: ${r ? `${r.score} (${r.band}), utilization ${r.util}%, debt-to-income ${r.dti}%, safe new EMI ₹${r.safeEmi}` : 'n/a'}.`;
  const hist = (Array.isArray(req.body.history) ? req.body.history : []).slice(-8)
    .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string').map((h) => ({ role: h.role, text: h.text.slice(0, 1000) }));
  try {
    let reply;
    if (aKey) {
      const j = await (await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', headers: { 'x-api-key': aKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: process.env.AI_MODEL || 'claude-sonnet-4-5', max_tokens: 400, system,
          messages: [...hist.map((h) => ({ role: h.role, content: h.text })), { role: 'user', content: msg }] }),
      })).json();
      reply = j.content?.[0]?.text; if (!reply) throw new Error(j.error?.message || 'empty reply');
    } else {
      const model = process.env.AI_MODEL || 'gemini-3.8-flash';
      const body = JSON.stringify({ systemInstruction: { parts: [{ text: system }] },
        contents: [...hist.map((h) => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.text }] })), { role: 'user', parts: [{ text: msg }] }] });
      // AI Studio keys (AIza...) and Google Cloud / Vertex keys (AQ....) use different endpoints; try the likely one first
      const urls = [`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodeURIComponent(gKey)}`];
      if (!gKey.startsWith('AIza')) urls.reverse();
      let last = 'no response';
      for (const u of urls) {
        const r2 = await fetch(u, { method: 'POST', headers: { 'x-goog-api-key': gKey, 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(20000) });
        const j = await r2.json().catch(() => ({}));
        reply = j.candidates?.[0]?.content?.parts?.[0]?.text;
        if (reply) break;
        last = j.error?.message || `HTTP ${r2.status}`; console.error('Gemini', new URL(u).host, '->', last);
      }
      if (!reply) throw new Error(last);
    }
    res.json({ reply: reply.trim() });
  } catch (err) { console.error('AI error:', err.message); res.status(502).json({ error: 'Advisor is unavailable. ' + String(err.message).slice(0, 160) }); }
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Storage: ${store.kind} | Email: ${process.env.RESEND_API_KEY ? 'Resend' : mailer ? 'SMTP' : 'dev (codes print here)'} | AI: ${process.env.ANTHROPIC_API_KEY ? 'Claude' : process.env.GEMINI_API_KEY ? 'Gemini' : 'off'}`);
  console.log(`Standing running → http://localhost:${port}`);
});
