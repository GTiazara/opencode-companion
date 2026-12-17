# OpenCode Prompt GUI

[English](README.md) | Français

OpenCode Prompt GUI ajoute un chat OpenCode à la barre latérale de VS Code et
VSCodium. Cette extension communautaire n'est pas affiliée à OpenCode.

## Prérequis

- VS Code ou VSCodium compatible avec l'API VS Code 1.102 ou supérieure.
- Un dossier de travail local ouvert et marqué comme fiable.
- Un service OpenCode local en version **stable 2.0.0 ou supérieure**, démarré
  avant d'ouvrir le chat :

  ```bash
  opencode service start
  ```

- Un modèle et, si nécessaire, un compte ou une clé configurés dans OpenCode.
  Pour connecter un fournisseur, utilisez `opencode auth login` dans un
  terminal. Ne partagez jamais vos clés dans le chat.

L'extension utilise le service OpenCode existant et ne le démarre, ne le
redémarre et ne l'arrête pas. Elle utilise le client officiel 2.3.2. L'API étant
expérimentale, les autres versions du service ne sont pas garanties
compatibles ; seule la version 2.3.2 a été testée.

## Utilisation

1. Installez l'extension et ouvrez un dossier local fiable.
2. Cliquez sur **OpenCode Prompt GUI** dans la barre latérale, ou lancez
   **OpenCode Prompt GUI: ouvrir le chat** depuis la palette de commandes.
3. Choisissez un modèle et envoyez votre message. Entrée envoie le message ;
   Maj+Entrée ajoute une ligne. Le bouton **+** crée une conversation.
4. Retrouvez les conversations dans la liste en haut du panneau. Pour en
   supprimer une, sélectionnez-la, cliquez sur la corbeille et confirmez.

Pendant une réponse, **Arrêter** interrompt l'exécution dans OpenCode et
conserve la réponse partielle. L'état d'exécution est distinct de la connexion.
Dépliez les étapes d'outils pour voir leur activité, ou le bloc de raisonnement
si le modèle en fournit un. L'arrêt n'annule pas les modifications de fichiers.

Les réponses terminées s'affichent en Markdown, avec coloration des blocs
de code pris en charge. **Copier le message** copie le texte d'origine ;
**Copier le code** copie uniquement le bloc. Remontez dans l'historique pour
lire sans être ramené en bas, puis utilisez **Aller en bas** pour reprendre
le suivi. **Réessayer la dernière demande** renvoie le dernier texte dans la
même conversation, sans remplacer la réponse précédente ni effacer le brouillon.

Les conversations et les modèles sont actualisés à la réouverture du panneau.
Le bouton d'actualisation permet aussi de les rafraîchir manuellement.

La suppression est définitive dans OpenCode : elle supprime aussi les
sous-conversations et interrompt toute exécution en cours. Elle n'annule pas
les modifications de fichiers déjà effectuées.

Dans un espace de travail multi-dossiers, la commande **OpenCode Prompt GUI:
choisir le dossier** permet de changer de dossier. L'interface suit la langue
de l'éditeur : français si elle est configurée en français, anglais sinon.

## Sécurité et confidentialité

L'extension communique avec le service OpenCode local. Selon votre configuration
OpenCode et le fournisseur de modèle choisi, vos messages et des éléments de
votre projet peuvent être transmis à ce fournisseur. Consultez ses conditions
avant utilisation.

OpenCode peut lire et modifier des fichiers ou exécuter des commandes selon sa
configuration et les permissions accordées. Vérifiez chaque demande
d'autorisation avant de l'accepter.

Dans un espace de travail non approuvé, l'historique reste consultable, mais
l'extension ne peut ni modifier une conversation ni répondre aux demandes
d'autorisation.

## Limites

- Les 100 conversations racines les plus récentes du dossier sont proposées.
- Les pièces jointes, les variantes de modèle, les formulaires interactifs et
  l'affichage détaillé des outils ne sont pas encore pris en charge.
- Les réponses sont affichées en texte brut. Un modèle présent dans la liste
  peut nécessiter une authentification auprès de son fournisseur.

## Développement et paquet local

L'activation et le cycle de vie du panneau restent dans [`src/extension.ts`](src/extension.ts).
Le [contrôleur](src/chatController.ts) orchestre les commandes et l'état d'exécution ;
l'[adaptateur OpenCode](src/openCodeGateway.ts) possède les appels SDK et la reconnexion.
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
request. Avant une publication, lancez aussi `npm run test:vsix` sous Linux
avec une session graphique, VS Code et OpenCode 2.3.2 installés. Ce test
construit et installe le VSIX dans un profil temporaire, démarre son propre
service OpenCode et vérifie la connexion sans envoyer de prompt. Il ne
nécessite pas de compte fournisseur. Utilisez `VSCODE_CLI`,
`VSCODE_EXECUTABLE` ou `OPENCODE_EXECUTABLE` si les exécutables ne sont pas
aux emplacements habituels.

Le fichier `.vsix` produit peut être installé dans VS Code ou VSCodium depuis
la palette : **Extensions: Install from VSIX...**. Pour lancer une fenêtre de
développement, ouvrez ce projet dans l'éditeur et appuyez sur F5.

Vous pouvez aussi installer le VSIX depuis un terminal, en remplaçant le nom du
fichier par celui du paquet généré :

```bash
code --install-extension ./opencode-companion-0.2.0.vsix
```

Ou avec VSCodium :

```bash
codium --install-extension ./opencode-companion-0.2.0.vsix
```

Exécutez la commande depuis le dossier contenant le VSIX.

## Licence

[MIT](LICENSE). Les mentions des dépendances sont fournies dans le paquet.
