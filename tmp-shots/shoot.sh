set -u
app=.build/dd/Build/Products/Debug-maccatalyst/Life.app
codesign --force --deep --sign - "$app"
mkdir -p "$PWD/out"
for dark in NO YES; do for width in 1200 800; do
  name="mac-$width-dark$dark"; dir=$(mktemp -d)
  "$app/Contents/MacOS/Life" -e2eScenario "$PWD/apps/ios/LifeE2E/scenarios/WT1.json" -e2eFixtures "$PWD/fixtures" -e2eDir "$dir" \
    -e2eClock 2026-11-18T10:00:00Z -e2ePaired a -e2eReset YES -e2eShoot "$PWD/out/$name" -e2eWidth $width -e2eDark $dark \
    -AppleLanguages '(en)' -AppleLocale en_US > "out/$name.log" 2>&1 &
  pid=$!
  sleep 6; echo 1 > "$dir/step"
  for _ in $(seq 40); do kill -0 $pid 2>/dev/null || break; sleep 1; done
  if kill -0 $pid 2>/dev/null; then echo "$name hung"; kill -9 $pid; fi
  wait $pid; echo "$name exit $?"; cp "$dir/calls.jsonl" "out/$name-calls.jsonl"
done; done
ls out
