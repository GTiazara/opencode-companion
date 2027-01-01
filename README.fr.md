# OpenCode Prompt GUI

[English](README.md) | Français

OpenCode Prompt GUI ajoute un chat OpenCode à la barre latérale de VS Code et
VSCodium. Cette extension communautaire n'est pas affiliée à OpenCode.

## Prérequis

**L'extension seule ne suffit pas.** Installez le CLI OpenCode (version
stable 2.0.0 ou supérieure) et démarrez son service local. L'extension peut
éventuellement démarrer un service local supervisé (désactivé par défaut) et
l'arrêter proprement ; sinon, démarrez le service vous-même. Utilisez VS Code
ou VSCodium compatible avec l'API VS Code 1.102 ou supérieure.

### 1. Installer le CLI OpenCode

Si OpenCode est déjà installé, passez à l'étape 2. Sinon, choisissez **une seule**
méthode dans la [documentation officielle d'OpenCode](https://opencode.ai/docs/#cli) :

| Méthode | Commande à exécuter dans un terminal |
| --- | --- |
| Script officiel (Bash) | `curl -fsSL https://opencode.ai/v2/install \| bash` |
| npm | `npm install -g @opencode/cli` |
| Homebrew | `brew install anomalyco/tap/opencode-v2` |
| Bun | `bun install -g --trust @opencode/cli` |

Sous Windows, téléchargez le binaire autonome depuis la documentation
officielle et ajoutez le dossier contenant `opencode.exe` au `PATH`.

### 2. Vérifier la version et le service

Dans VS Code ou VSCodium, ouvrez **Terminal → Nouveau terminal**, puis exécutez :

```bash
opencode --version
opencode service status
```

Si `opencode` est introuvable, vérifiez le `PATH` et relancez l'éditeur.
Si la version est 1.x, installez la v2. L'API est expérimentale. Le premier
service compatible vérifié est OpenCode 2.0.0 : le test de base a réussi avec
VS Code 1.151.0 et VSCodium 1.143.7. Le test complet des API facultatives a
réussi avec OpenCode 2.3.2 et VS Code 1.151.0 ; le test de base a aussi réussi
avec OpenCode 2.6.3 et VS Code 1.151.0. Les autres combinaisons ne sont pas
vérifiées.

Si le service est arrêté, démarrez-le dans ce même terminal et vérifiez son état :

```bash
opencode service start
opencode service status
```

Le service fonctionne en arrière-plan. Une fois qu'il est actif, vous pouvez
fermer le terminal et ouvrir ou rouvrir le panneau de chat.

### 3. Configurer un modèle

Choisissez un modèle disponible dans OpenCode. Si son fournisseur exige un
compte ou une clé API, exécutez `opencode auth login` dans un terminal et
suivez les instructions. Ne partagez jamais vos clés dans le chat.

### Service et diagnostic

Exécutez **OpenCode Prompt GUI : démarrer ou vérifier le service** depuis la
palette de commandes pour connaître l’état du service, sa version, son point de
terminaison et la version du CLI. Cette commande peut démarrer un service local
ou ouvrir le guide d’installation du CLI. **Afficher le diagnostic** écrit les
versions de l’extension, du SDK, du CLI et du service, les API facultatives
observées, le point de terminaison et l’état du flux d’événements dans le
panneau Sortie **OpenCode Prompt GUI**. Choisissez **Copier le diagnostic** pour
le partager.

Une fois connecté, le bouton d’alimentation dans l’en-tête du chat, près de la
ligne d’état, indique si le service fonctionne et permet de démarrer ou d’arrêter
le service local géré sans quitter le panneau. L’arrêt demande confirmation car
les conversations actives sont interrompues ; le chat efface ensuite son client
et son flux d’événements et reste arrêté jusqu’à ce que vous redémarriez le
service. Le bouton partage ses actions de démarrage, d’arrêt, de confirmation et
de dépannage avec les commandes de la palette et reste synchronisé après l’une
ou l’autre commande ou à la réouverture du panneau. Avec un point de terminaison
personnalisé, le bouton est désactivé et explique que l’extension ne peut pas
démarrer ni arrêter ce service. Les erreurs proposent les actions guide
d’installation et diagnostic.

À la connexion, l’extension sonde les API facultatives d’OpenCode. Un
avertissement localisé signale lorsque la version du service en cours n’a pas
été testée avec cette extension (les versions testées sont 2.0.x à 2.3.x ; les
versions stables plus récentes restent acceptées) ou lorsque des fonctions
facultatives comme les formulaires interactifs, les diffs ou la file de messages
sont indisponibles. L’avertissement disparaît lorsque la situation est résolue ou
que le service s’arrête, et le diagnostic inclut les API facultatives observées.

Dans les **Paramètres**, recherchez `opencodeCompanion` pour configurer le
chemin du CLI, un point de terminaison HTTP(S) facultatif, le démarrage
automatique, le modèle et l’agent par défaut, les notifications de fin et de
conversations en attente, le chargement automatique ou à la demande des diffs
et l’arrêt à la fermeture de
l’éditeur d’un service démarré par l’extension. Le démarrage et l’arrêt
automatiques sont désactivés par défaut. L’extension se connecte directement à un point de
terminaison personnalisé et ne peut pas démarrer ni arrêter son service. Le
chemin du CLI accepte un exécutable ou un lanceur `.cmd`/`.bat` ; laissez-le
vide pour utiliser `opencode` depuis le `PATH`. Le démarrage géré utilise un
port local éphémère afin de coexister avec d’autres instances d’OpenCode. Pour
corriger une erreur d’authentification fournisseur, exécutez
`opencode auth login` dans un terminal, puis réessayez.

## Utilisation

1. Installez l'extension et ouvrez un dossier d'espace de travail fiable, en
   local, à distance (Remote-SSH, WSL ou Dev Containers) ou dans un espace de
   travail virtuel.
2. Cliquez sur **OpenCode Prompt GUI** dans la barre latérale, ou lancez
   **OpenCode Prompt GUI: ouvrir le chat** depuis la palette de commandes.
3. Choisissez un agent depuis le bouton en haut du panneau. Les raccourcis
   **Build** et **Plan** du composeur modifient la même sélection quand ces
   modes sont disponibles. Choisissez aussi le modèle dans le composeur. Lorsqu'un
   modèle propose des variantes, chacune est listée après le modèle de base et
   affichée sous la forme `fournisseur / modèle (variante)`. La variante
   sélectionnée est conservée à la création, au changement ou à la restauration
   des conversations, dans les événements de modèle de session et comme modèle de
   repli ; le réglage `defaultModel` choisit le modèle de base et sa variante par
   défaut.
4. Le bouton **Historique** ouvre la liste des conversations. Les lignes dont
   une autre conversation attend une autorisation ou une réponse affichent un
   badge **Action requise**. **Afficher les conversations archivées** bascule
   vers les archives et **Charger plus de conversations** charge la page
   suivante lorsqu'OpenCode en signale une. La corbeille de chaque ligne
   supprime cette conversation après confirmation, sans avoir à l'ouvrir ; les
   lignes archivées proposent aussi un bouton de restauration. Le menu **⋯**
   permet de renommer, d'archiver ou de désarchiver, ou de supprimer la
   conversation sélectionnée. Le bouton **↻** actualise les conversations et
   les modèles. Le bouton **+** crée une conversation. Un seul menu peut être
   ouvert à la fois. Entrée envoie le message ; Maj+Entrée ajoute une ligne ;
   Échap ferme le menu ouvert ou arrête la réponse en cours.

Les instructions du projet et les skills sont chargées par OpenCode, pas par
cette extension. Placez les consignes dans un `AGENTS.md` à la racine de
l'espace de travail ; OpenCode peut aussi charger des fichiers d'instructions
imbriqués lorsqu'il explore ces dossiers. Les skills du projet sont découvertes
dans `.agents/skills/<id-de-skill>/SKILL.md` ou
`.opencode/skills/<id-de-skill>/SKILL.md`, puis chargées par OpenCode si elles
sont pertinentes. Le dossier de compatibilité documenté est `.agents` (avec
un « s ») ; configurez un autre chemin, comme `.agent/skills`, dans le
paramètre `skills` d'OpenCode. Voir la documentation OpenCode sur les
[instructions](https://opencode.ai/docs/instructions/) et les
[skills](https://opencode.ai/docs/skills/).

Quand l’agent s’arrête pour poser une question structurée, son formulaire
apparaît au-dessus de la conversation. Remplissez les champs puis cliquez sur
**Envoyer les réponses** pour continuer, ou sur **Annuler la question** pour
l’ignorer. Les questions en attente réapparaissent à la réouverture de la
conversation. Les services sans API de formulaires OpenCode restent utilisables,
mais ne peuvent pas afficher ces questions interactives.

Quand OpenCode demande une autorisation, choisissez **Autoriser une fois**,
**Toujours autoriser dans cette session**, **Toujours autoriser dans cet espace
de travail** ou **Refuser**. Les règles de session sont enregistrées sur la
conversation et les règles d’espace de travail demandent à OpenCode d’autoriser
toujours l’action. Si le service connecté ne propose pas l’API nécessaire,
l’action est refusée avec un message localisé. Une demande ou une question en
attente dans une conversation non sélectionnée affiche **Action requise** dans
l’historique et, si les notifications sont activées, permet d’ouvrir cette
conversation depuis la notification sans perturber la réponse active.

Si OpenCode fournit des instantanés, un panneau compact des fichiers modifiés
reste au-dessus du composeur avec le nombre de fichiers, le total des lignes
ajoutées et supprimées, ainsi que le statut, le dossier, les compteurs +/−,
l'état relu et les actions annuler/restaurer et ouvrir le diff de chaque fichier.
Utilisez son en-tête pour le replier ou le déplier, **Tout garder** pour marquer
tous les fichiers et blocs comme relus, et **Ouvrir les diffs** pour ouvrir tous
les diffs complets. Le panneau se charge en arrière-plan et reste masqué si
l'API de diff est indisponible. Dépliez **Fichiers modifiés** sous une réponse
pour voir uniquement les compteurs de cette réponse. **Examiner les modifications
de la conversation** affiche l'arborescence cumulative, ouvre les diffs complets
dans l'éditeur multi-fichiers natif de VS Code et permet de marquer un fichier
ou un bloc comme relu. Les décisions sont conservées séparément pour chaque
conversation et espace de travail.

Dans un dossier de confiance, **Annuler les changements du fichier** et
**Annuler les changements du bloc** restaurent le contenu ciblé après
confirmation. Pour les modifications de texte, Ctrl+Z dans l'éditeur annule
cette action. VS Code ne place pas les créations et suppressions de fichiers
dans la même pile Ctrl+Z : après leur annulation, utilisez **Restaurer les
changements du fichier** dans la revue pour rétablir l'état précédent. Cette
action est temporaire et n'écrase pas un fichier apparu ou modifié entre-temps.
L’état d’annulation stagé et les restaurations de revue en attente sont
enregistrés dans l’état d’espace de travail de VS Code pour le dossier et
restaurés au redémarrage de l’extension. Les entrées invalides ou obsolètes
sont effacées avec un message localisé, et une restauration qui ne peut plus
être appliquée de façon sûre est refusée explicitement.
Avant chaque action, l'extension vérifie le contenu actuel, y compris les
modifications non enregistrées ; elle refuse si le contenu ne correspond plus
à l'état attendu. Les diffs incomplets ou non textuels restent listés, mais ne
peuvent pas être ouverts ni annulés. Enregistrez vos fichiers et sauvegardez
vos changements avant la revue.

Pour les fichiers suivis, la revue de conversation dépend des instantanés OpenCode et
de diffs texte complets. La vue **Fichiers modifiés** reste limitée à une réponse ; la
revue de conversation regroupe les changements de toute la conversation.

La revue suit aussi les fichiers ignorés par `.gitignore` dans les dépôts Git, sans
dépendre des instantanés OpenCode. Dans un espace de travail situé dans un dépôt Git,
l'extension prend un instantané borné en mémoire avant chaque tour envoyé depuis le
panneau et le compare à la fin du tour. Les fichiers ignorés apparaissent dans
l'aperçu rapide, la revue de conversation et les listes par réponse avec un badge
**Ignoré par Git**. Les fichiers texte peuvent être ouverts dans le diff, relus et
annulés ou restaurés comme les autres changements lorsqu'ils n'ont été modifiés que
par des tours capturés consécutifs. Les changements binaires, non UTF-8, trop gros ou
discontinus restent listés, mais ne peuvent pas être annulés de façon sûre.
L'instantané est borné (200 fichiers, 100 par dossier, 4 000 entrées visitées,
512 Kio par fichier et 8 Mio de texte) et ignore `.git`, `.hg`, `.svn`, `node_modules`
et les liens symboliques.

Cet historique des fichiers ignorés reste en mémoire et est perdu au rechargement de
l'extension. Seuls les tours envoyés depuis l'extension sont capturés, y compris les
messages mis en file ou réorientés une fois délivrés. **Annuler les changements du
dernier tour** d'OpenCode ne restaure pas les fichiers ignorés ; utilisez les actions
de la revue. Hors dépôt Git ou si Git est indisponible, les fichiers ignorés ne sont
pas suivis.

Une icône de mise à jour apparaît dans la barre de titre du chat si le
Marketplace VS Code ou Open VSX propose une version stable plus récente.
Elle ouvre le panneau Extensions, sans installation automatique.

Pendant une réponse, **Arrêter** interrompt l'exécution dans OpenCode et
conserve la réponse partielle. L'état d'exécution est distinct de la connexion.
Dépliez les étapes d'outils pour voir leur activité, ou le bloc de raisonnement
si le modèle en fournit un. L'arrêt n'annule pas les modifications de fichiers.

Saisissez `/` pour rechercher les commandes OpenCode et les envoyer avec leurs
arguments. Pendant une réponse, Entrée met le message en attente ;
**Réorienter** demande à l'agent de changer de direction. Les messages en
attente apparaissent au-dessus du composeur et peuvent être annulés. Ces
fonctions nécessitent un service OpenCode compatible.

Les réponses terminées s'affichent en Markdown, avec coloration des blocs
de code pris en charge. **Copier le message** copie le texte d'origine ;
**Copier le code** copie uniquement le bloc. Remontez dans l'historique pour
lire sans être ramené en bas, puis utilisez **Aller en bas** pour reprendre
le suivi. **Réessayer la dernière demande** renvoie le dernier texte dans la
même conversation, sans remplacer la réponse précédente ni effacer le brouillon.

Le bouton **Ajouter du contexte** permet de joindre le fichier actif ou la
sélection de l’éditeur, ou de choisir des fichiers. Maintenez **Maj** en
glissant des fichiers depuis le gestionnaire de fichiers de votre système sur
le chat : le champ de saisie s’éclaire et affiche **Relâchez pour joindre**.
Vous pouvez aussi saisir `@` suivi d’un nom pour choisir un fichier de l’espace
de travail.
Dans l’Explorateur de VS Code ou de VSCodium, dépliez **Contexte OpenCode**
et déposez les fichiers sur la ligne de cette vue sans maintenir Maj. Le chat
s’ouvre et affiche une puce `@nom-du-fichier` pour chaque fichier joint, sans
modifier votre brouillon. Utilisez cette vue plutôt que de glisser les fichiers
depuis l’Explorateur directement sur le chat avec VS Code 1.140+ (voir Limites).
Chaque fichier joint apparaît sous forme de puce retirable avant l’envoi.
La limite est de huit éléments, avec un maximum de 1 Mo par fichier déposé.
Chaque conversation conserve son propre brouillon et ses pièces jointes,
enregistrés dans l’état d’espace de travail, restaurés à la fermeture ou à la
réouverture du panneau, et effacés après un envoi réussi ou la suppression de
la conversation.

Pour joindre une sortie de terminal, choisissez **Joindre la sortie du
terminal**, puis exécutez une commande dans le terminal intégré actif. Cette
capture ponctuelle nécessite l’intégration du shell et ne récupère que la
sortie de la prochaine commande (20 000 caractères maximum, attente limitée à
60 secondes). Les chemins de fichiers relatifs tels que `src/app.ts:12` dans
les réponses sont cliquables et ouvrent le fichier à la ligne indiquée, dans
l’espace de travail sélectionné.

Les conversations et les modèles sont actualisés à la réouverture du panneau.
Le bouton d'actualisation permet aussi de les rafraîchir manuellement.

La suppression est définitive dans OpenCode : elle supprime aussi les
sous-conversations et interrompt toute exécution en cours. Elle n'annule pas
les modifications de fichiers déjà effectuées.

Le champ de recherche de l'**Historique** retrouve les conversations par
titre. Le menu **⋯** permet aussi d'agir sur la conversation sélectionnée :
- **Bifurquer** la copie dans une nouvelle conversation.
- **Compacter** demande à OpenCode de résumer son contexte.
- **Exporter en Markdown** l'ouvre dans un éditeur non enregistré, sans le
  raisonnement ni les sorties d'outils.
- **Archiver** la retire des conversations récentes ; la notification propose
  **Annuler**, et les conversations archivées restent accessibles via
  **Afficher les conversations archivées**, où elles peuvent être ouvertes ou
  restaurées.

**Modifier**, sur l'un de vos messages, crée une bifurcation qui s'arrête
juste avant ce message. Le message et ses fichiers reviennent ensuite dans le
composeur. La conversation d'origine reste inchangée.

Sous l'état, le chat affiche les jetons et le coût de la conversation. Il
indique aussi la taille du contexte de la dernière réponse, comparée à la
limite du modèle. Si le panneau est masqué à la fin d'une réponse, une
notification permet d'ouvrir la conversation.

Remote-SSH, WSL, Dev Containers et les espaces de travail virtuels sont pris en
charge. L'extension accepte tous les schémas de dossier d'espace de travail et
suit l'espace de travail dans l'hôte d'extension distant. Les dossiers `file` et
`vscode-remote` utilisent les chemins du système de fichiers ; les dossiers
virtuels, comme les dépôts virtuels, utilisent l'API `workspace.fs` de VS Code et
un confinement par URI. Les brouillons, décisions de revue et restaurations en
attente sont indexés par URI de dossier pour les schémas non locaux, et les diffs,
annulations et restaurations de la revue utilisent `workspace.fs` dans les espaces
de travail virtuels. Les instantanés Git des fichiers ignorés s'appliquent
uniquement aux dossiers `file` et `vscode-remote` et sont ignorés dans les espaces
de travail virtuels.

Dans un espace de travail multi-dossiers, la commande **OpenCode Prompt GUI:
choisir le dossier** permet de changer de dossier. L'interface suit la langue
de l'éditeur : français si elle est configurée en français, anglais sinon.

## Sécurité et confidentialité

L'extension communique avec le service OpenCode local. Selon votre configuration
OpenCode et le fournisseur de modèle choisi, vos messages et des éléments de
votre projet peuvent être transmis à ce fournisseur. Consultez ses conditions
avant utilisation.
Les fichiers et sorties de terminal que vous joignez sont inclus dans le
message envoyé au modèle sélectionné. La capture du terminal ne commence
qu’après votre action et ne lit pas les commandes précédentes.

OpenCode peut lire et modifier des fichiers ou exécuter des commandes selon sa
configuration et les permissions accordées. Vérifiez chaque demande
d'autorisation avant de l'accepter. **Toujours autoriser dans cette session**
n’enregistre la règle que sur la conversation sélectionnée, tandis que
**Toujours autoriser dans cet espace de travail** répond avec la décision
d’autorisation permanente d’OpenCode pour l’espace de travail ; choisissez la
portée la plus étroite en cas de doute.

Dans un espace de travail non approuvé, l'historique reste consultable, mais
l'extension ne peut ni modifier une conversation ni répondre aux demandes
d'autorisation.

## Limites

- L’historique charge jusqu’à 100 conversations racines récentes ou archivées
  par page et propose **Charger plus de conversations** lorsqu’OpenCode signale
  une page suivante.
- Les pièces jointes sont limitées à huit éléments et 1 Mo par fichier déposé.
- La capture de terminal exige l’intégration du shell et ne peut joindre que la
  sortie d’une commande lancée après la demande de capture.
- La navigation au clavier et le focus visible ont été vérifiés dans VS Code
  avec les thèmes Dark Modern, Light Modern et High Contrast. Ce n'est ni un
  audit avec lecteur d'écran ni une déclaration de conformité WCAG.
- Les réponses terminées sont rendues en Markdown sûr avec coloration des
  langages de code pris en charge. Un modèle présent dans la liste peut
  nécessiter une authentification auprès de son fournisseur.
- Glisser des fichiers depuis l’Explorateur de VS Code directement dans le chat
  webview est bloqué par une régression amont de VS Code 1.140+ (Electron
  43.7.3+) : les glissements internes n’atteignent plus les iframes webview
  cross-site, même avec Maj
  ([microsoft/vscode#339036](https://github.com/microsoft/vscode/issues/339036),
  [#339278](https://github.com/microsoft/vscode/issues/339278)). Les gestionnaires
  d’URI Explorateur du webview dans `media/chat.js` restent en place pour le jour
  où [microsoft/vscode#344153](https://github.com/microsoft/vscode/pull/344153)
  sera livré. En attendant, déposez les fichiers sur **Contexte OpenCode** dans
  l’Explorateur, ou maintenez **Maj** en glissant les fichiers depuis le
  gestionnaire de fichiers du système.

## Développement et paquet local

L'activation et le cycle de vie du panneau restent dans [`src/extension.ts`](src/extension.ts),
le [gestionnaire de service](src/serviceManager.ts) possède l'état et les
transitions du service, et les [actions de service partagées](src/serviceActions.ts)
relient la palette de commandes et le panneau.
Le [contrôleur](src/chatController.ts) orchestre les commandes et l'état d'exécution ;
l'[adaptateur OpenCode](src/openCodeGateway.ts) possède les appels SDK, les capacités et la reconnexion.
La [gestion du contexte de fichiers](src/workspaceContext.ts) et la
[capture ponctuelle du terminal](src/terminalOutput.ts) isolent les API de l’IDE.
Le [template](src/chatWebview.ts) se charge des ressources et de la CSP.
Les [messages](media/chatProtocol.js) sont validés à la réception des deux côtés.
La [fusion de la transcription](media/transcriptState.js) ne dépend pas du DOM.

Avec Node.js 22 ou supérieur :

```bash
npm ci
npm test
npm run package
```

Pour le test de non-régression de bout en bout, lancez `npm run test:e2e` avec
VS Code installé et une session graphique disponible (ou un écran virtuel sous
Linux). Le test utilise `/usr/share/code/code` par défaut. Si VS Code est
installé ailleurs, indiquez son exécutable avec `VSCODE_EXECUTABLE`. Le profil
de l'éditeur et le serveur local sont réservés au test : aucune installation
d'OpenCode ni aucun compte fournisseur ne sont nécessaires.

GitHub Actions lance `npm test` et `npm run test:e2e` à chaque push et pull
request. Avant une publication, lancez aussi `npm run test:vsix` sur un poste
avec interface graphique, VS Code et OpenCode installés. Le profil `basic`
vérifie la découverte du service, la liste des modèles et l'envoi d'un prompt.
Le profil `full` (par défaut) construit et installe le VSIX dans un profil
temporaire, démarre un service OpenCode isolé et un modèle local déterministe,
puis vérifie la découverte et l'isolation des `AGENTS.md` et skills
`.agents/skills` de deux workspaces, l'usage des jetons, une compaction
manuelle et la notification de fin quand le panneau est masqué. Le profil
complet a été vérifié sous Windows avec OpenCode 2.3.2 et VS Code 1.151.0.
Cela vérifie la découverte et la transmission par OpenCode, pas le respect des
consignes par un vrai modèle. Aucun compte modèle externe ni clé API ne sont
nécessaires. Utilisez `VSCODE_CLI`, `VSCODE_EXECUTABLE` ou
`OPENCODE_EXECUTABLE` si les exécutables ne sont pas aux emplacements habituels.
Le profil `full`, utilisé par défaut, vérifie les API facultatives. Pour ne
vérifier que la connexion, la liste des modèles et l'envoi d'un prompt, définissez
`OPENCODE_TEST_PROFILE=basic` et `OPENCODE_VERSION` à la version exacte du
service. Définissez `VSCODE_CLI` et `VSCODE_EXECUTABLE` vers le CLI et
l'exécutable de l'éditeur (par exemple `codium.cmd` et `VSCodium.exe`) ;
`OPENCODE_EXECUTABLE` choisit le CLI OpenCode.

Le fichier `.vsix` produit peut être installé dans VS Code ou VSCodium depuis
la palette : **Extensions: Install from VSIX...**. Pour lancer une fenêtre de
développement, ouvrez ce projet dans l'éditeur et appuyez sur F5.

Vous pouvez aussi installer le VSIX depuis un terminal, en remplaçant le nom du
fichier par celui du paquet généré :

```bash
code --install-extension ./opencode-companion-0.6.0.vsix
```

Ou avec VSCodium :

```bash
codium --install-extension ./opencode-companion-0.6.0.vsix
```

Exécutez la commande depuis le dossier contenant le VSIX.

## Licence

[MIT](LICENSE). Les mentions des dépendances sont fournies dans le paquet.
