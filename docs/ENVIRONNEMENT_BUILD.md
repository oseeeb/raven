# Environnement de build

Les commandes `npm` ci-dessous se lancent dans `desktop/`.

## Bureau (Linux → Windows)

| Outil | Version | Rôle |
|-------|---------|------|
| Node.js / npm | 22.x / 10.x | Exécution et dépendances |
| Electron | 45.4.1 | Socle du navigateur (Chromium + Node.js) |
| electron-builder | 26.18 | Installateur NSIS + zip portable |
| Vite + React | 8.3 / 19.3 | Interface (barre du navigateur, pages `raven://`) |
| esbuild | 0.28 | Processus principal et preloads |
| Wine (système) | 9.0 (`wine64`, `wine32:i386`) | Requis par electron-builder pour l'installateur NSIS |
| Xvfb + ImageMagick | — | Tests de bout en bout et captures d'écran |

## Commandes

```bash
npm install
```

```bash
npm run typecheck
```

```bash
npm run test:smoke
```

```bash
npm run dist:win
```

```bash
npm run dist:msi
```

`dist:win` produit dans `release/` : `Raven-Setup-<version>.exe` (installateur par utilisateur, sans droits
administrateur) et `Raven-<version>-portable.zip`. `dist:msi` construit ensuite `Raven-<version>-x64.msi` à partir de
`release/win-unpacked` avec `wixl` (msitools), car WiX (utilisé par electron-builder) exige .NET/Wine Mono.

## Pièges connus de ce conteneur

1. `USE_SYSTEM_WINE=true` est obligatoire : le Wine téléchargé par electron-builder plante (`free(): invalid pointer`).
2. Retirer `TMPDIR` (`env -u TMPDIR`) : avec `TMPDIR` défini, Wine plante au démarrage.
3. `"publish": []` dans la configuration tant qu'aucun serveur de mise à jour n'existe.
4. Le réseau de l'environnement n'autorise pas les sites web ordinaires : le test de bout en bout utilise donc un
   mini-site, un proxy HTTP et un proxy SOCKS5 **locaux** (`tests/smoke.cjs`).
5. Le conteneur est éphémère ; pour réinstaller Wine, NSIS, Xvfb :

```bash
dpkg --add-architecture i386 && apt-get update && apt-get install -y wine64 wine32:i386 nsis xvfb imagemagick wixl
```

## Android

| Outil | Version |
|-------|---------|
| JDK | 21 (cible Java 17) |
| Gradle (wrapper) | 8.14.3 |
| Android Gradle Plugin | 8.13.2 |
| Kotlin | 2.2.21 |
| SDK | compileSdk 36, targetSdk 35, minSdk 26 |

Le SDK est attendu dans `/opt/android-sdk` (fichier `android/local.properties`, non versionné) ou via `ANDROID_HOME`.
`node android/scripts/update-blocklist.mjs` régénère la liste de blocage (`app/src/main/assets/blocklist.txt`).
Pas d'émulateur dans ce conteneur (pas de KVM) : l'interface Android n'est vérifiée que par la compilation, lint et
les tests unitaires du code réseau (`NetworkTest`).
