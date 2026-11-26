#!/bin/sh
# Rebuilds the bundled font files from Shantell Sans (SIL OFL 1.1, https://github.com/arrowtype/shantell-sans):
# a static "informal" instance, subset to Latin, Latin Extended, Cyrillic, Greek and common symbols.
# Needs curl and uv (https://docs.astral.sh/uv/). Afterwards run: npm run fonts
set -e
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
base='https://github.com/google/fonts/raw/main/ofl/shantellsans'
curl -sL -o "$tmp/var.ttf" "$base/ShantellSans%5BBNCE,INFM,SPAC,wght%5D.ttf"
curl -sL -o packages/server/fonts/OFL.txt "$base/OFL.txt"
uvx --from fonttools fonttools varLib.instancer "$tmp/var.ttf" wght=650 INFM=100 BNCE=0 SPAC=0 -o "$tmp/inst.ttf"
ranges='U+0000-024F,U+0300-036F,U+0370-03FF,U+0400-04FF,U+1E00-1EFF,U+2000-206F,U+20A0-20BF,U+2122,U+2190-21FF,U+2200-22FF,U+25A0-25FF,U+2713-2717'
uvx --from fonttools pyftsubset "$tmp/inst.ttf" --unicodes="$ranges" --layout-features='kern,liga,calt,mark,mkmk,ccmp,locl' --output-file=packages/server/fonts/ShantellSans-Informal.ttf
uvx --from fonttools --with brotli pyftsubset "$tmp/inst.ttf" --unicodes="$ranges" --layout-features='kern,liga,calt,mark,mkmk,ccmp,locl' --flavor=woff2 --output-file=packages/server/fonts/ShantellSans-Informal.woff2
rm -rf "$tmp"
ls -la packages/server/fonts
