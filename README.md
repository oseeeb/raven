# Raven

Navigateur rapide et privé avec **proxy intégré**, **bloqueur de publicités** et **navigation privée**,
pour **Windows 10/11** et **Android 8+**.

| Plateforme | Dossier | Fichiers produits |
|------------|---------|-------------------|
| Windows | [`desktop/`](desktop) — Electron, TypeScript, React | `Raven-<version>-x64.msi`, `Raven-Setup-<version>.exe`, `Raven-<version>-portable.zip` |
| Android | [`android/`](android) — Kotlin, WebView système | `Raven-<version>.apk` |

## Installer

- **Windows** : lancez le `.msi` (ou le `.exe`). L'installation se fait pour l'utilisateur courant, sans droits
  administrateur. Les fichiers ne sont pas encore signés : Windows SmartScreen affiche un avertissement
  (« Informations complémentaires » puis « Exécuter quand même »).
- **Android** : ouvrez le `.apk` sur le téléphone et autorisez l'installation depuis cette source quand Android le demande.

Les fichiers sont publiés dans les **Releases** GitHub à chaque étiquette `v*` (voir `.github/workflows/build.yml`),
et disponibles comme artefacts de chaque exécution du workflow.

## Fonctions

- **Proxy** propre au navigateur (HTTP, HTTPS, SOCKS4, SOCKS5, avec identifiants), un geste pour l'activer, mode
  « Automatique » (serveur le plus rapide), test de latence / IP visible / pays, import de listes
  (`hôte:port:utilisateur:motdepasse`), exclusions, protection contre les fuites WebRTC. Mots de passe chiffrés
  (DPAPI sous Windows, Keystore sous Android).
- **Bloqueur** de publicités et de traqueurs (EasyList, EasyPrivacy), désactivable par site.
- **Navigation privée** : rien n'est conservé à la fermeture.
- Onglets, favoris, historique, téléchargements, recherche dans la page, thème clair/sombre, français/anglais.

## Développement

- Bureau : voir [docs/ENVIRONNEMENT_BUILD.md](docs/ENVIRONNEMENT_BUILD.md).
- Android :

```bash
cd android && ./gradlew testDebugUnitTest assembleRelease
```

### Signature Android

L'APK de version est signé avec la clé décrite par `android/keystore.properties` (non versionné) ou, en CI, par les
secrets `RAVEN_KEYSTORE_BASE64`, `RAVEN_KEYSTORE_PASSWORD`, `RAVEN_KEY_ALIAS` et `RAVEN_KEY_PASSWORD`. Gardez cette clé :
Android n'accepte une mise à jour que si elle est signée avec la même clé que la version installée.

Spécifications : [docs/SPECIFICATIONS_FONCTIONNELLES.md](docs/SPECIFICATIONS_FONCTIONNELLES.md).
