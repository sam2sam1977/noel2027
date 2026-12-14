/**
 * À coller dans le fichier Google Sheets « Leads Pro Catchmails » :
 * Extensions → Apps Script → coller ce code → Déployer → Nouveau déploiement → Application Web
 *   - Exécuter en tant que : moi
 *   - Qui a accès : tout le monde
 * Copier l'URL obtenue dans la variable SHEETS_WEBHOOK sur Render, et le secret ci-dessous dans SHEETS_SECRET.
 *
 * ADAPTER l'ordre des colonnes de appendRow à celui de votre onglet.
 */
const SECRET = 'remplacer-par-un-secret-long';
const ONGLET = 'Feuille 1'; // nom de l'onglet qui reçoit les leads

function doPost(e) {
  const d = JSON.parse(e.postData.contents || '{}');
  if (d.secret !== SECRET) return ContentService.createTextOutput('refusé');
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ONGLET);
  sheet.appendRow([
    new Date(d.date),     // date
    d.email,              // email
    d.company,            // entreprise
    d.line,               // métier · ville (facultatif)
    d.source,             // source : « Carte de vœux 2027 »
  ]);
  return ContentService.createTextOutput('ok');
}
