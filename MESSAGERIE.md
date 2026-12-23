# Nouvelles fonctions de messagerie de Bulle

| Fonction | Où ça se trouve | Service externe / clé |
|---|---|---|
| Épingler (3 max par conversation) | menu du message (touchez le message) → « Épingler » ; bandeau en haut | non |
| Messages temporaires 24 h, 7 j, 90 j | infos de la conversation → « Messages temporaires » (groupes : administrateurs) | non |
| Photos/vidéos à vue unique | 📎 → « Photo ou vidéo à vue unique » | non |
| Autocollants (16, originaux) | 😊 → onglet « Autocollants » | non |
| GIF | 😊 → onglet « GIF » | **clé GIPHY gratuite** (voir ci-dessous) |
| Transcription des vocaux | enregistrer un vocal : le texte reconnu apparaît, modifiable avant l'envoi | non (reconnaissance vocale du téléphone) |
| Traduction | menu du message → « Traduire » (messages et transcriptions) | MyMemory, gratuit, quota limité |
| Vitesse des vocaux 1× / 1,5× / 2× | bouton à côté du vocal | non |

## Configuration (facultative, aucune variable existante n'est modifiée)
- `GIPHY_API_KEY` : **seulement pour les GIF**. Créez une clé gratuite sur developers.giphy.com et ajoutez-la dans Render > Environment. Sans elle, l'onglet GIF affiche « non configurés » et tout le reste fonctionne. (Tenor a été arrêté le 30 juin 2026.)
- `MYMEMORY_EMAIL` (facultatif) : une adresse e-mail qui augmente le quota gratuit de traduction.

## Limites à connaître
- **Vue unique** : n'empêche pas une capture d'écran ; le média est effacé du serveur après consultation.
- **Transcription** : dépend de Chrome/Android (la reconnaissance vocale envoie l'audio à Google), peut échouer ou entrer en conflit avec l'enregistrement sur certains téléphones : le champ reste modifiable à la main. Un vocal reçu sans transcription ne peut pas être transcrit après coup.
- **Traduction** : service gratuit à quota quotidien limité, qualité moyenne ; le texte traduit transite par votre serveur puis par MyMemory ; rien n'est enregistré.
- **Messages temporaires** : seuls les NOUVEAUX messages disparaissent ; vérification chaque minute.
- Aucune de ces fonctions n'est chiffrée de bout en bout (le chiffrement de bout en bout n'est pas encore en place dans Bulle).

## Ce qui a été ajouté (rien n'est supprimé)
Nouveaux fichiers : `ext/messaging.js`, `public/ext-messaging.js`, `public/stickers/*.svg` (16). `server.js` : 13 petites insertions (aucune dans l'inscription, l'envoi d'e-mails, ni Supabase). `public/index.html` : 5 petites modifications. Si le module échoue au chargement, Bulle démarre quand même comme avant.

## Appliquer à votre version (avec Brevo)
Ne remplacez pas vos fichiers. Copiez les nouveaux fichiers puis appliquez le correctif sur une branche :
```sh
git checkout -b messagerie
git apply --check bulle-messagerie.patch && git apply bulle-messagerie.patch
```
Si `--check` signale une erreur, n'appliquez rien : le code de votre version diffère à cet endroit ; envoyez-moi le message d'erreur.
