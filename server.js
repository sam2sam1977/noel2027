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
// Trouve la page où qu'elle soit : public/index.html ou index.html à la racine du repo
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE = [path.join(HERE, 'public', 'index.html'), path.join(HERE, 'index.html')].find((p) => fs.existsSync(p));
if (!PAGE) console.error('index.html introuvable : ajoutez public/index.html au repo');
else console.log('Page servie depuis', PAGE);
app.get(['/', '/index.html'], (req, res) => {
  if (!PAGE) return res.status(500).send('index.html introuvable : ajoutez public/index.html au repo.');
  res.set('Cache-Control', 'public, max-age=3600');
  res.sendFile(PAGE);
});

// Limite simple en mémoire : PER_HOUR envois par IP et par heure.
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (recent.length >= PER_HOUR) { hits.set(ip, recent); return true; }
  recent.push(now); hits.set(ip, recent); return false;
}
setInterval(() => { const now = Date.now(); for (const [ip, t] of hits) if (!t.some((x) => now - x < 3600e3)) hits.delete(ip); }, 600e3).unref();

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);

let stats = { sends: 0, recipients: 0, since: new Date().toISOString() };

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
  const png = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image || ''));

  if (!company) return res.status(400).json({ error: 'company' });
  if (!RE.test(replyTo)) return res.status(400).json({ error: 'reply' });
  if (!emails.length) return res.status(400).json({ error: 'emails' });
  if (emails.length > MAX) return res.status(400).json({ error: 'too_many', max: MAX });
  if (!png) return res.status(400).json({ error: 'image' });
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
    attachment: [{ content: png[1], name: 'carte-voeux-2027.png' }],
    messageVersions: emails.map((email) => ({ to: [{ email }] })),       // un mail par client
    tags: ['carte-voeux-2027'],
  };

  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!r.ok) { console.error('Brevo', r.status, (await r.text()).slice(0, 500)); return res.status(502).json({ error: 'provider' }); }
    stats.sends += 1; stats.recipients += emails.length;
    // Journal d'usage, sans aucune adresse email
    console.log(JSON.stringify({ evt: 'carte_envoyee', company, destinataires: emails.length, at: new Date().toISOString() }));
    res.json({ ok: true, sent: emails.length });
  } catch (e) {
    console.error('Brevo injoignable', e.message);
    res.status(502).json({ error: 'provider' });
  }
});

// Compteur rapide (remis à zéro à chaque redémarrage) — protégé par le même code
app.get('/api/stats', (req, res) => {
  if (!ACCESS_CODE || req.query.code !== ACCESS_CODE) return res.status(404).end();
  res.json(stats);
});

app.listen(Number(PORT), () => console.log(`Carte de vœux en ligne sur le port ${PORT}`));
