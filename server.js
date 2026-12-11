// Carte de vœux 2027 — page statique + relais d'envoi via l'API Brevo.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const {
  BREVO_API_KEY,
  SENDER_EMAIL,                 // expéditeur vérifié dans Brevo, ex. cartes@habitatpresto.com
  ACCESS_CODE = '',             // si rempli, la page doit être ouverte avec ?code=... (lien de la NL)
  MAX_RECIPIENTS = '200',       // destinataires max par envoi
  MAX_SENDS_PER_HOUR = '5',     // envois max par IP et par heure
  ADMIN_CODE = '',              // code du tableau de bord : /dashboard?code=...
  DATA_DIR = '',                // dossier persistant (disque Render), ex. /var/data
  PORT = '10000',
} = process.env;

const MAX = Number(MAX_RECIPIENTS);
const PER_HOUR = Number(MAX_SENDS_PER_HOUR);
const RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i;

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '6mb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
// Trouve les pages où qu'elles soient : dans public/ ou à la racine du repo
const HERE = path.dirname(fileURLToPath(import.meta.url));
const find = (name) => [path.join(HERE, 'public', name), path.join(HERE, name)].find((p) => fs.existsSync(p));
function serve(routes, name, cache) {
  const file = find(name);
  console.log(file ? `${name} servi depuis ${file}` : `${name} introuvable`);
  app.get(routes, (req, res) => {
    if (!file) return res.status(500).send(`${name} introuvable : ajoutez-le au repo.`);
    res.set('Cache-Control', cache);
    res.sendFile(file);
  });
}
serve(['/', '/index.html'], 'index.html', 'public, max-age=300');
serve(['/dashboard', '/dashboard.html'], 'dashboard.html', 'no-store');
// Les 6 visuels (voeux-1.jpg … voeux-6.jpg), dans public/ ou à la racine
app.get(/^\/voeux-[1-6]\.jpg$/, (req, res) => {
  const file = find(req.path.slice(1));
  if (!file) return res.status(404).send('Visuel introuvable');
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(file);
});

// ---- Journal d'usage : un événement par ligne dans events.jsonl (aucune adresse email) ----
const STORE = DATA_DIR || path.join(HERE, 'data');
fs.mkdirSync(STORE, { recursive: true });
const FILE = path.join(STORE, 'events.jsonl');
const events = [];
if (fs.existsSync(FILE)) for (const l of fs.readFileSync(FILE, 'utf8').split('\n')) if (l) { try { events.push(JSON.parse(l)); } catch {} }
const out = fs.createWriteStream(FILE, { flags: 'a' });
function record(e) { e.t = new Date().toISOString(); events.push(e); out.write(JSON.stringify(e) + '\n'); }
console.log(`${events.length} événements chargés depuis ${FILE}${DATA_DIR ? '' : ' (stockage NON persistant : définir DATA_DIR)'}`);

// Limite simple en mémoire : PER_HOUR envois par IP et par heure.
function limiter(max) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [ip, t] of hits) if (!t.some((x) => now - x < 3600e3)) hits.delete(ip); }, 600e3).unref();
  return (ip) => {
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((t) => now - t < 3600e3);
    if (recent.length >= max) { hits.set(ip, recent); return true; }
    recent.push(now); hits.set(ip, recent); return false;
  };
}
const limited = limiter(PER_HOUR);
const trackLimited = limiter(300);

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);

const one = (v) => clean(v, 60).replace(/[\r\n]/g, ' ');
const base = (b) => ({ vid: clean(b.vid, 16), company: one(b.company), design: clean(b.design, 30), tone: clean(b.tone, 30), mobile: !!b.mobile });
const TRACKED = new Set(['visit', 'download', 'share', 'mail_app', 'copy']);

app.post('/api/track', (req, res) => {
  const b = req.body || {};
  if (!TRACKED.has(b.ev)) return res.status(400).end();
  if (!trackLimited(req.ip)) record({ ev: b.ev, ...base(b) });
  res.status(204).end();
});

app.get('/healthz', (req, res) => res.send('ok'));

app.post('/api/send', async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true, sent: 0 });                       // pot de miel anti-robots
  if (ACCESS_CODE && b.code !== ACCESS_CODE) return res.status(403).json({ error: 'code' });

  const company = clean(b.company, 60).replace(/[\r\n]/g, ' ');
  const line = clean(b.line, 80).replace(/[\r\n]/g, ' ');
  const replyTo = clean(b.replyTo, 120);
  const subject = clean(b.subject, 150).replace(/[\r\n]/g, ' ') || `Meilleurs vœux 2027 de ${company}`;
  const message = clean(b.message, 3000);
  const emails = [...new Set((Array.isArray(b.emails) ? b.emails : []).map((e) => clean(e, 120).toLowerCase()).filter((e) => RE.test(e)))];
  const img = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image || ''));

  if (!company) return res.status(400).json({ error: 'company' });
  if (!RE.test(replyTo)) return res.status(400).json({ error: 'reply' });
  if (!emails.length) return res.status(400).json({ error: 'emails' });
  if (emails.length > MAX) return res.status(400).json({ error: 'too_many', max: MAX });
  if (!img) return res.status(400).json({ error: 'image' });
  if (limited(req.ip)) return res.status(429).json({ error: 'rate' });
  if (!BREVO_API_KEY || !SENDER_EMAIL) { console.error('Config manquante : BREVO_API_KEY / SENDER_EMAIL'); return res.status(500).json({ error: 'config' }); }

  const paras = message.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  const footer = `Message envoyé par ${company}${line ? ' (' + line + ')' : ''}. Pour lui répondre, répondez simplement à ce mail. Carte générée par Habitatpresto.`;
  const htmlContent = `<!DOCTYPE html><html lang="fr"><body style="margin:0;padding:24px;background:#f5f3ef;font-family:Arial,Helvetica,sans-serif;color:#1b1a17">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:28px;font-size:16px;line-height:1.55">${paras}
<p style="margin:18px 0 0;font-size:14px;color:#6b655c">Votre carte de vœux est jointe à ce mail.</p></div>
<p style="max-width:560px;margin:14px auto 0;font-size:12px;color:#8a8379">${esc(footer)}</p></body></html>`;
  const textContent = `${message}\n\n(Carte de vœux en pièce jointe)\n\n${footer}`;

  const payload = {
    sender: { name: company, email: SENDER_EMAIL },
    replyTo: { email: replyTo, name: company },
    subject,
    htmlContent,
    textContent,
    attachment: [{ content: img[2], name: img[1] === 'png' ? 'carte-voeux-2027.png' : 'carte-voeux-2027.jpg' }],
    messageVersions: emails.map((email) => ({ to: [{ email }] })),       // un mail par client
    tags: ['carte-voeux-2027'],
  };

  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!r.ok) { console.error('Brevo', r.status, (await r.text()).slice(0, 500)); record({ ev: 'email_fail', ...base(b), n: emails.length }); return res.status(502).json({ error: 'provider' }); }
    record({ ev: 'email', ...base(b), n: emails.length });
    res.json({ ok: true, sent: emails.length });
  } catch (e) {
    console.error('Brevo injoignable', e.message);
    record({ ev: 'email_fail', ...base(b), n: emails.length });
    res.status(502).json({ error: 'provider' });
  }
});

// ---- Tableau de bord ----
const admin = (req) => ADMIN_CODE && req.query.code === ADMIN_CODE;
const day = (t) => new Date(t).toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });
const ACTIONS = ['download', 'share', 'email', 'mail_app'];

function stats() {
  const totals = { visit: 0, download: 0, share: 0, email: 0, email_fail: 0, mail_app: 0, copy: 0, recipients: 0 };
  const days = {}, designs = {}, tones = {}, cos = {};
  const visitors = new Set(), actors = new Set(), senders = new Set(), mob = { mobile: 0, desktop: 0 };
  const today = day(Date.now());
  const todayT = { visit: 0, download: 0, share: 0, email: 0, mail_app: 0, recipients: 0 };
  for (const e of events) {
    if (!(e.ev in totals)) continue;
    totals[e.ev]++;
    const d = day(e.t);
    if (e.ev === 'email') { totals.recipients += e.n || 0; if (d === today) todayT.recipients += e.n || 0; }
    if (d === today && e.ev in todayT) todayT[e.ev]++;
    if (e.ev === 'visit') { visitors.add(e.vid); (days[d] ||= { visit: 0, download: 0, share: 0, email: 0, mail_app: 0, recipients: 0 }).visit++; continue; }
    if (!ACTIONS.includes(e.ev)) continue;
    const dd = (days[d] ||= { visit: 0, download: 0, share: 0, email: 0, mail_app: 0, recipients: 0 });
    dd[e.ev]++; if (e.ev === 'email') dd.recipients += e.n || 0;
    actors.add(e.vid || e.company);
    if (e.ev === 'email' || e.ev === 'share' || e.ev === 'mail_app') senders.add(e.vid || e.company);
    if (e.design) designs[e.design] = (designs[e.design] || 0) + 1;
    if (e.tone && e.ev !== 'download') tones[e.tone] = (tones[e.tone] || 0) + 1;
    mob[e.mobile ? 'mobile' : 'desktop']++;
    if (e.company) {
      const c = (cos[e.company.toLowerCase()] ||= { company: e.company, download: 0, share: 0, email: 0, recipients: 0, mail_app: 0, last: e.t });
      c[e.ev]++; if (e.ev === 'email') c.recipients += e.n || 0; if (e.t > c.last) c.last = e.t;
    }
  }
  return {
    totals, today: todayT, persistent: !!DATA_DIR, first: events.reduce((m, e) => (!m || e.t < m ? e.t : m), null), generatedAt: new Date().toISOString(),
    funnel: { visitors: visitors.size, actors: actors.size, senders: senders.size },
    companies: Object.values(cos).sort((a, b) => (b.recipients + b.share + b.mail_app + b.download) - (a.recipients + a.share + a.mail_app + a.download)),
    days: Object.entries(days).sort().map(([d, v]) => ({ d, ...v })),
    designs, tones, devices: mob,
  };
}

app.get('/api/stats', (req, res) => {
  if (!admin(req)) return res.status(403).json({ error: 'code' });
  res.set('Cache-Control', 'no-store');
  res.json(stats());
});

app.get('/api/export.csv', (req, res) => {
  if (!admin(req)) return res.status(403).end();
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = ['date;evenement;entreprise;visuel;ton;mobile;destinataires;visiteur'];
  for (const e of events) rows.push([e.t, e.ev, e.company, e.design, e.tone, e.mobile ? 'oui' : 'non', e.n ?? '', e.vid].map(q).join(';'));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="cartes-voeux-2027-evenements.csv"');
  res.send('\ufeff' + rows.join('\n'));
});

app.listen(Number(PORT), () => console.log(`Carte de vœux en ligne sur le port ${PORT}`));
