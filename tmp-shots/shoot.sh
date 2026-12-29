set -u
app=.build/dd/Build/Products/Debug-maccatalyst/Life.app
codesign --force --deep --sign - "$app"
mkdir -p "$PWD/out"
shot() { # name scenario link width dark
  dir=$(mktemp -d)
  "$app/Contents/MacOS/Life" -e2eScenario "$2" -e2eFixtures "$PWD/fixtures" -e2eDir "$dir" -e2eClock 2026-11-18T10:00:00Z \
    -e2ePaired a -e2eReset YES -e2eOpenURL "life://open?screen=$3" -e2eShoot "$PWD/out/$1" -e2eWidth "$4" -e2eDark "$5" \
    -settings.developer.shown YES -AppleLanguages '(en)' -AppleLocale en_US > "out/$1.log" 2>&1 &
  pid=$!
  for _ in $(seq 40); do kill -0 $pid 2>/dev/null || break; sleep 1; done
  if kill -0 $pid 2>/dev/null; then echo "$1 hung"; kill -9 $pid; fi
  wait $pid; echo "$1 exit $?"
}
all="$PWD/apps/ios/LifeE2E/scenarios/VB1SettingsPages.json"
for width in 1200 900; do
  for page in computer phone interruptions automation ai-usage privacy security; do
    for dark in NO YES; do
      shot "$page-$width-dark$dark" "$all" "settings/$page" $width $dark
    done
  done
  shot "changed-by-you-$width" "$all" settings/computer/defaults $width YES
done
for state in unread failed; do
  for page in computer ai-usage; do shot "$state-$page" "$PWD/tmp-shots/$state.json" "settings/$page" 1200 YES; done
done
ls out
