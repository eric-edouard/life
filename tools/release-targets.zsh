typeset -a RELEASE_TARGETS=(mac phone relay web)
# Each lane's targets, and the program its own build runs as. The pattern starts at the program, so a shell or a test
# run that only mentions the path is no build (22 Dec 2026).
typeset -A LANE_TARGETS=(computer "mac relay web" phone "phone")
typeset -A LANE_BUILD=(
  computer '^([^ ]*/)?zsh ([^ ]*/)?tools/build-and-swap\.sh( |$)'
  phone '^([^ ]*/)?bun (run )?([^ ]*/)?scripts/(voice|release)/install-phone[^ ]*\.ts( |$)'
)
typeset -A RELEASE_CREDENTIALS=(
  check ""
  feed ""
  mac "LIFE_SIGN_IDENTITY OP_SERVICE_ACCOUNT_TOKEN LIFE_CATALYST_PROVISIONING_PROFILE LIFE_ALLOW_UNPROVISIONED_CATALYST LIFE_SKIP_CATALYST"
  phone "OP_SERVICE_ACCOUNT_TOKEN"
  relay "FLY_API_TOKEN FLY_ACCESS_TOKEN"
  web "FLY_API_TOKEN FLY_ACCESS_TOKEN"
)

# release-main.sh's pure parts, sourced by it and tested by scripts/release/release-targets.test.ts: which targets a diff
# touches, and the PRs its merges name. Both read stdin; the caller feeds a value it read whole (a pipe from git breaks on an early match).

# touches <target>: whether the file names on stdin need <target> released. Each relay's image is its own folder, less
# its tests (its Dockerfile copies nothing else; scripts/gates/imports.test.ts keeps it self-contained). The Mac app reads
# the push relay's wire (push.ts), never the web relay. The relays' second grep reads to the end (no -q): stopping at
# a first match would kill the first grep, which pipefail reads as "nothing".
touches() {
  case $1 in
  phone) grep -qE '^(apps/ios|assets/fonts)/' ;;
  relay) grep -vE '\.test\.ts$' | grep '^apps/push-relay/' >/dev/null ;;
  web) grep -vE '\.test\.ts$|/test-support/' | grep '^apps/web-relay/' >/dev/null ;;
  mac) grep -qvE '^(docs/|tools/|\.github/|\.claude/|apps/design/|apps/web-relay/|apps/(ios|android)/|apps/push-relay/(Dockerfile|fly\.toml|image/|\.dockerignore$))|\.md$' ;;
  esac
}

# pr_numbers: the PR numbers in the merge subjects on stdin, at most 30. A squash ends its subject with "(#n)", a merge
# starts it with "Merge pull request #n".
pr_numbers() { grep -oE '\(#[0-9]+\)$|^Merge pull request #[0-9]+' | grep -oE '[0-9]+' | head -30 }

# Pull request titles (stdin) as a phone build's news in plain words; `$1` keeps all Claude said, for the log. Its own
# environment: without USER, Claude can't find its sign-in in the Keychain and answers "OAuth session expired".
plain_notes() (
  typeset +x -m '*' >/dev/null; export HOME PATH USER LOGNAME
  titles=$(cat)
  cd /tmp && timeout -k 30 120 claude -p --model haiku "Rewrite these merged pull request titles as a short list of what's new in an iPhone app, for someone who isn't technical: plain words, no jargon, no numbers, one line each starting with '- ', only the changes a user could notice (or '- Fixes and polish' if none). Output only the list.

$titles" </dev/null 2>&1 | tee $1 | grep '^- '
)
