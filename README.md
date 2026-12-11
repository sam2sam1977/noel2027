# Carte de vœux 2027 — mise en ligne sur Render

Une page où l'artisan crée sa carte (nom, logo, visuel, message), plus un petit serveur Node qui l'envoie à ses clients via Brevo.
Les clients reçoivent un mail par personne, de la part de « Nom de l'entreprise » (adresse technique Habitatpresto), avec la carte en pièce jointe. S'ils répondent, la réponse arrive chez l'artisan.

## Contenu

```
public/index.html   la page (générateur + envoi)
server.js           sert la page + POST /api/send (relais Brevo)
package.json
render.yaml         configuration Render (Blueprint)
.env.example        variables à renseigner
```

## 1. Côté Brevo (10 min)

1. Créer une clé API : *SMTP & API → Clés API*.
2. Vérifier l'expéditeur `cartes@habitatpresto.com` (ou autre) et **authentifier le domaine** habitatpresto.com (SPF + DKIM + DMARC). Sans ça, les cartes finiront en spam.
3. Vérifier que le quota du compte couvre le volume : 1 000 artisans × ~50 clients = jusqu'à 50 000 mails.

## 2. Côté Render

1. Pousser ce dossier sur un repo GitHub.
2. Render → *New → Blueprint* → choisir le repo : `render.yaml` crée le service.
3. Renseigner les variables marquées `sync: false` :
   - `BREVO_API_KEY` : la clé de l'étape 1
   - `SENDER_EMAIL` : l'expéditeur vérifié
   - `ACCESS_CODE` : un code au choix, ex. `voeux2027-hp`
4. Optionnel : domaine perso (ex. `voeux.habitatpresto.com`) dans *Settings → Custom Domains*.

## 3. Le lien à mettre dans la NL

```
https://voeux.habitatpresto.com/?code=voeux2027-hp
```

Sans le bon code, la page fonctionne toujours (téléchargement, partage, messagerie), mais l'envoi direct est refusé. Ça évite que le formulaire soit utilisé pour spammer depuis votre domaine.

## Garde-fous en place

- 200 destinataires max par envoi, 5 envois par heure et par adresse IP (réglable)
- Pot de miel anti-robots, adresses vérifiées et dédoublonnées
- Un mail par destinataire : personne ne voit les autres adresses
- **Aucune adresse n'est stockée.** Les logs Render ne gardent que le nom de l'entreprise et le nombre de destinataires (journal `carte_envoyee`)
- Compteur d'usage : `GET /api/stats?code=VOTRE_CODE` (remis à zéro à chaque redémarrage ; l'historique complet reste dans Brevo, tag `carte-voeux-2027`)

## Tester en local

```
npm install
cp .env.example .env   # puis remplir
node --env-file=.env server.js
# http://localhost:10000/?code=voeux2027-hp
```

## Points à valider avant d'envoyer la NL

- **RGPD** : l'artisan envoie à ses propres clients, à travers votre outil. Habitatpresto agit en sous-traitant technique. Une ligne dans les CGU pros ou une mention sous le bouton suffit en général, mais à faire valider.
- **Délivrabilité** : tous les envois partent d'un même domaine. Si quelques artisans importent des listes douteuses, c'est la réputation d'habitatpresto.com qui en pâtit. On peut prendre un sous-domaine dédié (`cartes.habitatpresto.com`) pour isoler le risque.
- **Image dans le corps du mail** : pour l'instant la carte est en pièce jointe. Pour l'afficher directement dans le mail, il faudrait stocker les PNG (S3 / Cloudflare R2), ce qui n'est pas fait.
