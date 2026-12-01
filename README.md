# STT Bench — i_transcript

Webapp 100 % navigateur pour enregistrer la voix et comparer côte à côte les
transcriptions de plusieurs modèles speech-to-text (Whisper, Voxtral, Scribe, Nova, GPT Transcribe…),
avec un nettoyage IA optionnel (orthographe, ponctuation) pour dicter des mails.
L'audio part directement du navigateur vers les APIs choisies ; les clés vivent dans le
`localStorage` local, aucun backend intermédiaire.

Site : https://lescientifik.github.io/i_transcript/

> **Ordre de grandeur** : avec **10 $ de crédits OpenRouter** et en utilisant
> exclusivement **Whisper Large V3 Turbo** (+ 5,5 % de frais OpenRouter), on
> transcrit entre **~237 heures** (provider Groq, 0,04 $/h) et **~790 heures**
> (provider DeepInfra, 0,012 $/h) d'audio, selon le provider vers lequel
> OpenRouter route la requête. Le coût réel de chaque transcription s'affiche
> dans l'app. Le post-processing IA (Haiku) ajoute une fraction de centime par
> dictée.

## Clé API OpenRouter

L'app ne contient aucun modèle ; elle relaie l'audio vers un fournisseur d'IA.
OpenRouter agrège la plupart des modèles supportés (Whisper, Voxtral, Gemini, GPT-4o)
sous une seule clé.

1. Créer un compte sur https://openrouter.ai/sign-up. Méthodes proposées : GitHub,
   Google, MetaMask, ou email + mot de passe. La connexion par passkey est dispo
   ensuite depuis l'écran de sign-in.
2. Ouvrir la page de gestion des clés : https://openrouter.ai/settings/keys
   (redirige vers `/workspaces/default/keys` une fois connecté).
3. Créer une nouvelle clé. Lui donner un nom (ex. `stt-bench`). Une limite de crédit
   par clé est proposée en option — pratique pour cloisonner un usage.
4. Copier la clé immédiatement (préfixe `sk-or-v1-…`) : elle n'est plus ré-affichée
   ensuite.
5. Approvisionner le compte sur https://openrouter.ai/settings/credits. Aucun minimum
   officiel et aucune obligation d'engagement sur le pay-as-you-go ; OpenRouter
   prélève 5,5 % de frais de plateforme en plus du prix provider. Cartes, AliPay et
   USDC acceptés. Une petite allocation gratuite est offerte pour tester, mais elle
   est très limitée.
6. Dans l'app, ouvrir les paramètres (touche `,`), section **API Keys**, sélectionner
   le provider **OpenRouter**, coller la clé, **Save**.

### Anthropic (optionnel, post-processing uniquement)

Si vous avez déjà une clé API Anthropic, le nettoyage IA (voir plus bas) l'utilise
directement — facturé sur votre compte Anthropic, sans consommer de crédits
OpenRouter. La transcription, elle, passe toujours par OpenRouter ou Mistral.

1. Créer une clé sur https://platform.claude.com/ (section **API Keys**).
2. Dans les paramètres de l'app, provider **Anthropic**, coller la clé (`sk-ant-…`),
   **Save**. Sur la page Upload : section **API Key — Anthropic (optional)**.

Quand une clé Anthropic est enregistrée, elle est prioritaire sur OpenRouter pour
le nettoyage ; la supprimer fait revenir automatiquement sur OpenRouter.

### Mistral (optionnel)

Pour appeler Voxtral via l'API Mistral directe au lieu d'OpenRouter :

1. Créer un compte sur https://console.mistral.ai/ et activer un moyen de paiement.
2. Générer une clé dans la section **API Keys** de la console.
3. Dans les paramètres de l'app, provider **Mistral**, coller la clé, **Save**.

## Utilisation

1. Ouvrir https://lescientifik.github.io/i_transcript/.
2. Dans les paramètres (`,`), cocher les modèles à comparer. Les modèles sans clé
   API valide restent grisés.
3. Choisir la langue (français par défaut, ou auto-détection).
4. **REC** (ou `F`) pour enregistrer, re-clic pour arrêter.
5. **Transcribe** (ou `Entrée`) lance tous les modèles cochés en parallèle.
6. Clic sur un résultat pour le copier. Avec un seul modèle sélectionné, `K` copie
   directement.

### Mode dictée

Cocher **Auto-transcribe and copy when recording stops** et ne garder qu'un seul
modèle : chaque enregistrement déclenche transcription + copie automatique. Pratique
pour dicter dans une autre application.

### Post-processing IA

La case **✨ AI cleanup** (à côté du bouton Transcribe, aussi sur la page Upload) fait
passer la transcription brute par un modèle Claude qui corrige l'orthographe, la
grammaire et la ponctuation, sans reformuler. Le texte corrigé est affiché et copié
(y compris en mode dictée) ; la transcription brute reste consultable sous chaque
résultat, avec le modèle utilisé.

**Case oubliée ?** Chaque résultat a un bouton **✨ clean up** (raccourci `L` en
mono-modèle, rebindable) ; sur la page Upload, bouton **✨ Clean up**. Une fois
nettoyé, le bouton devient **redo cleanup** : il repart de la transcription brute,
par exemple pour réessayer avec Sonnet.

**Modèle** (petit sélecteur à côté de la case, ou settings → AI post-processing) :

| Choix | Avec une clé Anthropic | Sinon (OpenRouter) |
| ----- | ---------------------- | ------------------ |
| Haiku (défaut) | dernier `claude-haiku-*` accessible à la clé (API Models d'Anthropic, vérifié une fois par jour ; repli `claude-haiku-5-5`) | `~anthropic/claude-haiku-latest` |
| Sonnet | dernier `claude-sonnet-*` (repli `claude-sonnet-5-5`) | `~anthropic/claude-sonnet-latest` |
| Custom | ID libre (settings) | ID libre (settings) |

Haiku suffit pour de la correction ; Sonnet (~20× plus cher) peut aider sur des
dictées longues ou très bruitées.

**Thinking** : effort **low** par défaut sur les deux voies (thinking adaptatif : à ce
niveau le modèle ne réfléchit que si nécessaire), modifiable en medium / high dans
les paramètres. La consigne de correction est aussi modifiable (bouton **Reset to
defaults**).

### Trim silences (Silero VAD)

L'option **Trim silences** active un VAD local (modèle dans le navigateur, aucun
upload supplémentaire) qui retire les blancs avant l'envoi. Économise quelques
centimes et limite les hallucinations de Whisper sur les passages muets.

## Raccourcis clavier

| Action                                | Touche par défaut |
| ------------------------------------- | ----------------- |
| Démarrer / arrêter l'enregistrement   | `F`               |
| Annuler l'enregistrement en cours     | `Z`               |
| Lancer la transcription               | `Entrée`          |
| Copier le résultat (mono-modèle)      | `K`               |
| Nettoyage IA après coup (mono-modèle) | `L`               |
| Ouvrir les paramètres                 | `,`               |

Tout est rebindable dans **settings → Keyboard shortcuts** : clic sur le champ, puis
frappe de la touche cible.

## Modèles et langues

**Via OpenRouter** : la liste est récupérée en direct au chargement de la page
(`GET /api/v1/models?output_modalities=transcription`, public, sans clé) : Whisper,
GPT Transcribe, Voxtral Transcribe, Scribe, Nova-3, Parakeet, Grok STT, etc. Le dernier
résultat est mis en cache local. Les multimodaux Voxtral Small 24B et Gemini 3.1 Flash
Lite restent listés en dur. Le modèle par défaut reste Whisper Large V3 Turbo.

**Via Mistral** : Voxtral Mini, Voxtral Small.

Le prix unitaire de chaque modèle figure dans la liste des paramètres. Pour les
modèles OpenRouter, c'est le prix du provider le moins cher (« from … ») : OpenRouter
peut router vers un provider plus cher. Un coût estimé apparaît au-dessus du bouton
REC dès qu'un audio est prêt ; après la transcription, chaque résultat affiche le coût
réel renvoyé par OpenRouter (et celui du nettoyage IA s'il est activé). Les modèles
facturés au token affichent « token-based » : pas d'estimation avant, coût réel après.

**Langues** : français, anglais, espagnol, allemand, italien, portugais, plus une
option auto-detect qui laisse le modèle deviner. La langue choisie (sélecteur à côté
de Transcribe, ou **settings → Transcription → Default language**) est envoyée comme
paramètre `language` à tous les modèles : OpenRouter la transmet à chaque provider.
Pour les multimodaux, elle est ajoutée au prompt. Forcer la langue évite les erreurs
d'auto-détection sur les dictées courtes.

**Vocabulary hint** (settings → Transcription) : noms propres, jargon… envoyés comme
`prompt` de contexte. Pris en compte par les modèles OpenAI (Whisper, GPT Transcribe),
Groq, Together, Qwen et AssemblyAI ; ignoré sans erreur par les autres.

## Sécurité

Les clés (OpenRouter, Mistral, Anthropic) sont stockées dans le `localStorage` du navigateur (et, si autorisé, dans
le Chrome Password Manager pour synchroniser entre appareils). Le trafic réseau se
limite au navigateur ↔ API du provider choisi (openrouter.ai, api.mistral.ai,
api.anthropic.com) — aucun backend `i_transcript`.

## Développement

```bash
git clone https://github.com/lescientifik/i_transcript.git
cd i_transcript && bunx serve .
```

HTML + JS ES modules, aucun build. Le port servi par `bunx serve` s'affiche dans le
terminal.
