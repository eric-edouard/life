#!/bin/bash
# Remove abandoned bench test checkouts of this repo. Git keeps locked and dirty trees.
set -u
repo=${1:?repository required}
temp=$(cd "${TMPDIR:-/tmp}" && pwd -P) || exit 1
cwds=""
while IFS= read -r -d '' field; do
  case "$field" in
    'worktree '*) tree=${field#worktree } ;;
    detached)
      parent=${tree%/code}
      [[ "$tree" == "$parent/code" && "${parent%/*}" == "$temp" && ${parent##*/} =~ ^life-checkout-[[:alnum:]]{6}$ ]] || continue
      # A fixture runs for at most a minute. Leave it a whole day before considering removal.
      [ -n "$(find "$tree/.git" -type f -mmin +1440 -print 2>/dev/null)" ] || continue
      [ "$(cd "$tree" && pwd -P)" = "$tree" ] || continue
      [ -n "$cwds" ] || cwds=$(lsof -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
      [ -n "$cwds" ] || exit 1
      printf '%s\n' "$cwds" | awk -v p="$parent" '$0==p || index($0,p "/")==1 {used=1} END {exit !used}' && continue
      # Keep unique commits, and ignored files other than the fixture's dependencies and .env link.
      tip=$(git -C "$tree" rev-parse HEAD) || continue
      [ -n "$(git -C "$repo" for-each-ref --count=1 --contains="$tip" --format='%(refname)' refs/heads refs/remotes)" ] || continue
      ignored=$(git -C "$tree" ls-files --others --ignored --exclude-standard --directory --no-empty-directory) || continue
      [ ! -e "$tree/.env" ] || [ -L "$tree/.env" ] || continue
      if printf '%s\n' "$ignored" | grep -Ev '^$|^([^/]+/)*node_modules/$|^\.env$' >/dev/null; then continue; fi
      if git -C "$repo" -c status.showUntrackedFiles=all worktree remove "$tree"; then
        rmdir "$parent" 2>/dev/null || :
        echo "removed abandoned bench worktree $tree"
      fi ;;
  esac
done < <(git -C "$repo" worktree list --porcelain -z)
