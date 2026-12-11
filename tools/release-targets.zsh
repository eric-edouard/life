typeset -a RELEASE_TARGETS=(mac phone relay web)
typeset -A RELEASE_CREDENTIALS=(
  check ""
  mac "LIFE_SIGN_IDENTITY OP_SERVICE_ACCOUNT_TOKEN"
  phone "OP_SERVICE_ACCOUNT_TOKEN"
  relay "FLY_API_TOKEN FLY_ACCESS_TOKEN"
  web "FLY_API_TOKEN FLY_ACCESS_TOKEN"
)

# release-main.sh's pure parts, sourced by it and tested by scripts/release/release-targets.test.ts: which targets a diff
# touches, and the PRs its merges name. Both read stdin, so the caller pipes git's output in.

# touches <target>: whether the file names on stdin need <target> released. Each relay's image is its own folder, less
# its tests (its Dockerfile copies nothing else; scripts/gates/imports.test.ts keeps it self-contained). The Mac app reads
# the push relay's wire (push.ts), never the web relay.
touches() {
  case $1 in
  phone) grep -qE '^(apps/ios|assets/fonts)/' ;;
  relay) grep -vE '\.test\.ts$' | grep -q '^apps/push-relay/' ;;
  web) grep -vE '\.test\.ts$|/test-support/' | grep -q '^apps/web-relay/' ;;
  mac) grep -qvE '^(docs/|tools/|\.github/|\.claude/|apps/design/|apps/web-relay/|apps/(ios|android)/|apps/push-relay/(Dockerfile|fly\.toml|image/|\.dockerignore$))|\.md$' ;;
  esac
}

# pr_numbers: the PR numbers in the merge subjects on stdin, at most 30. A squash ends its subject with "(#n)", a merge
# starts it with "Merge pull request #n".
pr_numbers() { grep -oE '\(#[0-9]+\)$|^Merge pull request #[0-9]+' | grep -oE '[0-9]+' | head -30 }
