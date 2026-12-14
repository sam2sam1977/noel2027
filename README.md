# Carte de vœux 2027 : l'assistant IA des artisans

Pas de formulaire. L'artisan se présente en une phrase, à l'écrit ou à la voix (« Martin Rénovation, plombier à La Rochelle »). L'assistant remplit la carte et rédige le message. L'artisan fait glisser les visuels comme des stories, ajuste le message d'un bouton (plus court, plus drôle…) ou en le demandant (« tutoyez mes clients »). L'email est demandé comme une question de la conversation, puis il partage sa carte. Un dernier message lui présente les chantiers près de chez lui et l'offre du moment.

Arrivé depuis l'article ou la newsletter (`?acces=CODE`), l'email ne lui est pas redemandé.

## Fichiers (tout à la racine du repo)

| Fichier | Rôle |
|---|---|
| `index.html` | l'assistant |
| `dashboard.html` | tableau de bord (`/dashboard`) |
| `server.js` | pages, leads, statistiques, appel à Claude |
| `voeux-1.jpg` … `voeux-6.jpg` | les visuels |
| `apps-script-catchmails.js` | script à coller dans le Google Sheet Catchmails |

## Variables Render

| Variable | Rôle |
|---|---|
| `ANTHROPIC_API_KEY` | clé API Claude. Sans elle, tout marche avec des messages modèles, mais l'assistant ne comprend pas les demandes libres |
| `AI_MODEL` | `claude-haiku-5-5` par défaut (rapide, quelques centimes pour des centaines de cartes) |
| `ACCESS_CODE` | code des liens article / NL |
| `ADMIN_CODE` | code du tableau de bord |
| `SHEETS_WEBHOOK`, `SHEETS_SECRET` | envoi des leads vers Leads Pro Catchmails |
| `DATA_DIR=/var/data` | avec un disque Render de 1 Go, pour garder les statistiques |

## À compléter dans `index.html` (bloc CONFIG)

- l'URL de la politique de confidentialité
- le texte et la date de fin de l'offre

## Garde-fous

- L'IA ne voit que la phrase de l'artisan et sa carte ; ses réponses sont affichées comme du texte, jamais comme du code. 40 appels par heure et par IP, 20 s maximum par appel ; si Claude ne répond pas, la page bascule sur les messages modèles sans que l'artisan le voie.
- Aucune adresse de client final ne passe par Habitatpresto.
- Page en noindex. Leads : copie de secours dans `leads.jsonl`.
- Micro : dictée du navigateur (Chrome, Safari) ; le bouton n'apparaît que si le téléphone le permet.
