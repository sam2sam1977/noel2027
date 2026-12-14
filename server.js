// Carte de vœux 2027 — générateur pour artisans + capture de leads + statistiques.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const {
  ACCESS_CODE = '',      // code ajouté aux liens de l'article et de la NL (?acces=...) : pas de formulaire pour eux
  ADMIN_CODE = '',       // code du tableau de bord : /dashboard
  SHEETS_WEBHOOK = '',   // URL du script Google qui ajoute les leads dans « Leads Pro Catchmails »
  SHEETS_SECRET = '',    // secret partagé avec ce script
  DATA_DIR = '',         // dossier persistant (disque Render), ex. /var/data
  ANTHROPIC_API_KEY = '',// clé API Claude : l'assistant rédige et comprend les demandes (sans clé : modèles de texte)
  AI_MODEL = 'claude-haiku-5-5',
  AI_URL = 'https://api.anthropic.com/v1/messages',
  PORT = '10000',
} = process.env;

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '50kb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
});

// ---- Pages et visuels : dans public/ ou à la racine du repo ----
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
app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /\n'));
app.get(/^\/voeux-[1-6]\.jpg$/, (req, res) => {
  const file = find(req.path.slice(1));
  if (!file) return res.status(404).send('Visuel introuvable');
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(file);
});
app.get('/healthz', (req, res) => res.send('ok'));
app.get('/api/status', (req, res) => res.json({ ai: !!ANTHROPIC_API_KEY }));

// ---- Stockage : events.jsonl (usage, sans email) et leads.jsonl (copie de secours des leads) ----
const STORE = DATA_DIR || path.join(HERE, 'data');
fs.mkdirSync(STORE, { recursive: true });
const EVENTS = path.join(STORE, 'events.jsonl'), LEADS = path.join(STORE, 'leads.jsonl');
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const events = read(EVENTS), leads = read(LEADS);
const evOut = fs.createWriteStream(EVENTS, { flags: 'a' }), leadOut = fs.createWriteStream(LEADS, { flags: 'a' });
function record(e) { e.t = new Date().toISOString(); events.push(e); evOut.write(JSON.stringify(e) + '\n'); }
console.log(`${events.length} événements et ${leads.length} leads chargés depuis ${STORE}${DATA_DIR ? '' : ' (stockage NON persistant : définir DATA_DIR)'}`);

function limiter(max) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [ip, t] of hits) if (!t.some((x) => now - x < 3600e3)) hits.delete(ip); }, 600e3).unref();
  return (ip) => {
    const now = Date.now(), recent = (hits.get(ip) || []).filter((t) => now - t < 3600e3);
    if (recent.length >= max) { hits.set(ip, recent); return true; }
    recent.push(now); hits.set(ip, recent); return false;
  };
}
const trackLimited = limiter(300), leadLimited = limiter(10), aiLimited = limiter(40);
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const base = (b) => ({ vid: clean(b.vid, 16), company: clean(b.company, 60), line: clean(b.line, 60), design: clean(b.design, 30), tone: clean(b.tone, 30), mobile: !!b.mobile });

// ---- Suivi d'usage ----
const TRACKED = new Set(['visit', 'download', 'share', 'copy', 'cta', 'ai']);
app.post('/api/track', (req, res) => {
  const b = req.body || {};
  if (!TRACKED.has(b.ev)) return res.status(400).end();
  if (!trackLimited(req.ip)) record({ ev: b.ev, ...base(b) });
  res.status(204).end();
});

// Arrivée depuis l'article ou la NL avec le bon code : pas de formulaire
app.get('/api/access', (req, res) => {
  const ok = !!ACCESS_CODE && req.query.code === ACCESS_CODE;
  if (ok) record({ ev: 'access', vid: clean(req.query.vid, 16) });
  res.json({ ok });
});

// ---- Leads ----
const RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i;
app.post('/api/lead', async (req, res) => {
  const b = req.body || {};
  const lead = {
    email: clean(b.email, 120).toLowerCase(), ...base(b), source: 'Carte de vœux 2027', date: new Date().toISOString(),
  };
  if (!RE.test(lead.email)) return res.status(400).json({ error: 'invalid' });
  if (leadLimited(req.ip)) return res.status(429).json({ error: 'rate' });

  leads.push(lead); leadOut.write(JSON.stringify(lead) + '\n');
  record({ ev: 'lead', ...base(b) });         // pas d'email dans les statistiques
  res.json({ ok: true });

  if (SHEETS_WEBHOOK) {
    try {
      const r = await fetch(SHEETS_WEBHOOK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: SHEETS_SECRET, ...lead }) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
    } catch (e) { console.error('Envoi vers Google Sheets échoué (lead gardé dans leads.jsonl) :', e.message); }
  }
});

// ---- Assistant IA (Claude) ----
const STYLES = { chaleureux: 'plus chaleureux et personnel', court: 'beaucoup plus court, deux phrases maximum', drole: "avec une touche d'humour bon enfant liée au métier, sans moquerie", projet: 'qui invite le client à parler de ses projets de travaux pour 2027, sans être commercial' };
function prompt(mode, input, s) {
  const task = mode === 'write' ? 'Écris le message à partir de company, metier et ville. Garde ces trois champs tels quels.'
    : mode === 'parse' ? `L'artisan se présente : «${input}». Déduis company, metier et ville, puis écris le message.`
    : mode === 'rewrite' ? `Réécris le message ${STYLES[input] || 'plus chaleureux et personnel'}. Garde company, metier et ville.`
    : `L'artisan demande : «${input}». Applique sa demande à la carte (company, metier, ville) ou au message. Si la demande n'a rien à voir avec sa carte de vœux, ne change rien et dis-le gentiment dans reply.`;
  return `Tu es l'assistant cartes de vœux d'Habitatpresto pour les artisans du bâtiment.
Réponds uniquement avec un objet JSON valide, sans texte autour : {"company":"","metier":"","ville":"","message":"","reply":""}
- company : nom de l'entreprise, orthographe de l'artisan.
- metier : métier au singulier en minuscules (ex. plombier), vide si inconnu.
- ville : ville avec majuscule, vide si inconnue.
- message : vœux 2027 que l'artisan enverra à ses clients particuliers par WhatsApp, SMS ou mail. 35 à 70 mots, vouvoiement sauf demande contraire, chaleureux et professionnel, sans emoji ni hashtag, aucune promesse chiffrée ni prix, signé du nom de l'entreprise sur la dernière ligne.
- reply : une phrase courte et naturelle à l'artisan sur ce que tu as fait.
État actuel : ${JSON.stringify(s)}
Tâche : ${task}`;
}
app.post('/api/ai', async (req, res) => {
  if (!ANTHROPIC_API_KEY) return res.status(503).json({ error: 'off' });
  if (aiLimited(req.ip)) return res.status(429).json({ error: 'rate' });
  const b = req.body || {}, mode = ['write', 'parse', 'rewrite', 'chat'].includes(b.mode) ? b.mode : 'chat';
  const st = b.state || {}, s = { company: clean(st.company, 48), metier: clean(st.metier, 40), ville: clean(st.ville, 40), message: clean(st.message, 900) };
  try {
    const r = await fetch(AI_URL, {
      method: 'POST',
      headers: { 'x-api-key': ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: AI_MODEL, max_tokens: 700, messages: [{ role: 'user', content: prompt(mode, clean(b.input, 400), s) }] }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) { console.error('Claude', r.status, (await r.text()).slice(0, 300)); return res.status(502).json({ error: 'provider' }); }
    const j = await r.json(), text = (j.content || []).map((c) => c.text || '').join('');
    const m = text.match(/\{[\s\S]*\}/); if (!m) return res.status(502).json({ error: 'format' });
    const v = JSON.parse(m[0]);
    record({ ev: 'ai', vid: clean(b.vid, 16), tone: mode === 'rewrite' ? clean(b.input, 20) : mode });   // anonyme
    res.json({ company: clean(v.company, 48), metier: clean(v.metier, 40), ville: clean(v.ville, 40), message: String(v.message ?? '').replace(/[\u0000-\u0009\u000b-\u001f]/g, '').trim().slice(0, 900), reply: clean(v.reply, 240) });
  } catch (e) { console.error('Claude injoignable', e.message); res.status(502).json({ error: 'provider' }); }
});

// ---- Tableau de bord ----
const admin = (req) => !!ADMIN_CODE && req.query.code === ADMIN_CODE;
const day = (t) => new Date(t).toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });

function stats() {
  const K = ['visit', 'access', 'lead', 'download', 'share', 'copy', 'cta', 'ai'];
  const totals = Object.fromEntries(K.map((k) => [k, 0])), today = Object.fromEntries(K.map((k) => [k, 0]));
  const days = {}, designs = {}, tones = {}, cos = {}, dev = { mobile: 0, desktop: 0 };
  const S = { visitors: new Set(), unlocked: new Set(), makers: new Set(), clickers: new Set() };
  const td = day(Date.now());
  for (const e of events) {
    if (!(e.ev in totals)) continue;
    totals[e.ev]++;
    const d = day(e.t); if (d === td) today[e.ev]++;
    const dd = (days[d] ||= { lead: 0, download: 0, share: 0, cta: 0 }); if (e.ev in dd) dd[e.ev]++;
    if (e.ev === 'visit') S.visitors.add(e.vid);
    if (e.ev === 'lead' || e.ev === 'access') S.unlocked.add(e.vid);
    if (e.ev === 'download' || e.ev === 'share') {
      S.makers.add(e.vid);
      if (e.design) designs[e.design] = (designs[e.design] || 0) + 1;
      dev[e.mobile ? 'mobile' : 'desktop']++;
    }
    if (e.ev === 'cta') S.clickers.add(e.vid);
    if ((e.ev === 'download' || e.ev === 'share') && e.tone) tones[e.tone] = (tones[e.tone] || 0) + 1;
    if (e.company && ['lead', 'download', 'share', 'cta'].includes(e.ev)) {
      const c = (cos[e.company.toLowerCase()] ||= { company: e.company, line: '', lead: 0, download: 0, share: 0, cta: 0, last: e.t });
      c[e.ev]++; if (e.line) c.line = e.line; if (e.t > c.last) c.last = e.t;
    }
  }
  return {
    totals, today, persistent: !!DATA_DIR, sheets: !!SHEETS_WEBHOOK, ai: !!ANTHROPIC_API_KEY, leadsStored: leads.length,
    first: events.reduce((m, e) => (!m || e.t < m ? e.t : m), null), generatedAt: new Date().toISOString(),
    funnel: { visitors: S.visitors.size, unlocked: S.unlocked.size, makers: S.makers.size, clickers: S.clickers.size },
    days: Object.entries(days).sort().map(([d, v]) => ({ d, ...v })),
    designs, tones, devices: dev,
    companies: Object.values(cos).sort((a, b) => (b.lead + b.download + b.share + b.cta * 3) - (a.lead + a.download + a.share + a.cta * 3)),
  };
}
app.get('/api/stats', (req, res) => {
  if (!admin(req)) return res.status(403).json({ error: 'code' });
  res.set('Cache-Control', 'no-store'); res.json(stats());
});

const csv = (res, name, head, rows) => {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${name}"`);
  res.send('﻿' + [head.join(';'), ...rows.map((r) => r.map(q).join(';'))].join('\n'));
};
app.get('/api/leads.csv', (req, res) => {
  if (!admin(req)) return res.status(403).end();
  csv(res, 'leads-carte-voeux-2027.csv', ['date', 'email', 'entreprise', 'metier_ville', 'source'],
    leads.map((l) => [l.date, l.email, l.company, l.line, l.source]));
});
app.get('/api/export.csv', (req, res) => {
  if (!admin(req)) return res.status(403).end();
  csv(res, 'evenements-carte-voeux-2027.csv', ['date', 'evenement', 'entreprise', 'metier_ville', 'visuel', 'ton', 'mobile', 'visiteur'],
    events.map((e) => [e.t, e.ev, e.company, e.line, e.design, e.tone, e.mobile ? 'oui' : 'non', e.vid]));
});

app.listen(Number(PORT), () => console.log(`Carte de vœux en ligne sur le port ${PORT}`));
