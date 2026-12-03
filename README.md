# Bulle — messagerie (serveur + application installable)

Aucune dépendance : seulement Node.js 18 ou plus. Commande de démarrage : `npm start` (ou `node server.js`).

## Déploiement (ex. Render, Railway, VPS)
1. Envoyer ce dossier sur un hébergeur Node.js. Le site DOIT être en HTTPS (obligatoire pour l'installation sur téléphone, les appels et les notifications).
2. Commande de démarrage : `node server.js`. Le port est lu dans la variable PORT.
3. Ajouter un disque persistant et définir `DATA_FILE=/chemin/du/disque/data.json`, sinon les comptes et messages sont perdus à chaque redémarrage.
4. Ouvrir l'adresse HTTPS sur le téléphone : Android Chrome → menu ⋮ → « Installer l'application » ; iPhone Safari → Partager → « Sur l'écran d'accueil ».

## Variables d'environnement
- `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM` : envoi des vrais SMS de vérification. SANS elles, le serveur est en MODE TEST : le code est affiché à l'écran. À ne JAMAIS laisser ainsi en production.
- `TURN_URL`, `TURN_USER`, `TURN_PASS` : serveur TURN (ex. coturn, Twilio, Metered) pour que les appels passent sur tous les réseaux mobiles.
- `DATA_FILE` : chemin du fichier de données (JSON).

## Fonctionnalités
Inscription par numéro + code SMS, profil, discussions en temps réel, groupes, coches (envoyé/reçu/lu), réponse à un message, suppression, statuts 24 h, appels voix et vidéo (WebRTC), historique d'appels avec appels manqués, notifications quand l'application est ouverte en arrière-plan.

## Non inclus (à ajouter ensuite)
Photos/vocaux/documents, appels de groupe, chiffrement de bout en bout, notifications push application fermée, base de données (stockage JSON = petits volumes), modération et suppression de compte.
