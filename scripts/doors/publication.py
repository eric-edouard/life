"""Serialize participating writes to main and production across worktrees.

main, where builders land: a reviewed PR squash with no landing check, a checked direct push of prose or tests, or
the promoter's merge of production into main (`sync`).
production, what releases ship: only the promoter's fast-forward to a verified main snapshot, or to a repaired batch's
snapshot plus its picked main fixes (`promote`), or an emergency PR through the full landing check.
Each target has its own lock and recovery record, so an uncertain production write pauses only production."""
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
LAND_CHECK = ("bun", "run", "check", "--unless-passed")
DOOR = ("bun", str(ROOT / "scripts/doors/merge-pr.ts"))
DOOR_MEASURE = ("bun", str(ROOT / "scripts/doors/door-measure.ts"))
VERIFIED_SQUASH = re.compile(r"\bVerified remote squash ([0-9a-f]{40})\b", re.IGNORECASE)
# merge-pr.ts's MERGE_REFUSED_EXIT: GitHub answered the one merge request with a refusal and the PR is still unmerged.
MERGE_REFUSED_EXIT = 86
MERGEABLE_RETRIES = 2
MERGEABLE_RETRY_DELAY = 2
FETCH_TRIES = 5


def read(*args):
    return subprocess.check_output(args, text=True).strip()


def git(*args):
    return read("git", *args)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def record(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data) + "\n")
    temp.replace(path)


TARGETS = ("main", "production")


def fetch(branch):
    command = ["git", "fetch", "--quiet", "--no-prune", "origin", f"+refs/heads/{branch}:refs/remotes/origin/{branch}"]
    for left in reversed(range(FETCH_TRIES)):
        fetched = subprocess.run(command, stderr=subprocess.PIPE, text=True)
        # Worktrees share this ref: another agent's fetch at the same moment refuses this one. Anything else fails at once.
        if fetched.returncode == 0 or left == 0 or "cannot lock ref" not in fetched.stderr:
            break
    if fetched.returncode != 0:
        sys.stderr.write(fetched.stderr)
        fetched.check_returncode()
    return git("rev-parse", f"refs/remotes/origin/{branch}")


def fetch_main():
    return fetch("main")


def common_dir():
    return Path(git("rev-parse", "--path-format=absolute", "--git-common-dir"))


def files_of(branch):
    """The lock and recovery record for one target branch."""
    suffix = "" if branch == "main" else f"-{branch}"
    common = common_dir()
    return common / f"life-publication{suffix}.lock", common / f"life-publication{suffix}.json"


def is_paused(name):
    return (common_dir() / f"life-{name}-paused").exists()


def contains(base, head):
    return subprocess.run(["git", "merge-base", "--is-ancestor", base, head]).returncode == 0


def inspect_range(attempt, mode, branch="main"):
    subprocess.run(["bun", str(ROOT / "scripts/gates/outgoing.ts"), mode],
                   input=f"HEAD {attempt['head']} refs/heads/{branch} {attempt['base']}\n", text=True, check=True)


def snapshot():
    require(not git("status", "--porcelain", "--untracked-files=normal"), "Commit or set aside local changes first.")
    return dict(head=git("rev-parse", "HEAD"), tree=git("rev-parse", "HEAD^{tree}"))


def push(path, attempt, fd, branch="main"):
    """One write with an expected old value. The remote is read even on failure: a lost response may have landed."""
    head, base = attempt["head"], attempt["base"]
    record(path, {**attempt, "phase": "publishing"})
    pushed = subprocess.run(["git", "push", f"--force-with-lease=refs/heads/{branch}:{base}", "origin",
                             f"{head}:refs/heads/{branch}"], pass_fds=(fd,),
                            env={**os.environ, "LIFE_PUSH_ATTEMPT": attempt["attempt"]})
    remote = fetch(branch)
    if pushed.returncode != 0 and remote == base:
        path.unlink()
        raise SystemExit(f"Push refused. {branch} is unchanged.")
    require(contains(head, remote), f"Unconfirmed push. Reconcile {path} before retrying.")
    print(f"Verified {head} on origin/{branch}")


def direct(path, attempt, fd):
    head, base = attempt["head"], attempt["base"]
    require(contains(base, head), "Refresh this branch on origin/main before pushing.")
    if head == base:
        print("Already on main.")
        return
    inspect_range(attempt, "--direct")
    push(path, attempt, fd)


REPO_URL_RE = re.compile(
    r"^(?:(?:https?|ssh)://[^/]+/|[^@/\s]+@[^:/\s]+:)([\w.-]+/[\w.-]+?)(?:\.git)?/?$"
)
OWNER_REPO_RE = re.compile(r"^[\w.-]+/[\w.-]+$")


def parse_repository(url):
    match = REPO_URL_RE.match(url.strip())
    return match.group(1) if match else None


def read_repository():
    env_repo = os.environ.get("GH_REPO", "").strip()
    if OWNER_REPO_RE.fullmatch(env_repo):
        return env_repo
    res = subprocess.run(["git", "remote", "get-url", "origin"], capture_output=True, text=True)
    if res.returncode == 0:
        parsed = parse_repository(res.stdout)
        if parsed:
            return parsed
    require(False, "Could not determine GitHub owner/repo from GH_REPO or git remote origin.")


def flatten_reviews(payload):
    if not isinstance(payload, list):
        return []
    out = []
    for item in payload:
        if isinstance(item, list):
            out.extend(item)
        else:
            out.append(item)
    return out


def review_decision_of(reviews):
    latest = {}
    for idx, review in enumerate(flatten_reviews(reviews)):
        if not isinstance(review, dict):
            continue
        state = str(review.get("state") or "").upper()
        if state not in ("APPROVED", "CHANGES_REQUESTED", "DISMISSED"):
            continue
        user = review.get("user")
        login = user.get("login") if isinstance(user, dict) else None
        key = login.lower() if isinstance(login, str) and login else f"__anon_{idx}"
        latest[key] = state
    return "CHANGES_REQUESTED" if "CHANGES_REQUESTED" in latest.values() else ""


def map_rest_pr(raw, reviews=()):
    raw_state = str(raw.get("state") or "").lower()
    if raw_state == "open":
        state = "OPEN"
    elif raw_state == "closed":
        state = "MERGED" if raw.get("merged") is True else "CLOSED"
    else:
        state = raw_state.upper()
    head = raw.get("head") if isinstance(raw.get("head"), dict) else {}
    base = raw.get("base") if isinstance(raw.get("base"), dict) else {}
    head_repo = (head.get("repo") or {}).get("full_name") if isinstance(head.get("repo"), dict) else None
    base_repo = (base.get("repo") or {}).get("full_name") if isinstance(base.get("repo"), dict) else None
    is_cross_repo = not head_repo or not base_repo or head_repo.lower() != base_repo.lower()
    mergeable_raw = raw.get("mergeable")
    if mergeable_raw is True:
        mergeable = "MERGEABLE"
    elif mergeable_raw is False:
        mergeable = "CONFLICTING"
    else:
        mergeable = "UNKNOWN"
    labels = [
        {"name": label["name"]}
        for label in (raw.get("labels") or [])
        if isinstance(label, dict) and isinstance(label.get("name"), str)
    ]
    return {
        "state": state,
        "isCrossRepository": is_cross_repo,
        "baseRefName": base.get("ref") or "",
        "baseRefOid": base.get("sha") or "",
        "headRefName": head.get("ref") or "",
        "headRefOid": head.get("sha") or "",
        "isDraft": bool(raw.get("draft")),
        "reviewDecision": review_decision_of(reviews),
        "labels": labels,
        "mergeable": mergeable,
        "body": raw.get("body") or "",
    }


def current_branch():
    res = subprocess.run(["git", "symbolic-ref", "--quiet", "--short", "HEAD"], capture_output=True, text=True)
    return res.stdout.strip() if res.returncode == 0 else None


def is_clean_at(head):
    return not git("status", "--porcelain", "--untracked-files=normal") and git("rev-parse", "HEAD") == head


def require_clean_door(base, head, target):
    # The door runs from this checkout, so what it runs must be reviewed code: the whole tracked tree is
    # origin/<target>'s or the PR head's, never an edited or stale copy of policy, scrub or door code.
    # Untracked files count too (one could shadow a module the door imports).
    dirty = git("status", "--porcelain", "--untracked-files=normal")
    require(not dirty, "Commit or set aside local changes in this checkout before merging.")
    require(any(subprocess.run(["git", "diff", "--quiet", commit]).returncode == 0 for commit in (base, head)),
            f"This checkout is neither origin/{target} nor the PR head. Refresh it (git pull --ff-only) and retry.")


def read_pr_raw(pr):
    repo = read_repository()
    return json.loads(read("gh", "api", f"repos/{repo}/pulls/{pr}"))


def read_pr(pr):
    repo = read_repository()
    raw = json.loads(read("gh", "api", f"repos/{repo}/pulls/{pr}"))
    reviews = json.loads(read("gh", "api", "--paginate", "--slurp", f"repos/{repo}/pulls/{pr}/reviews"))
    return map_rest_pr(raw, reviews)


def fetch_pr_head(data, target):
    branch = data["headRefName"]
    require(data["state"] == "OPEN" and not data["isCrossRepository"]
            and data["baseRefName"] == target and branch not in TARGETS,
            f"Expected an open same-repository PR targeting {target}.")
    ref = f"refs/heads/{branch}"
    require(subprocess.run(["git", "check-ref-format", ref]).returncode == 0,
            f"Expected an open same-repository PR targeting {target}.")
    fetched = subprocess.run(["git", "fetch", "--quiet", "--no-prune", "--no-tags", "origin", ref],
                             capture_output=True, text=True)
    require(fetched.returncode == 0,
            f"Could not fetch PR branch origin/{branch}: {fetched.stderr.strip()}")
    head = git("rev-parse", "FETCH_HEAD^{commit}")
    require(head == data["headRefOid"],
            f"Fetched origin/{branch} ({head[:12]}) does not match PR head ({data['headRefOid'][:12]}). Refresh and retry.")
    return dict(head=head, tree=git("rev-parse", f"{head}^{{tree}}"))


def admit(pr, attempt, target="main", data=None):
    return admit_snapshot(read_pr(pr) if data is None else data, attempt, target,
                          lambda: read_pr(pr), MERGEABLE_RETRIES)


def admit_snapshot(data, attempt, target, refresh=None, retries=0):
    branch = data["headRefName"]
    head, base = attempt["head"], attempt["base"]
    require(data["state"] == "OPEN" and not data["isCrossRepository"]
            and data["baseRefName"] == target and branch not in TARGETS
            and head == data["headRefOid"],
            f"Expected an open same-repository PR targeting {target} at {data['headRefOid'][:12]}.")
    if current_branch() == branch:
        local = git("rev-parse", "HEAD")
        require(local == head,
                f"Local branch {branch} ({local[:12]}) differs from PR head ({head[:12]}). Push or switch branches before merging.")
    require(not data.get("isDraft") and data.get("reviewDecision") not in ("CHANGES_REQUESTED", "REVIEW_REQUIRED")
            and not any(label["name"].lower() in ("hold", "do not merge", "do-not-merge") for label in data.get("labels", [])),
            "PR is on hold, draft or awaiting approval.")
    require(head != base, "No change to land.")
    if contains(base, head):
        return git("rev-parse", head + "^{tree}")
    merge = subprocess.run(["git", "merge-tree", "--write-tree", base, head], capture_output=True, text=True)
    if merge.returncode == 0 and data.get("mergeable") == "UNKNOWN" and refresh and retries > 0:
        time.sleep(MERGEABLE_RETRY_DELAY)
        return admit_snapshot(refresh(), attempt, target, refresh, retries - 1)
    require(data.get("mergeable") == "MERGEABLE" and merge.returncode == 0,
            f"Branch is behind origin/{target} with conflicts or unconfirmed mergeability"
            f" (mergeable={data.get('mergeable')}, merge_tree={merge.returncode}). Resolve or refresh and retry.")
    return merge.stdout.splitlines()[0]


def only_life_pending(checks):
    pending = False
    for check in checks:
        if check.get("__typename") == "StatusContext":
            if check["state"] == "SUCCESS":
                continue
            if check["state"] != "PENDING" or not check["context"].startswith("Life CI / "):
                return False
        elif check.get("__typename") == "CheckRun":
            if check["status"] == "COMPLETED" and check["conclusion"] in ("SUCCESS", "SKIPPED", "NEUTRAL"):
                continue
            if check["status"] not in ("IN_PROGRESS", "QUEUED", "WAITING", "PENDING", "REQUESTED") or check.get("workflowName") != "Life CI":
                return False
        else:
            return False
        pending = True
    return pending


def read_rest_checks(repo, head, timeout=5):
    def api_json(endpoint):
        return json.loads(subprocess.check_output(["gh", "api", endpoint], text=True, timeout=timeout))

    status_payload = api_json(f"repos/{repo}/commits/{head}/status")
    check_runs_payload = api_json(f"repos/{repo}/commits/{head}/check-runs?per_page=100")
    check_runs = check_runs_payload.get("check_runs") or []
    suite_names = {}
    if check_runs:
        runs_payload = api_json(f"repos/{repo}/actions/runs?head_sha={head}&per_page=100")
        for wf in runs_payload.get("workflow_runs") or []:
            if isinstance(wf, dict) and wf.get("check_suite_id") is not None:
                suite_names[wf["check_suite_id"]] = wf.get("name")
    checks = []
    for st in status_payload.get("statuses") or []:
        if isinstance(st, dict):
            checks.append({
                "__typename": "StatusContext",
                "state": str(st.get("state") or "").upper(),
                "context": st.get("context") or "",
            })
    for cr in check_runs:
        if isinstance(cr, dict):
            suite = cr.get("check_suite")
            suite_id = suite.get("id") if isinstance(suite, dict) else None
            checks.append({
                "__typename": "CheckRun",
                "status": str(cr.get("status") or "").upper(),
                "conclusion": str(cr.get("conclusion") or "").upper(),
                "workflowName": suite_names.get(suite_id) if suite_id is not None else cr.get("workflowName"),
            })
    return checks


def advise(pr, head, base, reviewed_body):
    """Optional standalone guidance only. The publication path never calls this or waits on CI."""
    if is_paused("admissions") or files_of("main")[1].exists():
        return
    repo = read_repository()
    raw = json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/pulls/{pr}"], text=True, timeout=5))
    reviews = json.loads(subprocess.check_output(
        ["gh", "api", "--paginate", "--slurp", f"repos/{repo}/pulls/{pr}/reviews"], text=True, timeout=5
    ))
    data = map_rest_pr(raw, reviews)
    if (data["baseRefOid"] != base or data["headRefOid"] != head or data["body"] != reviewed_body
            or data["mergeable"] != "MERGEABLE"):
        return
    if not only_life_pending(read_rest_checks(repo, head, timeout=5)):
        return
    admit_snapshot(data, dict(head=head, base=base), "main")
    print(f"Review and proof clear for {head[:12]}. Ready to land on main. Pending Life CI is optional. "
          f"Run tools/merge-pr.sh {pr} now. Failing checks never hold a landing on main: name them in the proof.")


def check_candidate(attempt, env):
    # A squash has one parent. The detached checkout writes proof to the shared Git directory.
    print("Checking the proposed squash in a detached checkout.", flush=True)
    candidate = git("commit-tree", attempt["candidateTree"], "-p", attempt["base"], "-m", "Check proposed squash")
    with tempfile.TemporaryDirectory(prefix="life-merge-") as directory:
        checkout = str(Path(directory) / "candidate")
        git("worktree", "add", "--quiet", "--detach", checkout, candidate)
        try:
            env = {**env, "LIFE_CODE_DIR": checkout, "LIFE_NO_HOSTED_PROOF": "1"}
            subprocess.run(["bun", "install", "--frozen-lockfile", "--ignore-scripts"], cwd=checkout, env=env, check=True)
            subprocess.run(LAND_CHECK, cwd=checkout, env=env, check=True)
        finally:
            git("worktree", "remove", "--force", checkout)


def prepare(pr, attempt, target="main", data=None):
    if pr:
        require_clean_door(attempt["base"], attempt["head"], target)
    if pr and target == "main":
        # Main admits reviewed work on its review and fast static checks outside the publication lock.
        # The promoter verifies main snapshots in full before production moves.
        attempt["candidateTree"] = admit(pr, attempt, target, data)
        subprocess.run([*DOOR, pr, "--prepare"], check=True)
        return
    if pr:
        # An emergency fix to production keeps the full landing check of its proposed squash.
        attempt["candidateTree"] = admit(pr, attempt, target, data)
        subprocess.run([*DOOR, pr, "--check-only", "--ignore-base"], check=True)
    else:
        require(contains(attempt["base"], attempt["head"]), "Refresh this branch on origin/main before pushing.")
        inspect_range(attempt, "--direct")
    env = {k: v for k, v in os.environ.items() if not k.startswith("LIFE_CHECK_") and k != "HEAVY_HELD"}
    env["HEAVY_LANE"] = "land"
    if pr and (not contains(attempt["base"], attempt["head"]) or not is_clean_at(attempt["head"])):
        check_candidate(attempt, env)
    else:
        subprocess.run(LAND_CHECK, env=env, check=True)


def reconcile_first(path):
    if path.exists():
        old = json.loads(path.read_text())
        require(old.get("phase") == "preparing", f"Stop publication. Reconcile {path} first.")


def new_attempt(target, **fields):
    return dict(pid=os.getpid(), start=read("ps", "-p", str(os.getpid()), "-o", "lstart="),
                attempt=uuid.uuid4().hex, worktree=os.getcwd(), target=target, phase="preparing", **fields)


def parse_landed_sha(output):
    """Extract the verified squash SHA from merge-pr.ts's stable verification line."""
    match = VERIFIED_SQUASH.search(output)
    return match.group(1).lower() if match else None


def is_door_measure_off(common):
    return os.environ.get("LIFE_DOOR_MEASURE") == "0" or (common / "life-door" / "off").exists()


def start_door_measure(target, sha, base=None):
    """Spawn detached post-land measurement after the publication lock is released. Never blocks or fails a landing."""
    if not sha:
        return
    try:
        common = common_dir()
        if is_door_measure_off(common):
            return
        env = {
            k: v
            for k, v in os.environ.items()
            if not k.startswith("LIFE_CHECK_")
            and k not in ("HEAVY_HELD", "HEAVY_LANE", "LIFE_PUBLICATION_RECORD")
        }
        cmd = [*DOOR_MEASURE, "--target", str(target), "--sha", sha, "--common-dir", str(common)]
        if base:
            cmd.extend(["--base", base])
        subprocess.Popen(
            cmd,
            cwd=str(common),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
            start_new_session=True,
        )
    except OSError:
        return


def publish(pr, path, lock, branch="main"):
    fcntl.flock(lock, fcntl.LOCK_EX)
    reconcile_first(path)
    fcntl.flock(lock, fcntl.LOCK_UN)
    base = fetch(branch)
    if pr:
        pr_data = read_pr(pr)
        attempt = new_attempt(pr, branch=branch, **fetch_pr_head(pr_data, branch), base=base)
        require_clean_door(base, attempt["head"], branch)
    else:
        pr_data = None
        attempt = new_attempt("refs/heads/main", branch=branch, **snapshot(), base=base)
    if not pr and attempt["base"] == attempt["head"]:
        print("Already on main.")
        return None
    prepare(pr, attempt, branch, pr_data)
    fcntl.flock(lock, fcntl.LOCK_EX)
    reconcile_first(path)
    require(not (branch == "main" and pr and is_paused("admissions")), "Main admissions are paused.")
    if pr:
        require_clean_door(attempt["base"], attempt["head"], branch)
        rechecked = read_pr(pr)
        fresh_base = fetch(branch)
        require(fetch_pr_head(rechecked, branch) == {k: attempt[k] for k in ("head", "tree")},
                "Publication target moved during checks. Refresh and reassess.")
        if fresh_base != attempt["base"]:
            require(branch == "main",
                    "Publication target moved during checks. Refresh and reassess.")
            attempt["base"] = fresh_base
            attempt["candidateTree"] = admit(pr, attempt, branch, rechecked)
        else:
            require(admit(pr, attempt, branch, rechecked) == attempt["candidateTree"],
                    "Merged tree changed during checks.")
        # The merge command verifies candidate proof. Scrub every original commit here.
        inspect_range(attempt, "--pr", branch)
    else:
        require(fetch(branch) == attempt["base"] and snapshot() == {k: attempt[k] for k in ("head", "tree")},
                "Publication target moved during checks. Refresh and reassess.")
        inspect_range(attempt, "--proof")
    record(path, attempt)
    if pr:
        # Locked merge omits --prepare so merge-pr.ts is strictly verify-only and never dispatches/waits under flock.
        merged = subprocess.run([*DOOR, pr], stdout=subprocess.PIPE, text=True, pass_fds=(lock.fileno(),),
                                env={**os.environ, "LIFE_PUBLICATION_RECORD": str(path)})
        if merged.stdout:
            sys.stdout.write(merged.stdout)
            sys.stdout.flush()
        if merged.returncode == MERGE_REFUSED_EXIT:
            path.unlink()
        if merged.returncode != 0:
            raise subprocess.CalledProcessError(merged.returncode, merged.args)
        path.unlink()
        if branch != "main":
            return None
        landed_sha = parse_landed_sha(merged.stdout)
        return (pr, landed_sha, None) if landed_sha else None
    direct(path, attempt, lock.fileno())
    path.unlink()
    return ("direct", attempt["head"], attempt["base"])


def mark(pr, branch, base, head, tree):
    path = Path(os.environ["LIFE_PUBLICATION_RECORD"])
    attempt = json.loads(path.read_text())
    require(attempt["phase"] == "preparing" and attempt["target"] == pr
            and branch == attempt["branch"] and attempt["head"] == head
            and attempt["base"] == base and attempt["candidateTree"] == tree,
            "Publication target moved during landing.")
    record(path, {**attempt, "base": base, "head": head, "tree": tree, "phase": "publishing"})


def evidence_of(path, candidate):
    """The promoter's evidence for C, re-verified: its file lives in the promoter's own directory, and its hosted run is
    read back from GitHub (scripts/doors/promotion-run.ts verify), never taken from the file's word."""
    evidence = Path(path).resolve()
    require(evidence.parent == (common_dir() / "life-promotion").resolve() and evidence.is_file(),
            "Promotion evidence must be the promoter's own record.")
    data = json.loads(evidence.read_text())
    require(data.get("candidate") == candidate and data.get("verdict") == "green",
            "Promotion evidence does not verify this candidate.")
    require(isinstance(data.get("run"), int) and isinstance(data.get("branch"), str)
            and Path(str(data.get("local", ""))).is_file(),
            "Promotion evidence lacks its hosted run, branch or local check log.")
    verified = subprocess.run(["bun", str(ROOT / "scripts/doors/promotion-run.ts"), "verify", str(data["run"]),
                               candidate, data["branch"], str(common_dir())], capture_output=True, text=True, cwd=ROOT)
    require(verified.returncode == 0,
            f"Promotion evidence does not verify this candidate: {verified.stderr.strip()}")
    return data


PICK_TRAILER = "Picked-from-main"
PICK_PATHS_TRAILER = "Picked-paths"
PICK_HUNKS_TRAILER = "Picked-hunks"
SHA = re.compile(r"[0-9a-f]{40}")
INVALID_PICK_PATH = re.compile(r"^(?:\/)|(?:\/$)|(?:\/\/)|[,\r\n\t\0\\]")
INVALID_TRAILER_CHAR = re.compile(r"[\x00-\x1f\x7f\ufeff]")
POSITIVE_INT_TOKEN = re.compile(r"^[1-9][0-9]*$", re.ASCII)
HUNK_HEADER = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
REGULAR_FILE_MODES = frozenset(("100644", "100755"))
MAX_SAFE_INT = (1 << 53) - 1
HUNK_DIFF_ARGS = (
    "-c", "diff.algorithm=myers",
    "-c", "diff.interHunkContext=0",
    "-c", "diff.indentHeuristic=true",
    "-c", "diff.noprefix=false",
    "-c", "core.quotePath=false",
    "--literal-pathspecs",
    "diff",
    "--text",
    "--diff-algorithm=myers",
    "--inter-hunk-context=0",
    "--indent-heuristic",
    "--unified=0",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--no-color",
    "--src-prefix=a/",
    "--dst-prefix=b/",
)


def parents_of(commit):
    return git("rev-list", "--parents", "-n", "1", commit).split()[1:]


def raw_trailer_of(trailer_key, commit):
    """Read raw trailer output without str.strip() (which in Python strips ASCII \\x1f Unit Separator)."""
    r = subprocess.run(
        ["git", "log", "-1", f"--format=%(trailers:key={trailer_key},separator=%x1f)", commit],
        capture_output=True, text=True,
    )
    if r.returncode != 0:
        return "\x1f"
    return r.stdout[:-1] if r.stdout.endswith("\n") else r.stdout


def is_valid_pick_path(path):
    return bool(path) and INVALID_PICK_PATH.search(path) is None and all(
        seg not in ("", ".", "..") for seg in path.split("/")
    )


def is_valid_hunk_pick_path(path):
    return is_valid_pick_path(path) and "#" not in path


def parse_pick_paths(raw_trailer):
    if not raw_trailer:
        return None
    if INVALID_TRAILER_CHAR.search(raw_trailer) is not None:
        return False
    prefix = f"{PICK_PATHS_TRAILER.lower()}:"
    if not raw_trailer.lower().startswith(prefix):
        return False
    value = raw_trailer[len(prefix):].strip(" ")
    if not value:
        return False
    paths = [p.strip(" ") for p in value.split(",")]
    if not paths or any(not is_valid_pick_path(p) for p in paths):
        return False
    if paths != sorted(set(paths), key=lambda p: p.encode("utf-8")):
        return False
    return paths


def parse_pick_hunks(raw_trailer):
    if not raw_trailer:
        return None
    if INVALID_TRAILER_CHAR.search(raw_trailer) is not None:
        return False
    prefix = f"{PICK_HUNKS_TRAILER.lower()}:"
    if not raw_trailer.lower().startswith(prefix):
        return False
    value = raw_trailer[len(prefix):].strip(" ")
    if not value:
        return False
    entries = []
    for part in value.split(","):
        trimmed = part.strip(" ")
        hash_idx = trimmed.rfind("#")
        if hash_idx <= 0 or hash_idx == len(trimmed) - 1:
            return False
        path = trimmed[:hash_idx]
        if not is_valid_hunk_pick_path(path):
            return False
        nums = []
        for token in trimmed[hash_idx + 1:].split("+"):
            if POSITIVE_INT_TOKEN.fullmatch(token) is None:
                return False
            n = int(token)
            if n > MAX_SAFE_INT or (nums and n <= nums[-1]):
                return False
            nums.append(n)
        entries.append((path, nums))
    if not entries:
        return False
    paths = [p for p, _ in entries]
    if paths != sorted(set(paths), key=lambda p: p.encode("utf-8")):
        return False
    return entries


def split_lines_keep_ends(data):
    """Split raw bytes on LF (0x0a) only, matching Git's line definition (preserving CRLF, bare CR, missing final LF)."""
    lines = []
    pos = 0
    length = len(data)
    while pos < length:
        nl = data.find(b"\n", pos)
        if nl == -1:
            lines.append(data[pos:])
            break
        lines.append(data[pos:nl + 1])
        pos = nl + 1
    return lines


def parse_diff_hunks(diff_bytes):
    saw_minus = False
    saw_plus = False
    hunks = []
    for raw_line in split_lines_keep_ends(diff_bytes):
        line = raw_line.decode("latin1")
        if not saw_plus:
            if line.startswith("--- a/"):
                saw_minus = True
            elif saw_minus and line.startswith("+++ b/"):
                saw_plus = True
            continue
        m = HUNK_HEADER.match(line)
        if m is None:
            continue
        hunks.append((
            int(m.group(1)),
            1 if m.group(2) is None else int(m.group(2)),
            int(m.group(3)),
            1 if m.group(4) is None else int(m.group(4)),
        ))
    return hunks if saw_plus and hunks else None


def splice_selected_hunks(parent_bytes, fix_bytes, diff_bytes, selected):
    if b"\x00" in parent_bytes or b"\x00" in fix_bytes or not selected:
        return None
    hunks = parse_diff_hunks(diff_bytes)
    if hunks is None:
        return None
    parent_lines = split_lines_keep_ends(parent_bytes)
    fix_lines = split_lines_keep_ends(fix_bytes)
    out = []
    cursor = 0
    prev_idx = 0
    for idx in selected:
        if idx <= prev_idx or idx > len(hunks):
            return None
        prev_idx = idx
        old_start, old_count, new_start, new_count = hunks[idx - 1]
        old_from = old_start if old_count == 0 else old_start - 1
        old_to = old_from + old_count
        new_from = new_start if new_count == 0 else new_start - 1
        new_to = new_from + new_count
        if old_from < cursor or old_to > len(parent_lines) or new_from < 0 or new_to > len(fix_lines):
            return None
        out.extend(parent_lines[cursor:old_from])
        out.extend(fix_lines[new_from:new_to])
        cursor = old_to
    out.extend(parent_lines[cursor:])
    return b"".join(out)


def tree_entry_of(commit, path):
    r = subprocess.run(
        ["git", "--literal-pathspecs", "ls-tree", "-z", f"{commit}^{{tree}}", "--", path],
        capture_output=True, text=True,
    )
    if r.returncode != 0:
        return None
    entries = [e for e in r.stdout.split("\0") if e]
    if len(entries) != 1 or "\t" not in entries[0]:
        return None
    meta_str, entry_path = entries[0].split("\t", 1)
    if entry_path != path:
        return None
    meta = meta_str.split(" ")
    if len(meta) != 3:
        return None
    return meta[0], meta[1], meta[2]


def scoped_tree_of(source_parent, source, paths, hunks=()):
    fd, index_file = tempfile.mkstemp(prefix="life-pick-", suffix=".idx")
    os.close(fd)
    os.unlink(index_file)
    env = {**os.environ, "GIT_INDEX_FILE": index_file}
    try:
        r = subprocess.run(["git", "read-tree", f"{source_parent}^{{tree}}"], capture_output=True, text=True, env=env)
        if r.returncode != 0:
            return None
        for path in paths:
            in_fix = tree_entry_of(source, path)
            in_parent = tree_entry_of(source_parent, path)
            if in_fix is None and in_parent is None:
                return None
            if (in_fix is not None and in_fix[1] != "blob") or (in_parent is not None and in_parent[1] != "blob"):
                return None
            if in_fix is not None:
                cmd = ["git", "update-index", "--add", "--cacheinfo", f"{in_fix[0]},{in_fix[2]},{path}"]
            else:
                cmd = ["git", "update-index", "--force-remove", "--", path]
            if subprocess.run(cmd, capture_output=True, text=True, env=env).returncode != 0:
                return None
        for path, selected in hunks:
            in_fix = tree_entry_of(source, path)
            in_parent = tree_entry_of(source_parent, path)
            if (in_fix is None or in_parent is None or in_fix[1] != "blob" or in_parent[1] != "blob"
                    or in_fix[0] != in_parent[0] or in_parent[0] not in REGULAR_FILE_MODES):
                return None
            diff_env = {k: v for k, v in os.environ.items() if k not in ("GIT_DIFF_OPTS", "GIT_EXTERNAL_DIFF")}
            parent_blob = subprocess.run(["git", "cat-file", "blob", in_parent[2]], capture_output=True)
            fix_blob = subprocess.run(["git", "cat-file", "blob", in_fix[2]], capture_output=True)
            diff = subprocess.run(["git", *HUNK_DIFF_ARGS, source_parent, source, "--", path], capture_output=True, env=diff_env)
            if parent_blob.returncode != 0 or fix_blob.returncode != 0 or diff.returncode != 0:
                return None
            spliced = splice_selected_hunks(parent_blob.stdout, fix_blob.stdout, diff.stdout, selected)
            if spliced is None:
                return None
            hashed = subprocess.run(["git", "hash-object", "-w", "--stdin"], input=spliced, capture_output=True)
            if hashed.returncode != 0:
                return None
            blob_oid = hashed.stdout.decode("utf-8").strip()
            cmd = ["git", "update-index", "--add", "--cacheinfo", f"{in_parent[0]},{blob_oid},{path}"]
            if subprocess.run(cmd, capture_output=True, text=True, env=env).returncode != 0:
                return None
        written = subprocess.run(["git", "write-tree"], capture_output=True, text=True, env=env)
        return written.stdout.strip() if written.returncode == 0 else None
    finally:
        Path(index_file).unlink(missing_ok=True)


def is_verified_pick(commit, main_tip):
    """A one-parent commit whose Picked-from-main source is a one-parent main commit, and whose tree is exactly that
    source's change (or its declared Picked-paths / Picked-hunks subset) picked onto its parent. A trailer alone, or edited content, is no pick."""
    source = git("log", "-1", f"--format=%(trailers:key={PICK_TRAILER},valueonly)", commit)
    parents = parents_of(commit)
    if len(parents) != 1 or SHA.fullmatch(source) is None or not contains(source, main_tip):
        return False
    source_parents = parents_of(source)
    if len(source_parents) != 1:
        return False
    paths = parse_pick_paths(raw_trailer_of(PICK_PATHS_TRAILER, commit))
    if paths is False:
        return False
    hunks = parse_pick_hunks(raw_trailer_of(PICK_HUNKS_TRAILER, commit))
    if hunks is False:
        return False
    if paths is not None and hunks is not None:
        path_set = set(paths)
        if any(p in path_set for p, _ in hunks):
            return False
    pick_source = source if paths is None and hunks is None else scoped_tree_of(
        source_parents[0], source, paths or (), hunks or ()
    )
    if pick_source is None:
        return False
    rebuilt = subprocess.run(["git", "merge-tree", "--write-tree", "--merge-base", source_parents[0], parents[0], pick_source],
                             capture_output=True, text=True)
    return rebuilt.returncode == 0 and rebuilt.stdout.split()[:1] == [git("rev-parse", f"{commit}^{{tree}}")]


def reaches_main(candidate, main_tip):
    """A main snapshot, or a repaired batch's verified picks whose first-parent line reaches one (main's later work
    left out)."""
    off_main = git("rev-list", "--first-parent", candidate, "--not", main_tip).split()
    return all(is_verified_pick(commit, main_tip) for commit in off_main)


def require_promotable(production, candidate, main_tip):
    require(contains(production, candidate) and reaches_main(candidate, main_tip),
            "Candidate no longer descends from production or no longer reaches main.")


def is_picked_only(production, main_tip):
    """Every production commit main lacks is a verified pick of a main commit."""
    commits = git("rev-list", production, "--not", main_tip).split()
    return bool(commits) and all(is_verified_pick(commit, main_tip) for commit in commits)


def promote(production, candidate, evidence_path, path, lock):
    """Fast-forward production from P to the verified candidate: a main snapshot C, or C plus its picked fixes."""
    evidence = evidence_of(evidence_path, candidate)
    require(evidence.get("base") == production, "Promotion evidence names another production.")
    fcntl.flock(lock, fcntl.LOCK_EX)
    reconcile_first(path)
    require(not is_paused("promotion"), "Promotion is paused.")
    require(fetch("production") == production, "Production moved. Sync it into main and verify a fresh candidate.")
    require_promotable(production, candidate, fetch("main"))
    attempt = new_attempt("refs/heads/production", kind="promotion", branch="production", base=production,
                          head=candidate, evidence=str(Path(evidence_path).resolve()), run=evidence.get("run"))
    record(path, attempt)
    push(path, attempt, lock.fileno(), "production")
    trace_promotion(production, candidate, evidence.get("run"))
    path.unlink()


def trace_promotion(production, candidate, run):
    with (common_dir() / "life-promoted").open("a") as trace:
        trace.write(f"{production}..{candidate} {read('date', '-u', '+%Y-%m-%dT%H:%M:%SZ')} run={run}\n")


def sync(production, main_tip, path, lock):
    """Fold production's own commits (an emergency fix) into main: a two-parent merge, never a squash or rewrite."""
    fcntl.flock(lock, fcntl.LOCK_EX)
    reconcile_first(path)
    require(fetch("main") == main_tip and fetch("production") == production, "Main or production moved. Re-pin and retry.")
    if contains(production, main_tip):
        print("Main already contains production.")
        return
    if is_picked_only(production, main_tip):
        # Picks of main's own commits are already in main: its tree as is (a 3-way merge of overlapping rounds can conflict).
        tree = git("rev-parse", f"{main_tip}^{{tree}}")
    else:
        merge = subprocess.run(["git", "merge-tree", "--write-tree", main_tip, production], capture_output=True, text=True)
        require(merge.returncode == 0,
                f"Production {production[:12]} conflicts with main {main_tip[:12]}. Fold it in through a reviewed PR.")
        tree = merge.stdout.splitlines()[0]
    head = git("commit-tree", tree, "-p", main_tip, "-p", production, "-m",
               f"Fold production {production[:12]} into main\n\nSynced-production: {production}")
    attempt = new_attempt("refs/heads/main", kind="sync", branch="main", base=main_tip, head=head, production=production)
    record(path, attempt)
    push(path, attempt, lock.fileno())
    path.unlink()


def reconcile(branch):
    """Settle the promoter's interrupted write once: the writer is gone, so the remote decides what happened."""
    lock_path, path = files_of(branch)
    with lock_path.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not path.exists():
            return
        attempt = json.loads(path.read_text())
        if attempt.get("phase") == "preparing":
            return
        alive = subprocess.run(["ps", "-p", str(attempt["pid"]), "-o", "lstart="], capture_output=True, text=True)
        require(attempt.get("kind") in ("promotion", "sync")
                and alive.stdout.strip() != attempt.get("start"),
                f"Stop. Reconcile {path} ({attempt.get('kind', 'landing')} of {attempt.get('target')},"
                f" attempt {attempt.get('attempt')}) by hand (docs/builders.md).")
        remote = fetch(branch)
        # The remote decides, wherever it moved since: the write reached it exactly when its head is in the remote.
        if remote == attempt["head"] or contains(attempt["head"], remote):
            if attempt["kind"] == "promotion":
                trace_promotion(attempt["base"], attempt["head"], attempt.get("run"))
            print(f"Reconciled: {attempt['kind']} reached origin/{branch}.")
        else:
            print(f"Reconciled: {attempt['kind']} never reached origin/{branch} (now {remote[:12]}).")
        archive = path.with_name(f"{path.stem}-{attempt['attempt']}.reconciled.json")
        path.replace(archive)


def main(mode, *args):
    if mode == "mark":
        return mark(*args)
    if mode == "advise":
        return advise(*args, sys.stdin.read())
    if mode == "merge" and "--check-only" in args:
        os.environ["LIFE_STANDALONE_CHECK"] = "1"
        os.execvp("bun", [*DOOR, *args])
    if mode == "reconcile":
        require(len(args) == 1 and args[0] in TARGETS, "Usage: publication.py reconcile main|production")
        return reconcile(args[0])
    if mode in ("promote", "sync"):
        require(len(args) == (3 if mode == "promote" else 2), "Usage: publication.py promote P C EVIDENCE | sync P M")
        lock_path, path = files_of("production" if mode == "promote" else "main")
        with lock_path.open("a") as lock:
            return promote(*args, path, lock) if mode == "promote" else sync(*args, path, lock)
    require((mode == "direct" and not args) or
            (mode == "merge" and len(args) == 1 and args[0].isdecimal()),
            "Usage: tools/merge-pr.sh NUMBER or tools/push-main.sh")
    pr = args[0] if args else None
    branch = (read_pr_raw(pr).get("base") or {}).get("ref", "") if pr else "main"
    require(branch in TARGETS, f"PRs target main or production, not {branch}.")
    require(not (branch == "main" and pr and is_paused("admissions")), "Main admissions are paused.")
    lock_path, path = files_of(branch)
    with lock_path.open("a") as lock:
        landed = publish(pr, path, lock, branch)
    if landed:
        start_door_measure(*landed)


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
