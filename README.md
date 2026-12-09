# Bulle — messagerie (serveur + application installable)

> **Production : Supabase.** La base et les fichiers sont dans Supabase (voir `SUPABASE.md`) : variables `NODE_ENV=production`,
> `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`. Sans elles, le serveur refuse de démarrer en production.
> `DATA_FILE` et `UPLOAD_DIR` ne servent plus qu'en développement local.

Aucune dépendance : seulement Node.js 18 ou plus. Commande de démarrage : `npm start` (ou `node server.js`).

## Déploiement (ex. Render, Railway, VPS)
1. Envoyer ce dossier sur un hébergeur Node.js. Le site DOIT être en HTTPS (obligatoire pour l'installation sur téléphone, les appels et les notifications).
2. Commande de démarrage : `node server.js`. Le port est lu dans la variable PORT.
3. Ajouter un disque persistant et définir `DATA_FILE=/chemin/du/disque/data.json`, sinon les comptes et messages sont perdus à chaque redémarrage.
4. Ouvrir l'adresse HTTPS sur le téléphone : Android Chrome → menu ⋮ → « Installer l'application » ; iPhone Safari → Partager → « Sur l'écran d'accueil ».

## Inscription (e-mail + numéro)
1. L'utilisateur saisit son e-mail, reçoit un code à 6 chiffres (valable 10 min, 5 essais max, 60 s entre deux demandes, 5 demandes/heure/e-mail, 20/heure/IP). Les codes ne sont jamais écrits sur disque et sont gardés hachés (HMAC) en mémoire.
2. Il saisit ensuite son numéro avec indicatif (+221…). Aucun SMS, le numéro n'est pas vérifié.
3. Nom, photo et autres infos sont facultatifs (menu ⋮ → Mon profil). Les anciens comptes gardent leur session ; ils peuvent lier un e-mail via ⋮ → « Ajouter mon e-mail ».

## Variables d'environnement
- `RESEND_API_KEY` (OBLIGATOIRE) : clé API du service d'e-mails Resend (resend.com). Compte gratuit : 3 000 e-mails/mois. Ne jamais la mettre dans le code ni dans un dépôt : uniquement dans les variables d'environnement de l'hébergeur.
- `MAIL_FROM` : expéditeur, ex. `Bulle <no-reply@votredomaine.com>`. Le domaine doit être ajouté et validé dans Resend (Domains → ajouter les enregistrements DNS SPF/DKIM). Sans domaine validé, Resend n'envoie qu'à votre propre adresse.
- `OTP_SECRET` (recommandé) : longue chaîne aléatoire pour hacher les codes.
- `TURN_URL`, `TURN_USER`, `TURN_PASS` : serveur TURN pour les appels.
- `DATA_FILE` : chemin du fichier de données (JSON), sur un disque persistant.
- `UPLOAD_DIR` : dossier des fichiers envoyés, sur le même disque persistant. `USER_QUOTA_MB` : espace par utilisateur (500 par défaut).
- `DEV_SHOW_CODE=1` : MODE TEST local seulement (affiche le code à l'écran si RESEND_API_KEY est absente). Ne jamais l'activer en production.

## Fonctionnalités
Onglets Discussions (filtres Toutes / Favoris / Non lus / Groupes), Actus (statuts texte 24 h : publier, consulter, supprimer, vues), Communautés (annonces réservées aux admins, groupes liés, ajout de membres) et Appels (voix/vidéo WebRTC, historique, appels manqués). Recherche de contacts et de messages. Messages : répondre, transférer, modifier (15 min), réagir, copier, supprimer pour moi / pour tous, coches envoyé/reçu/lu. Groupes : créer, renommer, ajouter/retirer, administrateurs, quitter. Paramètres : profil, notifications, accusés de lecture, contacts bloqués, déconnexion.

## Médias (photos, vidéos, documents, messages vocaux, photo de profil)
- Envoi : bouton 📎 (galerie ou document) et bouton 🎤 (enregistrer, écouter, envoyer). Barre de progression, annulation, nouvel essai.
- Limites : photo 10 Mo, vidéo 50 Mo, vocal 10 Mo, document 25 Mo, photo de profil 2 Mo, 500 Mo par utilisateur (`USER_QUOTA_MB`).
- Contrôle serveur : le contenu réel du fichier est vérifié (signature), pas seulement son nom. Refusés : exécutables, scripts, SVG/HTML, faux fichiers renommés. Documents acceptés : PDF, Word, Excel, PowerPoint, OpenDocument, TXT, CSV, RTF.
- Stockage : dossier `UPLOAD_DIR` (par défaut `uploads/` à côté de `DATA_FILE`). Mettre DATA_FILE et UPLOAD_DIR sur le même disque persistant de l'hébergeur. Les noms de fichiers sur disque sont aléatoires ; seuls les membres d'une discussion peuvent lire un fichier ; un fichier sans message est effacé au bout d'une heure ; il est effacé avec son dernier message supprimé.
- Si un proxy (nginx, Cloudflare…) est devant le serveur, autoriser au moins 55 Mo de corps de requête (nginx : `client_max_body_size 55m;`).
- Les données sont écrites de façon atomique et sauvegardées à l'arrêt du serveur (SIGTERM).

## Non inclus (à ajouter ensuite)
Appels de groupe, chiffrement de bout en bout, notifications push application fermée, aperçu (miniature) des vidéos, scan antivirus (à ajouter si les documents viennent d'inconnus), base de données (stockage JSON = petits volumes), modération et suppression de compte.
