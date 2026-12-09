# release-main.sh's pure parts, sourced by it and tested by scripts/release-targets.test.ts: which targets a diff
# touches, and the PRs its merges name. Both read stdin, so the caller pipes git's output in.

# touches <target> <.dockerignore text>: whether the file names on stdin need <target> released.
# The relay's image holds what the root .dockerignore lets through: each `!path` no later `path/*` line empties again
# (its leaves), plus .dockerignore itself and the relay's own folder (its Dockerfile and fly.toml, which fly reads from
# --config, not from the build context). The caller passes HEAD's .dockerignore, since a PR may add a leaf.
touches() {
  local -a lines leaves; local l
  lines=(${(f)2})
  for l in ${(M)lines:#!*}; do (( ${lines[(Ie)${l#!}/*]} )) || leaves+=(${${l#!}//./\\.}); done
  case $1 in
  phone) grep -q '^apps/voice/apps/ios/' ;;
  relay) grep -qE "^((${(j:|:)leaves}|\\.dockerignore)\$|apps/voice/apps/server/push-relay/)" ;;
  mac) grep -qvE '^(docs/|tools/|\.github/|\.claude/|apps/design/|apps/voice/apps/(ios|android)/|apps/voice/apps/server/push-relay/|\.dockerignore$)|\.md$' ;;
  esac
}

# pr_numbers: the PR numbers in the merge subjects on stdin, at most 30. A squash ends its subject with "(#n)", a merge
# starts it with "Merge pull request #n".
pr_numbers() { grep -oE '\(#[0-9]+\)$|^Merge pull request #[0-9]+' | grep -oE '[0-9]+' | head -30 }
