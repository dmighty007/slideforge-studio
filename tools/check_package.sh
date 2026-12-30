#!/usr/bin/env bash
# Installs the built wheel (dist/) into an environment of its own, as a user would, and starts it from there:
#   bash tools/check_package.sh 0.8.5
# Fails when the version is not the one given, or the editor or one of its scripts is not served.
set -euo pipefail

version=$1
wheel=$(realpath dist/slideforge_studio-"$version"-py3-none-any.whl)
work=$(mktemp -d)
server=
trap '[ -z "$server" ] || kill "$server" 2>/dev/null || true; rm -rf "$work"' EXIT

python3 -m venv "$work/env"
"$work/env/bin/pip" install --quiet "$wheel"
cd "$work" # not the checkout, whose files it would find instead of its own
test "$(env/bin/slidehelix --version)" = "SlideHelix $version"
test "$(env/bin/slideforge --version)" = "SlideHelix $version" # its name until 0.9.1

SLIDEFORGE_NO_UPDATE_CHECK=1 env/bin/slidehelix --no-open --data-dir "$work/data" > log 2>&1 &
server=$!
for _ in {1..60}; do
    grep -q 'running at' log && break
    sleep 0.5
done
url=$(grep -o 'http://127.0.0.1:[0-9]*/?token=[^ ]*' log | head -1) || { cat log; exit 1; }
curl --fail --silent --show-error --location --cookie-jar jar "$url" > page.html
script=$(grep -o 'js/core/main\.js[^"]*' page.html | head -1)
curl --fail --silent --show-error --cookie jar "${url%%\?*}$script" > /dev/null
curl --fail --silent --show-error --cookie jar "${url%%\?*}api/presentations/" > /dev/null
echo "SlideHelix $version installs and starts."
