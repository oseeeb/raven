# Spécifications fonctionnelles — Raven, navigateur pour Windows

> Version 0.4 — 20/12/2026 (ajout des groupes d'onglets, EF-26) — v0.3 du 22/11/2026 — Statut : **validé**, MVP en cours
> v0.2 : la cible passe d'Android à **Windows 10/11**. v0.3 : nom « Raven », décisions de la section 8.

## 1. Vision produit

Raven est un navigateur de bureau pour Windows, léger, rapide et respectueux de la vie privée,
inspiré des navigateurs « proxy » comme Pawxy. Son atout principal : un **proxy intégré activable
en un clic** qui change la localisation réseau du navigateur sans installer de VPN, combiné à un
**bloqueur de publicités** et un **mode privé** natifs.

### 1.1 Public cible
- Utilisateurs souhaitant accéder à des contenus géo-restreints ou contourner un filtrage réseau.
- Utilisateurs soucieux de leur vie privée (pas de traçage, pas de pub).
- Utilisateurs qui ne peuvent ou ne veulent pas installer de VPN (poste sans droits administrateur).

### 1.2 Principes
1. **Simplicité** : un bouton pour activer le proxy, aucune configuration obligatoire.
2. **Isolation** : le proxy ne concerne que Raven ; le reste du système n'est pas modifié.
3. **Confidentialité par défaut** : aucune télémétrie sans consentement, aucune donnée de navigation envoyée à nos serveurs.

## 2. Périmètre et découpage en versions

| Lot | Contenu | Priorité |
|-----|---------|----------|
| **MVP (v0.1)** | Navigation, onglets, barre d'adresse/recherche, proxy intégré, bloqueur de pubs, fenêtre privée, historique, favoris, téléchargements, paramètres de base, installateur Windows | Must |
| **v0.2** | Sélection fine du pays avec latence, exclusions proxy, restauration de session, mode sombre forcé, raccourcis clavier avancés, mises à jour automatiques | Should |
| **v0.3** | Lecteur vidéo flottant (picture-in-picture), mode lecture, import des favoris depuis Chrome/Edge/Firefox, gestionnaire de mots de passe | Could |

## 3. Exigences fonctionnelles

Notation : `EF-xx` = exigence fonctionnelle. Priorité **M** (Must), **S** (Should), **C** (Could).

### 3.1 Navigation web
| ID | Exigence | Prio |
|----|----------|------|
| EF-01 | Afficher les pages web avec le moteur Chromium embarqué. | M |
| EF-02 | Barre unifiée adresse/recherche : une URL valide est chargée, sinon une recherche est lancée avec le moteur choisi. | M |
| EF-03 | Boutons Précédent, Suivant, Recharger/Arrêter, Accueil ; boutons latéraux de la souris (précédent/suivant) pris en charge. | M |
| EF-04 | Indicateur de chargement et indicateur de sécurité (cadenas HTTPS / avertissement HTTP / erreur de certificat). | M |
| EF-05 | Suggestions de saisie issues de l'historique et des favoris. | S |
| EF-06 | Zoom par page (Ctrl + molette, Ctrl +/-/0), mémorisé par domaine. | M |
| EF-07 | Rechercher dans la page (Ctrl+F), imprimer (Ctrl+P), enregistrer la page, plein écran (F11). | S |
| EF-08 | Gestion des permissions web (caméra, micro, localisation, notifications) avec demande explicite et mémorisation par site. | M |
| EF-09 | Raven peut être défini comme navigateur par défaut de Windows (enregistrement des protocoles `http/https` et des fichiers `.html`). | M |
| EF-10 | Menu contextuel : ouvrir le lien dans un nouvel onglet / une fenêtre privée, copier le lien, enregistrer l'image, inspecter l'élément. | M |
| EF-11 | Lecture des médias courants (vidéo HTML5, audio) ; les contenus protégés par DRM (Netflix…) sont hors périmètre du MVP. | M |

### 3.2 Onglets et fenêtres
| ID | Exigence | Prio |
|----|----------|------|
| EF-20 | Barre d'onglets horizontale : ouvrir (Ctrl+T), fermer (Ctrl+W, clic molette), changer (Ctrl+Tab), réordonner par glisser-déposer. | M |
| EF-21 | Favicon, titre et indicateur de son sur chaque onglet ; bouton « couper le son ». | M |
| EF-22 | Rouvrir le dernier onglet fermé (Ctrl+Maj+T). | M |
| EF-23 | Plusieurs fenêtres ; détacher un onglet dans une nouvelle fenêtre. | S |
| EF-24 | Restauration de la session au redémarrage (option). | S |
| EF-25 | Épingler un onglet. | C |
| EF-26 | Groupes d'onglets : créer un groupe depuis un onglet, le nommer, choisir sa couleur, le réduire/développer, ajouter/retirer des onglets, dissocier ou fermer le groupe ; un onglet ouvert depuis un onglet groupé rejoint son groupe ; groupes restaurés avec la session. | S |

### 3.3 Proxy intégré (fonction phare)
| ID | Exigence | Prio |
|----|----------|------|
| EF-30 | Bouton « Proxy » dans la barre d'outils (1 clic pour activer/désactiver). | M |
| EF-31 | Panneau de serveurs par pays (drapeau, nom, latence). Choix « Automatique » = serveur le plus rapide. | M |
| EF-32 | Le proxy s'applique uniquement au trafic de Raven : aucun paramètre proxy système ni VPN modifié, aucun droit administrateur requis. | M |
| EF-33 | Changement de proxy à chaud, sans redémarrer le navigateur ; les connexions existantes sont fermées pour éviter les fuites. | M |
| EF-34 | Protocoles pris en charge : HTTP/HTTPS (CONNECT) et SOCKS5, avec authentification optionnelle. | M |
| EF-35 | Ajout manuel d'un proxy personnalisé (hôte, port, type, identifiants). | M |
| EF-36 | Indicateur permanent quand le proxy est actif (icône colorée + pays). | M |
| EF-37 | Protection contre les fuites WebRTC quand le proxy est actif (l'IP réelle ne doit pas être exposée). | M |
| EF-38 | En cas d'échec du serveur : message et proposition de basculer vers un autre serveur ou de désactiver. | S |
| EF-39 | Liste d'exclusions (domaines qui contournent le proxy) et proxy par fenêtre privée. | S |
| EF-40 | Affichage de l'adresse IP publique visible et du pays détecté. | S |

### 3.4 Bloqueur de publicités et anti-pistage
| ID | Exigence | Prio |
|----|----------|------|
| EF-50 | Blocage réseau des publicités et traqueurs à partir de listes au format EasyList / EasyPrivacy. | M |
| EF-51 | Activation globale + désactivation par site depuis la barre d'outils. | M |
| EF-52 | Compteur de pubs/traqueurs bloqués (page en cours et total). | S |
| EF-53 | Blocage des pop-ups non sollicitées (notification « pop-up bloquée » avec option d'autoriser). | M |
| EF-54 | Mise à jour automatique des listes de filtrage (hebdomadaire). | S |
| EF-55 | Masquage cosmétique des emplacements publicitaires (règles CSS `##`). | S |

### 3.5 Navigation privée
| ID | Exigence | Prio |
|----|----------|------|
| EF-60 | Fenêtre privée (Ctrl+Maj+N) au thème visuellement distinct. | M |
| EF-61 | Session de stockage en mémoire : aucun historique, cache, cookie ni donnée de formulaire conservé après fermeture. | M |
| EF-62 | Les fenêtres privées partagent une session entre elles mais jamais avec les fenêtres normales. | M |

### 3.6 Historique, favoris, page d'accueil
| ID | Exigence | Prio |
|----|----------|------|
| EF-70 | Historique (Ctrl+H) groupé par jour, avec recherche et suppression unitaire, par période ou totale. | M |
| EF-71 | Ajouter aux favoris (Ctrl+D) ; barre de favoris affichable (Ctrl+Maj+B) ; gestionnaire de favoris avec dossiers. | M |
| EF-72 | Page Nouvel onglet : champ de recherche, raccourcis (sites favoris / les plus visités), compteur de pubs bloquées, état du proxy. | M |
| EF-73 | Import/export des favoris au format HTML (Netscape). | S |

### 3.7 Téléchargements
| ID | Exigence | Prio |
|----|----------|------|
| EF-80 | Téléchargement avec progression, pause/reprise, annulation. | M |
| EF-81 | Panneau des téléchargements (Ctrl+J) : ouvrir le fichier, afficher dans le dossier, supprimer de la liste. | M |
| EF-82 | Dossier de téléchargement configurable, option « Toujours demander où enregistrer ». | M |
| EF-83 | Les téléchargements passent par le proxy actif. | M |

### 3.8 Paramètres
| ID | Exigence | Prio |
|----|----------|------|
| EF-90 | Moteur de recherche : Google, DuckDuckGo, Bing, Qwant, Startpage. | M |
| EF-91 | Page d'accueil / page de démarrage configurables. | M |
| EF-92 | Thème : clair / sombre / système Windows. | M |
| EF-93 | Effacer les données de navigation (Ctrl+Maj+Suppr) par catégorie et par période. | M |
| EF-94 | Activer/désactiver JavaScript, cookies tiers, « Do Not Track / GPC ». | S |
| EF-95 | Définir Raven comme navigateur par défaut (ouverture des réglages Windows « Applications par défaut »). | M |
| EF-96 | Langue de l'interface : français, anglais. | M |
| EF-97 | Mises à jour automatiques de l'application. | S |

## 4. Parcours utilisateur clés

1. **Installation et premier lancement** : installateur Windows (sans droits admin, installation par utilisateur) → écran de bienvenue (proxy, anti-pub, privé) → proposition de définir Raven par défaut → page Nouvel onglet.
2. **Accéder à un site bloqué** : clic sur l'icône proxy → « Automatique » ou un pays → l'icône passe au vert avec le drapeau → saisie de l'URL → la page se charge via le proxy.
3. **Navigation privée** : Ctrl+Maj+N → navigation → fermeture de la fenêtre → toutes les traces sont effacées.
4. **Télécharger un fichier** : clic sur un lien → téléchargement dans le dossier choisi → notification → ouverture depuis le panneau Téléchargements.

## 5. Interface (fenêtre principale)

```
┌───────────────────────────────────────────────────────────────────────┐
│ [onglet 1 ×] [onglet 2 ×] [+]                            ─  □  ✕     │  barre de titre personnalisée
├───────────────────────────────────────────────────────────────────────┤
│ ← → ⟳ ⌂ │ 🔒 https://exemple.com                 ☆ │ 🛡 12 │ 🌐 FR │ ⋮ │  barre d'outils
├───────────────────────────────────────────────────────────────────────┤
│ ★ Favori 1   ★ Favori 2   …                                           │  barre de favoris (option)
├───────────────────────────────────────────────────────────────────────┤
│                                                                       │
│                      contenu web (Chromium)                           │
│                                                                       │
└───────────────────────────────────────────────────────────────────────┘
🛡 = bloqueur (compteur) — 🌐 = proxy (pays actif) — ⋮ = menu principal
```

Pages internes (`raven://`) : Nouvel onglet, Historique, Favoris, Téléchargements, Paramètres, Proxy, À propos.

## 6. Exigences non fonctionnelles

| ID | Exigence |
|----|----------|
| ENF-01 | Windows 10 (21H2+) et Windows 11, x64 (ARM64 en option). |
| ENF-02 | Installateur `.exe` (NSIS) par utilisateur, sans droits administrateur ; version portable `.zip` en option. |
| ENF-03 | Démarrage à froid < 2 s ; mémoire < 400 Mo avec 5 onglets courants. |
| ENF-04 | Sécurité : contenu web isolé (`sandbox`, `contextIsolation`, aucun accès Node.js pour les pages), validation des certificats TLS. |
| ENF-05 | Identifiants de proxy chiffrés avec l'API Windows DPAPI (`safeStorage`). |
| ENF-06 | Aucune collecte de données de navigation ; politique de confidentialité intégrée. |
| ENF-07 | Accessibilité : navigation complète au clavier, compatibilité lecteur d'écran (Narrateur/NVDA), contrastes WCAG AA. |
| ENF-08 | Mises à jour de sécurité Chromium suivies : nouvelle version publiée au plus 4 semaines après une version majeure d'Electron. |
| ENF-09 | Exécutable signé (certificat de signature de code) pour éviter les alertes SmartScreen — requis avant diffusion publique. |

## 7. Choix techniques proposés

| Domaine | Choix | Justification |
|---------|-------|---------------|
| Socle | **Electron** (Chromium + Node.js) | Moteur Chromium embarqué et à jour ; APIs natives de proxy, de blocage réseau et de sessions isolées |
| Langage | TypeScript | Typage, maintenabilité |
| Interface (chrome du navigateur) | React + Vite | Barre d'onglets, panneaux et pages internes |
| Contenu web | `WebContentsView` (un par onglet) | API recommandée d'Electron pour intégrer plusieurs pages |
| Proxy | `session.setProxy()` + `closeAllConnections()` ; événement `login` pour l'authentification | Proxy propre au navigateur, changeable à chaud (EF-32, EF-33, EF-34) |
| Fuite WebRTC | `webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` | EF-37 |
| Anti-pub | `@ghostery/adblocker-electron` (listes EasyList/EasyPrivacy, règles cosmétiques) | Moteur éprouvé et performant |
| Navigation privée | Session `partition` non persistante (sans préfixe `persist:`) | Tout reste en mémoire (EF-61) |
| Stockage | SQLite via `node:sqlite` (intégré à Electron) pour l'historique, les favoris et les téléchargements ; JSON pour les préférences | Aucun module natif à compiler pour Windows |
| Packaging | electron-builder → installateur NSIS + portable | Build Windows possible depuis cet espace de travail Linux |
| Mises à jour | electron-updater | Mises à jour automatiques (EF-97) |

**Alternatives écartées** : Tauri / WebView2 (le proxy de WebView2 se fixe au lancement : pas de
changement à chaud, ce qui contredit EF-33) ; C#/WPF + WebView2 (même limite, et le build nécessite Windows).

## 8. Décisions (validées le 22/11/2026)

| Sujet | Décision |
|-------|----------|
| Source des serveurs proxy | Pour commencer, proxys **saisis ou importés par l'utilisateur** (HTTP, HTTPS, SOCKS4, SOCKS5, avec ou sans identifiants). Pas de liste publique intégrée : les proxys publics gratuits ne sont pas sûrs. Suggestion faite dans l'application : offre gratuite d'un fournisseur identifié (ex. Webshare : 10 proxys, 1 Go/mois), importable au format `hôte:port:utilisateur:motdepasse`. |
| Nom et logo | **Raven**, logo corbeau sur fond violet (`src/renderer/shared/raven.svg`). |
| Modèle économique | **Freemium** (hors MVP : la séparation gratuit/premium sera définie plus tard). |
| Distribution | **Site web** à construire (installateur `.exe` + version portable `.zip`). |
| Signature de code | **Pas pour le MVP** (Windows SmartScreen affichera un avertissement à l'installation). |

## 9. État du MVP (v0.1.0)

Deux applications : Windows (`desktop/`, Electron) et Android (`android/`, Kotlin + WebView système, reprenant les
fonctions principales : proxy, bloqueur, onglets privés, favoris, historique, téléchargements).

Windows :

Implémenté : EF-01 à EF-11 (sauf DRM), EF-20 à EF-24 (restauration de session en option), EF-30 à EF-40,
EF-50 à EF-55, EF-60 à EF-62, EF-70 à EF-73, EF-80 à EF-83, EF-90 à EF-96.
Non implémenté : EF-25 (onglets épinglés), EF-97 (mises à jour automatiques, en attente du site web).
