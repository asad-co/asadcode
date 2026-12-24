#!/usr/bin/env bash
# Checks out the pinned VSCodium build scripts into ./vscodium and applies AsadCode on top.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
. ./versions.env

REPO=asad-co/asadcode

rm -rf vscodium
git init -q vscodium
git -C vscodium config core.autocrlf false
git -C vscodium fetch -q --depth 1 https://github.com/VSCodium/vscodium.git "${VSCODIUM_COMMIT}"
git -C vscodium checkout -q FETCH_HEAD

cp -R overlay/. vscodium/

cd vscodium

# product.json here is merged over VS Code's last, so these values win.
jq -s '.[0] * .[1]' product.json ../product.overrides.json > product.tmp
mv product.tmp product.json

# Rebrand what the scripts hardcode. "code-oss" -> our name in the .deb post-install
# script is also what stops the package from adding Microsoft's apt repository.
sed -i \
  -e "s#https://vscodium.com/img/vscodium.png#https://raw.githubusercontent.com/${REPO}/main/overlay/src/stable/resources/linux/code.png#g" \
  -e "s#https://www.vscodium.com/img/vscodium.png#https://raw.githubusercontent.com/${REPO}/main/overlay/src/stable/resources/linux/code.png#g" \
  -e "s#https://\(www\.\)\{0,1\}vscodium.com#https://github.com/${REPO}#g" \
  -e "s#VSCodium/vscodium/blob/master#${REPO}/blob/main#g" \
  -e "s#VSCodium/vscodium#${REPO}#g" \
  -e 's#VSCodium#AsadCode#g' \
  -e 's#vscodium#asadcode#g' \
  -e 's#codium#asadcode#g' \
  prepare_vscode.sh \
  src/stable/resources/linux/code.appdata.xml \
  src/stable/resources/linux/code.desktop \
  src/stable/resources/linux/code-url-handler.desktop \
  src/stable/resources/win32/VisualElementsManifest.xml

# No news feed on the welcome page.
echo '[]' > announcements-builtin.json
echo '[]' > announcements-extra.json

grep -q 's/code-oss/asadcode/' prepare_vscode.sh || { echo 'postinst rebrand missing' >&2; exit 1; }
if grep -in codium prepare_vscode.sh; then echo 'VSCodium branding left' >&2; exit 1; fi
echo "Assembled AsadCode ${RELEASE_VERSION} on VSCodium ${VSCODIUM_TAG}"
