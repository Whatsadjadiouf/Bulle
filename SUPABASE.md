# Bulle sur Supabase (base de données + fichiers)

En production, Bulle ne dépend plus du disque de Render : l'état (comptes, discussions, messages…) est dans la table
`public.bulle_state` (ligne `id='main'`, colonne JSONB `data`) et les fichiers sont dans le bucket **privé** `bulle-files`.

## Variables d'environnement à configurer sur Render (Dashboard > votre service > Environment)

| Variable | Valeur | Remarque |
|---|---|---|
| `NODE_ENV` | `production` | Active les protections : démarrage refusé sans Supabase, aucune écriture sur le disque. |
| `SUPABASE_URL` | `https://xxxx.supabase.co` | Supabase > Project Settings > API > Project URL. Doit commencer par `https://`. |
| `SUPABASE_SERVICE_ROLE_KEY` | clé **service_role** | Supabase > Project Settings > API Keys. **Secret** : uniquement ici, jamais dans le code, Git, ni le navigateur. |
| `SUPABASE_BUCKET` | `bulle-files` | Facultatif (valeur par défaut `bulle-files`). |
| `RESEND_API_KEY`, `MAIL_FROM`, `OTP_SECRET`, `TURN_*` | inchangées | Voir README.md. |

Ne PAS définir `DATA_FILE` ni `UPLOAD_DIR`, et ne pas attacher de disque : ils ne servent plus en production.
`SUPABASE_ALLOW_INSECURE_HTTP=1` existe pour les tests locaux uniquement : ne jamais l'activer sur Render.

## Préparation côté Supabase (SQL Editor)

```sql
-- la ligne principale (à créer une seule fois ; ne fait rien si elle existe déjà)
insert into public.bulle_state (id, data) values ('main', '{}'::jsonb) on conflict (id) do nothing;

-- IMPORTANT : cette table contient les jetons de session et le secret des codes e-mail.
-- Activez la sécurité par ligne SANS aucune politique : seule la clé service_role (serveur) peut y accéder.
alter table public.bulle_state enable row level security;
```

Bucket `bulle-files` (Storage) : **Private** (ne jamais le passer en public). Dans ses réglages, mettez la limite de taille
à au moins 50 Mo (52428800 octets, limite des vidéos de Bulle ; le plan gratuit Supabase plafonne à 50 Mo) et laissez la liste
des types MIME vide (ou autorisez : image/*, video/*, audio/*, application/pdf, documents Office/OpenDocument, text/plain, text/csv, application/rtf).

## Comportement

- Démarrage : le serveur charge d'abord la ligne `main`, puis seulement ensuite écoute les connexions. Si Supabase est injoignable,
  refuse la clé, ou si la ligne `main` est absente ou invalide, il s'arrête avec un message explicite : **il ne démarre jamais avec une base vide**.
- Sauvegarde : tout l'objet `db` est écrit dans `data`. Les écritures sont **sérialisées** (une seule à la fois, toujours l'état le plus récent) :
  pas d'écriture concurrente, pas de perte. En cas d'échec, nouvel essai toutes les 3 s (visible dans les journaux). À l'arrêt (SIGTERM,
  redéploiement) une sauvegarde finale est faite avant la sortie.
- Fichiers : envoyés dans le bucket sous `<identifiant>.<extension>` (même identifiant que dans `db.files`). Lecture et suppression passent
  par le serveur, qui contrôle les droits (propriétaire, membre de la discussion, avatar) et gère les requêtes `Range` (vidéo/audio).
  Une suppression refusée par Supabase est mémorisée (`db.trash`) et réessayée (au démarrage puis toutes les 10 min).
- Développement (`NODE_ENV` différent de `production`, hors Render) : sans variables Supabase, repli sur des fichiers locaux
  (`data.json`, `uploads/`). Avec les variables Supabase, la base est dans Supabase et une copie de secours locale `data.json` est écrite en plus.
- Les journaux n'affichent jamais la clé (elle est masquée par `***` dans les messages d'erreur).

## Limites à connaître

- Tout `db` est réécrit à chaque sauvegarde : adapté à un petit nombre d'utilisateurs. Plus tard, passer à des tables normalisées.
- Les fichiers sont gardés en mémoire pendant l'envoi (jusqu'à 50 Mo × 4 envois simultanés) : prévoir une instance Render d'au moins 512 Mo.
- Ces comportements ont été testés contre une **imitation locale** des API Supabase (REST et Storage), pas contre votre projet Supabase réel.
  Faites un premier essai réel : inscription, envoi d'une photo, redémarrage du service, vérification que tout est encore là.

## Reprendre les données existantes (sur le disque Render)

Si vous avez un `data.json` et un dossier `uploads/` à conserver, importez-les avant la mise en production (remplacez les valeurs ; ne collez pas la clé dans un fichier versionné) :

```sh
export SUPABASE_URL="https://xxxx.supabase.co"; export KEY="<service_role>"
# 1) base : {"id":"main","data":<contenu de data.json>}
node -e 'const fs=require("fs");fs.writeFileSync("payload.json",JSON.stringify({id:"main",data:JSON.parse(fs.readFileSync("data.json"))}))'
curl -X POST "$SUPABASE_URL/rest/v1/bulle_state?on_conflict=id" -H "apikey: $KEY" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" -H "Prefer: resolution=merge-duplicates" --data-binary @payload.json
# 2) fichiers : chaque fichier de uploads/ avec le MÊME nom
for f in uploads/*; do n=$(basename "$f"); curl -X POST "$SUPABASE_URL/storage/v1/object/bulle-files/$n" \
  -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H "Content-Type: application/octet-stream" --data-binary @"$f"; done
```
(Ces commandes n'ont pas été exécutées contre un vrai Supabase ; vérifiez le résultat dans le tableau de bord.)
