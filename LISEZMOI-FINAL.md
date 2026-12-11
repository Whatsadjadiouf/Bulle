# Bulle — version finale (messagerie, appels, Supabase)

À essayer d'abord sur un service Render de TEST, avant de remplacer la production. Ne remplacez pas votre service en ligne sans essai.

## Variables d'environnement (Render > Environment) — voir aussi SUPABASE.md
- `NODE_ENV=production`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (secret), `SUPABASE_BUCKET` (facultatif) : base et fichiers dans Supabase. Sans elles, le serveur REFUSE de démarrer en production.
- `RESEND_API_KEY`, `MAIL_FROM`, `OTP_SECRET` : e-mails des codes de confirmation (inchangé).
- **Appels — TURN (important pour que les appels passent entre réseaux mobiles)** :
  `TURN_URL` (une ou plusieurs adresses séparées par des virgules, ex. `turn:mon-turn.exemple.com:3478?transport=udp,turns:mon-turn.exemple.com:5349?transport=tcp`), `TURN_USER`, `TURN_PASS`.
  Render ne peut pas héberger TURN (UDP) : utilisez un service (Metered, Cloudflare, Twilio) ou coturn sur un petit serveur.
  Ensuite : Paramètres > « Tester les appels » dans l'application indique si le micro, STUN et TURN répondent.

## Nouveautés de cette version
- Messagerie : « en ligne » et « écrit… » (avec réciprocité, blocage et option de confidentialité), recherche dans une discussion, suppression d'une conversation (pour soi), accusés d'envoi/réception/lecture, réponses, modifications, transferts, réactions, favoris, médias et vocaux.
- Groupes : description, photo, administrateurs (nommer/retirer), suppression pour tous. Communautés : modifier, administrateurs, retirer des membres, délier un groupe, supprimer.
- Statuts : photos, vidéos, texte ; effacés automatiquement après 24 h ; vues ; blocage appliqué dans les deux sens.
- Compte : changement de numéro et suppression du compte (confirmés par code e-mail), déconnexion réellement effective côté serveur, sessions expirant après 90 jours d'inactivité.
- Appels : sonnerie, durée, historique (durée, refusé, sans réponse, manqué), messages d'erreur clairs.
- Sécurité : jeton média distinct de la session (plus de session dans les adresses), en-têtes de sécurité (CSP, anti-clic, etc.).
- Android : barre d'envoi qui ne sort plus de l'écran, zones tactiles agrandies.

## Limites connues
- Pas de notifications quand l'application est fermée (il faudrait des notifications « push »). Pas d'appels de groupe. Pas de chiffrement de bout en bout.
- Le numéro de téléphone n'est pas vérifié par SMS (choix du projet) : à garder en tête pour la confiance entre utilisateurs.
- Tout l'état est réécrit dans Supabase à chaque sauvegarde : adapté à un petit nombre d'utilisateurs.
