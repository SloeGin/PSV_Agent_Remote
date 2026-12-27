#!/bin/sh
# Usage: test/integration/run.sh [program of VS Code]
set -eu
cd "$(dirname "$0")/../.."
code=${1:-code}   # the program itself, such as "/Applications/Visual Studio Code.app/Contents/MacOS/Code"
home=$(mktemp -d /tmp/pv-XXXXXX)
end() { pkill -f "$home/hub/[0-9]" || :; sleep 1; rm -rf "${home:?}"; }
trap end EXIT
mkdir -p "$home/data/User"
echo '{"psvAgentRemote.autoStart":false,"telemetry.telemetryLevel":"off","update.mode":"none"}' > "$home/data/User/settings.json"
PSV_TEST_HOME=$home "$code" --user-data-dir "$home/data" --extensions-dir "$home/ext" --disable-workspace-trust --skip-welcome --skip-release-notes \
  --use-inmemory-secretstorage --extensionDevelopmentPath="$PWD" --extensionTestsPath="$PWD/test/integration/index.js" > "$home/log" 2>&1 || { tail -40 "$home/log"; exit 1; }
[ -f "$home/passed" ] || { tail -40 "$home/log"; exit 1; }
echo "passed in VS Code, Node $(cat "$home/passed")"
