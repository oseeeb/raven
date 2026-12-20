#!/usr/bin/env bash
# Construit release/Raven-<version>-x64.msi à partir de release/win-unpacked (produit par electron-builder).
# Linux : nécessite wixl (paquet « wixl » de msitools). Sous Windows, utiliser la cible « msi » d'electron-builder.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
SRC=release/win-unpacked
[ -f "$SRC/Raven.exe" ] || { echo "Lancez d'abord : npm run dist:win" >&2; exit 1; }
WORK=$(mktemp -d)
ICON=$(ls release/.icon-ico/icon.ico 2>/dev/null || true)
[ -n "$ICON" ] || { echo "icône .ico introuvable (release/.icon-ico)" >&2; exit 1; }
# Composants générés pour chaque fichier de l'application.
(cd "$SRC" && find . -type f | sed 's|^\./||' | sort) | sed "s|^|$SRC/|" \
  | wixl-heat -p "$SRC/" --directory-ref INSTALLDIR --component-group RavenFiles --var var.SourceDir --win64 > "$WORK/files.wxs"
wixl -a x64 -D Win64=yes -D Version="$VERSION" -D SourceDir="$SRC" -D IconFile="$ICON" \
  -o "release/Raven-$VERSION-x64.msi" build/msi/Raven.wxs "$WORK/files.wxs"
rm -rf "$WORK"
ls -lh "release/Raven-$VERSION-x64.msi"
