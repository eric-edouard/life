set -u
app=.build/dd/Build/Products/Debug-maccatalyst/Life.app
codesign --force --deep --sign - "$app"
mkdir -p out
shot() { # name width dark
  dir=$(mktemp -d)
  "$app/Contents/MacOS/Life" -e2eScenario "$PWD/apps/ios/LifeE2E/scenarios/A1.json" -e2eFixtures "$PWD/fixtures" -e2eDir "$dir" -e2eClock 2026-11-18T10:00:00Z \
    -e2eReset YES -e2eShoot "$PWD/out/$1" -e2eWidth "$2" -e2eDark "$3" -AppleLanguages '(en)' -AppleLocale en_US > "out/$1.log" 2>&1 &
  pid=$!
  for _ in $(seq 40); do kill -0 $pid 2>/dev/null || break; sleep 1; done
  if kill -0 $pid 2>/dev/null; then echo "$1 hung"; kill -9 $pid; fi
  wait $pid; echo "$1 exit $?"
}
for width in 1200 800; do for dark in NO YES; do shot "helper-$width-dark$dark" $width $dark; done; done
d="$HOME/Library/Application Support/Life/pairing"; mkdir -p "$d"; chmod 700 "$d"
python3 -c '
import os,socket,sys
os.chdir(sys.argv[1]); s=socket.socket(socket.AF_UNIX); s.bind("mac.sock"); os.chmod("mac.sock",0o600); s.listen(20)
while True: s.accept()[0].close()' "$d" & py=$!
sleep 1; shot host-1200-darkYES 1200 YES; kill $py
ls out
