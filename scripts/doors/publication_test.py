"""Disposable worktrees and a file-only origin. No GitHub credentials or network."""
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import publication as turn


def rest_pr(
    head_oid,
    *,
    base_ref="main",
    base_oid="",
    head_ref="topic",
    state="open",
    merged=False,
    draft=False,
    mergeable=True,
    head_repo="test/repo",
    base_repo="test/repo",
    labels=(),
    body="",
    number=7,
):
    return {
        "number": number,
        "state": state,
        "merged": merged,
        "draft": draft,
        "mergeable": mergeable,
        "body": body,
        "labels": list(labels),
        "head": {
            "ref": head_ref,
            "sha": head_oid,
            "repo": None if head_repo is None else {"full_name": head_repo},
        },
        "base": {
            "ref": base_ref,
            "sha": base_oid,
            "repo": None if base_repo is None else {"full_name": base_repo},
        },
    }


def make_rest_read(original_read, pr_payload, reviews=(), calls=None):
    def fake(*args):
        if args[0] == "gh":
            if calls is not None:
                calls.append(args)
            if len(args) < 2 or args[1] != "api":
                raise AssertionError(f"Expected REST gh api call, got: {args!r}")
            endpoint = args[-1]
            if endpoint.endswith("/reviews"):
                payload = reviews() if callable(reviews) else reviews
                return json.dumps(payload)
            payload = pr_payload() if callable(pr_payload) else pr_payload
            return json.dumps(payload)
        return original_read(*args)
    return fake


class Fixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        seed = tempfile.TemporaryDirectory()
        cls.addClassCleanup(seed.cleanup)
        cls.seed = seed.name
        original = Path.cwd()
        os.chdir(seed.name)
        try:
            cls.seed_repo()
        finally:
            os.chdir(original)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(temp.name)
        shutil.copytree(self.seed, ".", dirs_exist_ok=True)
        turn.git("remote", "add", "origin", str(Path.cwd() / ".git/remote"))
        self.path = Path(".git/life-publication.json")
        self.cmd = [sys.executable, turn.__file__, "direct"]
        env_patch = patch.dict(os.environ, {"LIFE_DOOR_MEASURE": "0", "GH_REPO": "test/repo"})
        env_patch.start()
        self.addCleanup(env_patch.stop)

    @classmethod
    def seed_repo(cls):
        # Avoid invoking the macOS developer-tool shim for every local fixture operation.
        git_dir = Path(turn.git("--exec-path"))
        if (git_dir / "git").is_file():
            os.environ["PATH"] = str(git_dir) + os.pathsep + os.environ["PATH"]
        os.environ.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1",
                          GIT_AUTHOR_NAME="Test", GIT_COMMITTER_NAME="Test",
                          GIT_AUTHOR_EMAIL="test@example.test", GIT_COMMITTER_EMAIL="test@example.test")
        turn.git("init", "--template=", "-q", "-b", "topic")
        turn.git("init", "--template=", "-q", "--bare", ".git/remote")
        os.environ["LIFE_OWNER_DATA_DIR"]=str(Path.cwd() / ".git/empty-data")
        Path("scripts/gates").mkdir(parents=True)
        Path("scripts/gates/scrub-check.ts").write_text(f'import {{scrub}} from "{turn.ROOT}/scripts/gates/scrub-check.ts"; await scrub(Bun.argv.slice(2));')
        Path(".claude/skills").mkdir(parents=True)
        Path(".claude/skills/.keep").touch()
        Path(".gitignore").write_text("derived/\n.build/\n")
        Path("package.json").write_text(json.dumps({"scripts": {"check": f"bun {turn.ROOT}/scripts/gates/check.ts"}}))
        turn.git("add", ".")
        cls.base = cls.commit("base")
        turn.git("push", "-q", ".git/remote", "HEAD:main")
        cls.ready = cls.commit("docs")

    @staticmethod
    def commit(text, name="README.md"):
        Path(name).write_text(text)
        turn.git("add", name)
        turn.git("commit", "-qm", "test")
        return turn.git("rev-parse", "HEAD")


class Contention(Fixture):
    def test_refused_hook_releases_turn(self):
        first = self.ready
        hook = Path(".git/hooks/pre-push")
        hook.parent.mkdir(exist_ok=True)
        hook.write_text("#!/bin/sh\nexit 1\n")
        hook.chmod(0o755)
        with self.assertRaisesRegex(SystemExit, "Push refused"):
            turn.direct(self.path, dict(head=first, base=self.base, attempt="test"), 1)
        self.assertFalse(self.path.exists())
        hook.unlink()
        # Both worktrees can now compete for the same turn.
        other = Path.cwd() / ".git/other"
        turn.git("worktree", "add", "-q", "--detach", str(other), self.base)
        (other / "README.md").write_text("other")
        turn.git("-C", str(other), "commit", "-qam", "second")
        self.path.write_text('{"phase":"preparing"}')
        with subprocess.Popen(self.cmd) as a, subprocess.Popen(self.cmd, cwd=other) as b:
            self.assertEqual(sorted([a.wait(), b.wait()]), [0, 1])
        if self.path.exists():
            self.assertEqual(json.loads(self.path.read_text())["phase"], "preparing")
        winner = turn.fetch_main()
        cwd = "." if winner == first else other
        subprocess.run(self.cmd, cwd=cwd, check=True)
        self.assertEqual(turn.fetch_main(), winner)

    def test_fetch_outlasts_a_ref_another_worktree_holds(self):
        lock = Path(".git/refs/remotes/origin/main.lock")
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.touch()
        run, tries = subprocess.run, []
        def release_after_first(*args, **kwargs):
            result = run(*args, **kwargs)
            if "fetch" in args[0]:
                tries.append(result.returncode)
            lock.unlink(missing_ok=True)
            return result
        with patch.object(turn.subprocess, "run", release_after_first):
            self.assertEqual(turn.fetch("main"), self.base)
        self.assertEqual([code == 0 for code in tries], [False, True])

    def test_fetch_still_fails_on_a_held_ref_or_any_other_error(self):
        lock = Path(".git/refs/remotes/origin/main.lock")
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.touch()
        for branch, tries in (("main", turn.FETCH_TRIES), ("no-such-branch", 1)):
            with patch.object(turn.subprocess, "run", wraps=subprocess.run) as run:
                with self.assertRaises(subprocess.CalledProcessError):
                    turn.fetch(branch)
            self.assertEqual(run.call_count, tries)

    def test_concurrent_disjoint_main_prs_re_admit_when_base_moves_and_refuse_conflicts_or_head_move(self):
        common = turn.common_dir()
        # 1. Two concurrent disjoint PRs both fetch the same pre-lock base, wait at a prepare barrier,
        # and both merge cleanly as the second PR re-admits against the first PR's new origin/main tip.
        wt_a = common / "wt-a"
        wt_b = common / "wt-b"
        turn.git("worktree", "add", "-q", "-b", "feat-a", str(wt_a), self.base)
        (wt_a / "a.txt").write_text("alpha\n")
        turn.git("-C", str(wt_a), "add", "a.txt")
        turn.git("-C", str(wt_a), "commit", "-qm", "add a")
        head_a = turn.git("-C", str(wt_a), "rev-parse", "HEAD")
        turn.git("-C", str(wt_a), "push", "-q", "origin", "HEAD:refs/heads/feat-a")

        turn.git("worktree", "add", "-q", "-b", "feat-b", str(wt_b), self.base)
        (wt_b / "b.txt").write_text("beta\n")
        turn.git("-C", str(wt_b), "add", "b.txt")
        turn.git("-C", str(wt_b), "commit", "-qm", "add b")
        head_b = turn.git("-C", str(wt_b), "rev-parse", "HEAD")
        turn.git("-C", str(wt_b), "push", "-q", "origin", "HEAD:refs/heads/feat-b")

        prs_file = common / "prs.json"
        prs_file.write_text(json.dumps({
            "10": rest_pr(head_a, head_ref="feat-a", number=10),
            "11": rest_pr(head_b, head_ref="feat-b", number=11),
        }))
        fake_bin = common / "fake-bin"
        fake_bin.mkdir(exist_ok=True)
        gh_shim = fake_bin / "gh"
        gh_shim.write_text(
            f"#!{sys.executable}\n"
            "import json, pathlib, sys\n"
            "assert sys.argv[1] == 'api', f'expected gh api, got {sys.argv}'\n"
            "endpoint = sys.argv[-1]\n"
            "if endpoint.endswith('/reviews'):\n"
            "    print('[]')\n"
            "    sys.exit(0)\n"
            f"prs = json.loads(pathlib.Path({str(prs_file)!r}).read_text())\n"
            "pr_num = endpoint.rsplit('/', 1)[-1]\n"
            "print(json.dumps(prs[pr_num]))\n"
        )
        gh_shim.chmod(0o755)

        barrier = common / "prepare-barrier"
        barrier.mkdir(exist_ok=True)
        landed_log = common / "landed.jsonl"
        door_script = common / "concurrent-door.py"
        door_script.write_text(
            "import json, os, pathlib, subprocess, sys, time\n"
            f"barrier = pathlib.Path({str(barrier)!r})\n"
            f"landed_log = pathlib.Path({str(landed_log)!r})\n"
            f"pub_py = {str(turn.__file__)!r}\n"
            "pr = sys.argv[1]\n"
            "if '--prepare' in sys.argv:\n"
            "    (barrier / pr).touch()\n"
            "    deadline = time.monotonic() + 15\n"
            "    while not ((barrier / '10').exists() and (barrier / '11').exists()):\n"
            "        if time.monotonic() > deadline:\n"
            "            raise SystemExit('barrier timeout')\n"
            "        time.sleep(0.02)\n"
            "    sys.exit(0)\n"
            "rec = json.loads(pathlib.Path(os.environ['LIFE_PUBLICATION_RECORD']).read_text())\n"
            "remote_main = subprocess.check_output(['git', 'rev-parse', 'refs/remotes/origin/main'], text=True).strip()\n"
            "assert rec['base'] == remote_main, f\"{rec['base']} != {remote_main}\"\n"
            "subprocess.run([sys.executable, pub_py, 'mark', pr, 'main', rec['base'], rec['head'], rec['candidateTree']], check=True)\n"
            "squash = subprocess.check_output(['git', 'commit-tree', rec['candidateTree'], '-p', rec['base'], '-m', f'PR #{pr}'], text=True).strip()\n"
            "subprocess.run(['git', 'push', '-q', 'origin', f'{squash}:refs/heads/main'], check=True)\n"
            "with landed_log.open('a') as f:\n"
            "    f.write(json.dumps({'pr': pr, 'base': rec['base'], 'squash': squash}) + '\\n')\n"
            "print(f'Verified remote squash {squash} on origin/main for #{pr}')\n"
        )

        runner = (
            "import sys, publication as p\n"
            f"p.DOOR = ({sys.executable!r}, {str(door_script)!r})\n"
            "p.main('merge', sys.argv[1])\n"
        )
        env = {
            **os.environ,
            "PATH": str(fake_bin) + os.pathsep + os.environ["PATH"],
            "PYTHONPATH": str(Path(turn.__file__).parent),
        }
        with (
            subprocess.Popen([sys.executable, "-c", runner, "10"], cwd=wt_a, env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as pa,
            subprocess.Popen([sys.executable, "-c", runner, "11"], cwd=wt_b, env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as pb,
        ):
            out_a, err_a = pa.communicate(timeout=30)
            out_b, err_b = pb.communicate(timeout=30)
            self.assertEqual(pa.returncode, 0, f"PR 10 failed:\n{out_a}\n{err_a}")
            self.assertEqual(pb.returncode, 0, f"PR 11 failed:\n{out_b}\n{err_b}")

        landed = [json.loads(line) for line in landed_log.read_text().splitlines()]
        self.assertEqual(len(landed), 2)
        self.assertEqual(landed[0]["base"], self.base)
        self.assertEqual(landed[1]["base"], landed[0]["squash"])
        final_main = turn.fetch_main()
        self.assertEqual(final_main, landed[1]["squash"])
        self.assertEqual(turn.git("show", f"{final_main}:a.txt"), "alpha")
        self.assertEqual(turn.git("show", f"{final_main}:b.txt"), "beta")

        # 2. A PR that conflicts with the new origin/main tip still aborts cleanly under flock.
        wt_conflict = common / "wt-conflict"
        turn.git("worktree", "add", "-q", "-b", "feat-conflict", str(wt_conflict), final_main)
        (wt_conflict / "README.md").write_text("pr conflicting edit\n")
        turn.git("-C", str(wt_conflict), "add", "README.md")
        turn.git("-C", str(wt_conflict), "commit", "-qm", "conflict pr")
        conflict_head = turn.git("-C", str(wt_conflict), "rev-parse", "HEAD")
        turn.git("-C", str(wt_conflict), "push", "-q", "origin", "HEAD:refs/heads/feat-conflict")

        wt_main = common / "wt-main-advance"
        turn.git("worktree", "add", "-q", "--detach", str(wt_main), final_main)

        def push_main_edit(filename, content):
            (wt_main / filename).write_text(content)
            turn.git("-C", str(wt_main), "add", filename)
            turn.git("-C", str(wt_main), "commit", "-qm", f"advance {filename}")
            tip = turn.git("-C", str(wt_main), "rev-parse", "HEAD")
            turn.git("-C", str(wt_main), "push", "-q", "origin", f"{tip}:refs/heads/main")
            return tip

        conflict_data = rest_pr(conflict_head, head_ref="feat-conflict", number=12)
        original_read = turn.read
        original_prepare = turn.prepare
        fake_conflict_read = make_rest_read(original_read, conflict_data)

        def advance_conflicting_main(pr, attempt, target="main", data=None):
            original_prepare(pr, attempt, target, data)
            push_main_edit("README.md", "main conflicting edit\n")

        old_cwd = Path.cwd()
        try:
            os.chdir(wt_conflict)
            with (
                patch.object(turn, "read", fake_conflict_read),
                patch.object(turn, "DOOR", ("true",)),
                patch.object(turn, "prepare", advance_conflicting_main),
                self.assertRaisesRegex(SystemExit, "behind origin/main"),
            ):
                turn.main("merge", "12")
            self.assertFalse(self.path.exists())

            # 3. A PR whose own head changed during prepare still aborts cleanly even if origin/main also moved disjointly.
            cur_main = turn.fetch_main()
            wt_moving = common / "wt-moving"
            turn.git("worktree", "add", "-q", "-b", "feat-moving", str(wt_moving), cur_main)
            (wt_moving / "c.txt").write_text("gamma\n")
            turn.git("-C", str(wt_moving), "add", "c.txt")
            turn.git("-C", str(wt_moving), "commit", "-qm", "add c")
            moving_head = turn.git("-C", str(wt_moving), "rev-parse", "HEAD")
            turn.git("-C", str(wt_moving), "push", "-q", "origin", "HEAD:refs/heads/feat-moving")

            moving_data = rest_pr(moving_head, head_ref="feat-moving", number=13)
            fake_moving_read = make_rest_read(original_read, moving_data)

            def advance_both(pr, attempt, target="main", data=None):
                original_prepare(pr, attempt, target, data)
                push_main_edit("d.txt", "delta\n")
                # Push a new commit to the PR branch from a separate worktree so wt_moving stays clean at moving_head.
                wt_push = common / "wt-moving-push"
                turn.git("worktree", "add", "-q", "--detach", str(wt_push), moving_head)
                (wt_push / "c2.txt").write_text("gamma2\n")
                turn.git("-C", str(wt_push), "add", "c2.txt")
                turn.git("-C", str(wt_push), "commit", "-qm", "move pr head")
                new_head = turn.git("-C", str(wt_push), "rev-parse", "HEAD")
                turn.git("-C", str(wt_push), "push", "-q", "origin", f"{new_head}:refs/heads/feat-moving")
                moving_data["head"]["sha"] = new_head

            os.chdir(wt_moving)
            with (
                patch.object(turn, "read", fake_moving_read),
                patch.object(turn, "DOOR", ("true",)),
                patch.object(turn, "prepare", advance_both),
                self.assertRaisesRegex(SystemExit, "moved during checks"),
            ):
                turn.main("merge", "13")
            self.assertFalse(self.path.exists())

            # 4. Production PR still refuses when origin/production moves during prepare.
            prod_base = turn.fetch_main()
            turn.git("push", "-q", "origin", f"{prod_base}:refs/heads/production")
            wt_prod = common / "wt-prod"
            turn.git("worktree", "add", "-q", "-b", "feat-prod", str(wt_prod), prod_base)
            (wt_prod / "e.txt").write_text("echo\n")
            turn.git("-C", str(wt_prod), "add", "e.txt")
            turn.git("-C", str(wt_prod), "commit", "-qm", "add e")
            prod_head = turn.git("-C", str(wt_prod), "rev-parse", "HEAD")
            turn.git("-C", str(wt_prod), "push", "-q", "origin", "HEAD:refs/heads/feat-prod")

            prod_data = rest_pr(prod_head, base_ref="production", head_ref="feat-prod", number=14)
            fake_prod_read = make_rest_read(original_read, prod_data)

            def advance_production(pr, attempt, target="main", data=None):
                original_prepare(pr, attempt, target, data)
                (wt_main / "f.txt").write_text("foxtrot\n")
                turn.git("-C", str(wt_main), "add", "f.txt")
                turn.git("-C", str(wt_main), "commit", "-qm", "advance production")
                new_prod = turn.git("-C", str(wt_main), "rev-parse", "HEAD")
                turn.git("-C", str(wt_main), "push", "-q", "origin", f"{new_prod}:refs/heads/production")

            os.chdir(wt_prod)
            with (
                patch.object(turn, "read", fake_prod_read),
                patch.object(turn, "DOOR", ("true",)),
                patch.object(turn, "LAND_CHECK", ("true",)),
                patch.object(turn, "prepare", advance_production),
                self.assertRaisesRegex(SystemExit, "moved during checks"),
            ):
                turn.main("merge", "14")
            self.assertFalse(turn.files_of("production")[1].exists())
        finally:
            os.chdir(old_cwd)


class Interruption(Fixture):
    def test_interrupted_confirmation(self):
        head = self.ready
        # Terminate the child after git push returns, before the confirmation fetch.
        code = """import os, publication as p
direct = p.direct
def interrupted(*args):
    p.fetch = lambda branch: os._exit(73)
    direct(*args)
p.direct = interrupted
p.main('direct')"""
        result = subprocess.run([sys.executable, "-c", code],
                                env={**os.environ, "PYTHONPATH": str(Path(turn.__file__).parent)})
        self.assertEqual(result.returncode, 73)
        self.assertEqual(turn.fetch_main(), head)
        self.assertEqual(json.loads(self.path.read_text())["phase"], "publishing")
        with self.assertRaisesRegex(SystemExit, "Reconcile"):
            turn.main("direct")

    def test_outside_advance(self):
        head = self.ready
        def advance(branch="main"):
            other = self.commit("outside")
            turn.git("push", "-q", "origin", "HEAD:main")
            return other
        attempt = dict(head=head, base=self.base, attempt="test")
        with patch.object(turn, "fetch", advance):
            turn.direct(self.path, attempt, 1)
        self.assertNotEqual(turn.fetch_main(), head)


class Admission(Fixture):
    def test_outgoing_ref_and_history(self):
        script = ["bun", str(turn.ROOT / "scripts/gates/outgoing.ts")]
        zero = "0" * 40
        def check(lines, ok=False, mode=()):
            result = subprocess.run([*script, *mode], input="\n".join(lines)+"\n",
                                    text=True, capture_output=True)
            self.assertEqual(result.returncode == 0, ok, result.stderr)
        turn.fetch_main()
        leak = self.commit("sk-" + "z" * 30)
        clean = self.commit("reverted")
        turn.git("checkout", "-q", "--detach", self.ready)
        Path("README.md").write_text("unrelated dirty checkout")
        topic = f"topic {self.ready} refs/heads/topic {zero}"
        check([topic, f"second {leak} refs/heads/b {self.ready}"])
        check([f"second {clean} refs/heads/c {zero}"])
        check([f"tag {leak} refs/tags/v1 {zero}"])
        check([topic, f"(delete) {zero} refs/heads/old {self.base}"], True)
        check([f"(delete) {zero} refs/heads/main {self.base}"])
        check([f"HEAD {self.ready} refs/heads/main {self.base}"])
        check([f"HEAD {self.ready} refs/heads/main {self.base}"], True, ["--direct"])

    def test_no_hook_and_no_proof_cannot_publish(self):
        with patch.object(turn, "LAND_CHECK", ("true",)):
            with self.assertRaises(subprocess.CalledProcessError):
                turn.main("direct")
        self.assertEqual(turn.fetch_main(), self.base)

    def test_standalone_advice_requires_review_and_head_proof(self):
        self.base = self.commit("[]", "scripts/gates/retiring.json")
        turn.git("push", "-q", "origin", "HEAD:main")
        head = self.commit("ready")
        turn.git("push", "-q", "origin", "HEAD:refs/pull/7/head")
        gh = Path(".git/gh").resolve()
        gh.write_text(
            f"#!{sys.executable}\n"
            "import pathlib, sys\n"
            "assert sys.argv[1] == 'api', f'expected gh api, got {sys.argv}'\n"
            "ep = next(a for a in sys.argv[2:] if a.startswith('repos/'))\n"
            "if ep.endswith('/files'):\n"
            "    print('README.md')\n"
            "elif ep.endswith('/reviews'):\n"
            "    print('[]')\n"
            "elif ep.endswith('/status'):\n"
            "    print(pathlib.Path('.git/status.json').read_text())\n"
            "elif '/check-runs' in ep:\n"
            "    print('{\"check_runs\":[]}')\n"
            "elif '/pulls/' in ep:\n"
            "    print(pathlib.Path('.git/pr.json').read_text())\n"
            "else:\n"
            "    sys.exit(1)\n"
        )
        gh.chmod(0o755)
        env = dict(os.environ, GH_REPO="test/repo", LIFE_CODE_DIR=str(Path.cwd()),
                   PATH=str(gh.parent) + os.pathsep + os.environ["PATH"])
        body = f"## Focused review\nReviewed head: {head}\nResult: clear\nProof: Synthetic request returned the expected answer."

        def check(proof, status):
            Path(".git/pr.json").write_text(json.dumps(rest_pr(
                head, base_oid=self.base, body=proof, number=7,
            )))
            Path(".git/status.json").write_text(json.dumps({
                "statuses": [{"state": status.lower(), "context": "Life CI / apple"}],
            }))
            return subprocess.run([sys.executable, turn.__file__, "merge", "7", "--check-only"],
                                  env=env, capture_output=True, text=True, timeout=30)

        clear = check(body, "PENDING")
        self.assertIn("Ready to land on main", clear.stdout, clear.stderr)
        self.assertNotIn("Ready to land", check(body, "FAILURE").stdout)
        missing = check("", "PENDING")
        self.assertNotEqual(missing.returncode, 0)
        self.assertNotIn("Ready to land", missing.stdout)
        self.assertEqual(turn.fetch_main(), self.base)

    def test_pending_ci_advice_only_for_admitted_main_head(self):
        pending_status = {"state": "pending", "context": "Life CI / apple"}
        base_pr = rest_pr(self.ready, base_oid=self.base, body="reviewed")
        original = subprocess.check_output

        def advice(pr_changes=None, reviews=(), statuses=None, check_runs=(), workflow_runs=()):
            pr_payload = json.loads(json.dumps(base_pr))
            if pr_changes:
                for key, val in pr_changes.items():
                    if key == "head_ref":
                        pr_payload["head"]["ref"] = val
                    elif key == "head_oid":
                        pr_payload["head"]["sha"] = val
                    elif key == "head_repo":
                        pr_payload["head"]["repo"] = None if val is None else {"full_name": val}
                    elif key == "base_ref":
                        pr_payload["base"]["ref"] = val
                    elif key == "base_oid":
                        pr_payload["base"]["sha"] = val
                    else:
                        pr_payload[key] = val
            status_list = [pending_status] if statuses is None else statuses

            def fake(args, **opts):
                if args[0] == "gh":
                    self.assertEqual(args[1], "api")
                    self.assertEqual(opts["timeout"], 5)
                    ep = args[-1]
                    if ep.endswith("/reviews"):
                        return json.dumps(list(reviews))
                    if ep.endswith("/status"):
                        return json.dumps({"statuses": list(status_list)})
                    if "/check-runs" in ep:
                        return json.dumps({"check_runs": list(check_runs)})
                    if "/actions/runs" in ep:
                        return json.dumps({"workflow_runs": list(workflow_runs)})
                    return json.dumps(pr_payload)
                return original(args, **opts)
            with patch.object(subprocess, "check_output", fake), patch("sys.stdout", new_callable=io.StringIO) as out:
                try:
                    turn.advise("7", self.ready, self.base, "reviewed")
                except SystemExit as error:
                    self.assertIsInstance(error.code, str)
                return out.getvalue()

        self.assertIn("Ready to land on main", advice())
        self.assertIn("Pending Life CI is optional", advice(
            statuses=[],
            check_runs=[
                {"status": "in_progress", "conclusion": None, "check_suite": {"id": 10}},
                {"status": "completed", "conclusion": "success", "check_suite": {"id": 11}},
            ],
            workflow_runs=[{"check_suite_id": 10, "name": "Life CI"}, {"check_suite_id": 11, "name": "Other"}],
        ))
        self.assertEqual(advice(statuses=[pending_status, {"state": "failure", "context": "Life CI / apple"}]), "")
        self.assertEqual(advice(statuses=[pending_status, {"state": "pending", "context": "Other"}]), "")
        self.assertEqual(advice(
            statuses=[pending_status],
            check_runs=[{"status": "completed", "conclusion": "failure", "check_suite": {"id": 10}}],
            workflow_runs=[{"check_suite_id": 10, "name": "Life CI"}],
        ), "")
        self.assertEqual(advice(
            statuses=[pending_status],
            check_runs=[{"status": "queued", "conclusion": None, "check_suite": {"id": 20}}],
            workflow_runs=[{"check_suite_id": 20, "name": "Other"}],
        ), "")
        self.assertEqual(advice(statuses=[], check_runs=[{}]), "")
        self.assertIn("Ready to land on main", advice(pr_changes={"head_ref": "other"}))
        for change in [{"state": "closed"}, {"head_repo": "fork/repo"}, {"head_repo": None}, {"draft": True},
                       {"mergeable": False}, {"labels": [{"name": "Hold"}]},
                       {"head_ref": "main"}, {"head_oid": self.base}, {"base_ref": "production"},
                       {"body": "changed"}, {"base_oid": self.ready}]:
            self.assertEqual(advice(pr_changes=change), "")
        self.assertEqual(advice(reviews=[{"state": "CHANGES_REQUESTED", "user": {"login": "bob"}}]), "")
        self.assertEqual(advice(statuses=[]), "")
        with self.assertRaisesRegex(SystemExit, "No change"):
            turn.admit_snapshot(turn.map_rest_pr(base_pr), dict(head=self.ready, base=self.ready), "main")
        Path(turn.common_dir() / "life-admissions-paused").touch()
        self.assertEqual(advice(), "")

    def test_refuse_forks_drafts_and_holds(self):
        turn.git("push", "-q", "origin", "HEAD:topic")
        for pr_kw, reviews, reason in [
            (dict(head_repo="fork/repo"), [], "open same-repository PR"),
            (dict(head_repo=None), [], "open same-repository PR"),
            (dict(draft=True), [], "on hold, draft or awaiting approval"),
            (dict(), [{"state": "CHANGES_REQUESTED", "user": {"login": "alice"}}], "on hold, draft or awaiting approval"),
            (dict(labels=[{"name": "hold"}]), [], "on hold, draft or awaiting approval"),
        ]:
            original = turn.read
            data = rest_pr(self.ready, **pr_kw)
            fake = make_rest_read(original, data, reviews)
            with patch.object(turn, "read", fake), self.assertRaisesRegex(SystemExit, reason):
                turn.main("merge", "7")
            self.assertFalse(self.path.exists())

    def test_guard(self):
        Path("dirty").touch()
        with self.assertRaisesRegex(SystemExit, "local changes"):
            turn.main("direct")
        Path("dirty").unlink()
        head = self.commit("production", "package.json")
        with self.assertRaises(subprocess.CalledProcessError):
            turn.direct(self.path, dict(head=head, base=self.base), 1)
        self.assertEqual(turn.fetch_main(), self.base)

    def test_main_admits_on_review_without_landing_check(self):
        head = self.ready
        attempt = dict(head=head, base=self.base, tree=turn.git("rev-parse", "HEAD^{tree}"), phase="preparing", target="7", branch="main")
        data = rest_pr(head)
        fake = make_rest_read(turn.read, data)
        door = ("sh", "-c", 'printf "%s " "$@" > .git/door-args', "door")
        with patch.object(turn, "read", fake), patch.object(turn, "DOOR", door):
            with patch.object(turn, "LAND_CHECK", ("false",)):
                turn.prepare("7", attempt, "main")
        self.assertEqual(Path(".git/door-args").read_text(), "7 --prepare ")
        # A main PR never lands on production, and a production PR never on main.
        data["base"]["ref"] = "production"
        with patch.object(turn, "read", fake), self.assertRaisesRegex(SystemExit, "targeting main"):
            turn.prepare("7", attempt, "main")
        Path(turn.common_dir() / "life-admissions-paused").touch()
        data["base"]["ref"] = "main"
        with patch.object(turn, "read", fake), self.assertRaisesRegex(SystemExit, "paused"):
            turn.main("merge", "7")
        Path(turn.common_dir() / "life-admissions-paused").unlink()

    def test_landing(self):
        head = self.ready
        attempt = dict(head=head, base=self.base, tree=turn.git("rev-parse", "HEAD^{tree}"), phase="preparing", target="7", branch="main")
        turn.git("push", "-q", "origin", "HEAD:topic")
        data = rest_pr(head, base_ref="production")
        fake = make_rest_read(turn.read, data)
        with patch.object(turn, "read", fake), patch.object(turn, "DOOR", ("true",)):
            with patch.object(turn, "LAND_CHECK", ("false",)):
                with self.assertRaises(subprocess.CalledProcessError):
                    turn.prepare("7", attempt, "production")
            with patch.object(turn, "LAND_CHECK", ("sh", "-c", 'test "$HEAVY_LANE" = land')):
                turn.prepare("7", attempt, "production")
        self.assertEqual(turn.git("rev-parse", "origin/topic"), head)
        turn.record(self.path, attempt)
        with patch.dict(os.environ, LIFE_PUBLICATION_RECORD=str(self.path)):
            with self.assertRaisesRegex(SystemExit, "moved"):
                turn.mark("7", "main", head, head, attempt["tree"])
            turn.mark("7", "main", self.base, head, attempt["tree"])
            with self.assertRaisesRegex(SystemExit, "moved"):
                turn.mark("7", "main", self.base, head, attempt["tree"])
        with patch.object(os, "execvp", side_effect=RuntimeError("check-only")):
            with self.assertRaisesRegex(RuntimeError, "check-only"):
                turn.main("merge", "7", "--check-only")

    def test_same_file_candidate_is_checked_and_pinned(self):
        shared = self.commit("first\nunchanged\nlast\n")
        head = self.commit("topic\nunchanged\nlast\n")
        turn.git("checkout", "-q", "--detach", shared)
        base = self.commit("first\nunchanged\nmain\n")
        turn.git("push", "-q", "origin", "HEAD:main")
        turn.git("checkout", "-q", "topic")
        attempt = dict(**turn.snapshot(), base=base, phase="preparing", target="7", branch="main")
        expected = turn.git("merge-tree", "--write-tree", base, head)
        self.assertNotEqual(attempt["tree"], expected)
        data = rest_pr(head, base_ref="production")
        fake = make_rest_read(turn.read, data)
        before = turn.git("worktree", "list", "--porcelain")
        with patch.object(turn, "read", fake), patch.object(turn, "DOOR", ("true",)):
            with patch.object(turn, "LAND_CHECK", ("false",)):
                with self.assertRaises(subprocess.CalledProcessError):
                    turn.prepare("7", attempt, "production")
            self.assertEqual(turn.git("worktree", "list", "--porcelain"), before)
            turn.prepare("7", attempt, "production")
        proof = Path(".git/life-check-passed").read_text()
        self.assertIn(expected + " v2=", proof)
        self.assertNotIn(attempt["tree"] + " v2=", proof)
        self.assertEqual(turn.git("worktree", "list", "--porcelain"), before)
        self.assertEqual(turn.git("rev-parse", "HEAD"), head)
        turn.record(self.path, attempt)
        with patch.dict(os.environ, LIFE_PUBLICATION_RECORD=str(self.path)):
            with self.assertRaisesRegex(SystemExit, "moved"):
                turn.mark("7", "main", base, head, attempt["tree"])
            turn.mark("7", "main", base, head, expected)
        self.assertEqual(json.loads(self.path.read_text())["tree"], expected)

    def test_landing_refuses_stale_target_changed_head_and_failed_precheck(self):
        head = self.ready
        turn.git("push", "-q", "origin", "HEAD:topic")
        data = rest_pr(head, mergeable=None)
        fake = make_rest_read(turn.read, data)

        # Stale review evidence rejected by DOOR --check-only --ignore-base stops prepare before push.
        stale_attempt = dict(head=head, base=self.base, tree=turn.git("rev-parse", "HEAD^{tree}"), phase="preparing", target="7", branch="main")
        with patch.object(turn, "read", fake), patch.object(turn, "DOOR", ("false",)):
            with self.assertRaises(subprocess.CalledProcessError):
                turn.prepare("7", stale_attempt)

        # Advance origin/main on an unrelated file: prepare allows mergeable PRs, refuses conflicting/unknown.
        other = Path.cwd() / ".git/other-main"
        turn.git("worktree", "add", "-q", "--detach", str(other), self.base)
        (other / "CHANGELOG.md").write_text("moved main\n")
        turn.git("-C", str(other), "add", "CHANGELOG.md")
        turn.git("-C", str(other), "commit", "-qm", "move main")
        moved_base = turn.git("-C", str(other), "rev-parse", "HEAD")
        turn.git("-C", str(other), "push", "-q", "origin", "HEAD:refs/heads/main")
        stale_target = dict(head=head, base=moved_base, phase="preparing", target="7", branch="main")
        with patch.object(turn, "read", fake), patch.object(turn, "DOOR", ("true",)), patch.object(turn.time, "sleep"):
            with self.assertRaisesRegex(SystemExit, "behind origin/main"):
                turn.prepare("7", stale_target)
        data["mergeable"] = False
        with patch.object(turn, "read", fake), patch.object(turn, "DOOR", ("true",)):
            with self.assertRaisesRegex(SystemExit, "behind origin/main"):
                turn.prepare("7", stale_target)
        data["mergeable"] = True
        with patch.object(turn, "read", fake), patch.object(turn, "DOOR", ("true",)), patch.object(turn, "LAND_CHECK", ("true",)):
            turn.prepare("7", stale_target)
        # Conflicting edit on main is still refused even when GitHub says MERGEABLE.
        (other / "README.md").write_text("main edit\n")
        turn.git("-C", str(other), "add", "README.md")
        turn.git("-C", str(other), "commit", "-qm", "overlap main")
        overlap_base = turn.git("-C", str(other), "rev-parse", "HEAD")
        turn.git("-C", str(other), "push", "-q", "origin", "HEAD:refs/heads/main")
        with patch.object(turn, "read", fake), patch.object(turn, "DOOR", ("true",)):
            with self.assertRaisesRegex(SystemExit, "behind origin/main"):
                turn.prepare("7", dict(head=head, base=overlap_base, phase="preparing", target="7", branch="main"))
        self.assertEqual(turn.git("rev-parse", "HEAD"), head)
        self.assertEqual(turn.git("rev-parse", "origin/topic"), head)

        # Changed local head (unpushed commit) is also refused before publication.
        newer = self.commit("local-only")
        changed_head = dict(head=newer, base=self.base, tree=turn.git("rev-parse", "HEAD^{tree}"), phase="preparing", target="7", branch="main")
        with patch.object(turn, "read", fake), patch.object(turn, "DOOR", ("true",)):
            with self.assertRaisesRegex(SystemExit, "open same-repository PR"):
                turn.prepare("7", changed_head)
        self.assertEqual(turn.git("rev-parse", "origin/topic"), head)

    def pick_of(self, source, parent, tree=None):
        """The promoter's pick of a main commit onto parent; a given tree is an edited pick."""
        tree = tree or turn.git("merge-tree", "--write-tree", "--merge-base", f"{source}^", parent, source).split()[0]
        return turn.git("commit-tree", tree, "-p", parent, "-m", f"Fix\n\n{turn.PICK_TRAILER}: {source}")

    def main_with_fix(self):
        """Main past production (base): unrelated work, then a fix of its own file."""
        self.commit("other", "other.md")
        return self.commit("fixed", "fix.md")

    def test_promote_admits_a_pick_line_reaching_main(self):
        production = self.base
        main = self.main_with_fix()
        pick = self.pick_of(main, production)
        self.assertNotIn("other.md", turn.git("ls-tree", "--name-only", pick))
        turn.require_promotable(production, pick, main)
        turn.require_promotable(production, main, main)
        tree = turn.git("rev-parse", f"{main}^{{tree}}")
        root = turn.git("commit-tree", tree, "-m", "root")
        stray = turn.git("commit-tree", tree, "-p", root, "-p", production, "-m", "stray line")
        unpicked = turn.git("commit-tree", tree, "-p", production, "-m", "One parent, no pick")
        edited = self.pick_of(main, production, tree)
        on_pick = turn.git("commit-tree", tree, "-p", pick, "-m", "Not a pick on a pick")
        for refused in (stray, unpicked, edited, on_pick):
            with self.assertRaisesRegex(SystemExit, "no longer reaches main"):
                turn.require_promotable(production, refused, main)
        with self.assertRaisesRegex(SystemExit, "no longer descends from production"):
            turn.require_promotable(pick, main, main)

    def test_sync_folds_a_pick_only_production_with_main_tree(self):
        main = self.main_with_fix()
        production = self.pick_of(main, self.base)
        self.assertNotIn("other.md", turn.git("ls-tree", "--name-only", production))
        self.assertTrue(turn.is_picked_only(production, main))
        hotfix = turn.git("commit-tree", turn.git("rev-parse", f"{self.base}^{{tree}}"), "-p", production, "-m", "Hotfix")
        self.assertFalse(turn.is_picked_only(hotfix, main))
        self.assertFalse(turn.is_picked_only(self.pick_of(hotfix, self.base), main))
        # A trailer on edited content (here the source's whole tree) is not a pick: Git's own merge folds it.
        self.assertFalse(turn.is_picked_only(self.pick_of(main, self.base, turn.git("rev-parse", f"{main}^{{tree}}")), main))
        turn.git("push", "-q", "origin", f"{main}:refs/heads/main", f"{production}:refs/heads/production")
        lock_path, path = turn.files_of("main")
        with lock_path.open("a") as lock:
            turn.sync(production, main, path, lock)
        fold = turn.fetch_main()
        self.assertEqual(turn.git("rev-list", "--parents", "-n", "1", fold).split()[1:], [main, production])
        self.assertEqual(turn.git("rev-parse", f"{fold}^{{tree}}"), turn.git("rev-parse", f"{main}^{{tree}}"))

    def test_promote_and_fold_verify_path_scoped_picks(self):
        production = self.base
        self.commit("post-batch-only", "post.md")
        # Multi-file main commit touching both a pinned-batch file and a post-batch file.
        Path("fix.md").write_text("fixed\n")
        Path("post.md").write_text("post-updated\n")
        turn.git("add", "fix.md", "post.md")
        turn.git("commit", "-q", "-m", "bundled fix")
        main = turn.git("rev-parse", "HEAD")

        scoped_tree = turn.scoped_tree_of(f"{main}^", main, ["fix.md"])
        self.assertIsNotNone(scoped_tree)
        merged_tree = turn.git("merge-tree", "--write-tree", "--merge-base", f"{main}^", production, scoped_tree).split()[0]
        scoped_pick = turn.git(
            "commit-tree", merged_tree, "-p", production,
            "-m", f"Fix\n\n{turn.PICK_TRAILER}: {main}\n{turn.PICK_PATHS_TRAILER}: fix.md",
        )
        self.assertNotIn("post.md", turn.git("ls-tree", "--name-only", scoped_pick))
        turn.require_promotable(production, scoped_pick, main)
        self.assertTrue(turn.is_picked_only(scoped_pick, main))

        # Tampering with the tree or Picked-paths trailer is refused.
        full_tree = turn.git("rev-parse", f"{main}^{{tree}}")
        tampered = turn.git(
            "commit-tree", full_tree, "-p", production,
            "-m", f"Fix\n\n{turn.PICK_TRAILER}: {main}\n{turn.PICK_PATHS_TRAILER}: fix.md",
        )
        self.assertFalse(turn.is_verified_pick(tampered, main))
        bad_path = turn.git(
            "commit-tree", merged_tree, "-p", production,
            "-m", f"Fix\n\n{turn.PICK_TRAILER}: {main}\n{turn.PICK_PATHS_TRAILER}: ../fix.md",
        )
        self.assertFalse(turn.is_verified_pick(bad_path, main))
        # Magic pathspec must not match a real file or forge a new path.
        self.assertIsNone(turn.scoped_tree_of(f"{main}^", main, [":/fix.md"]))
        # Multiple or empty Picked-paths trailers are refused.
        dup_trailer = turn.git(
            "commit-tree", merged_tree, "-p", production,
            "-m", f"Fix\n\n{turn.PICK_TRAILER}: {main}\n{turn.PICK_PATHS_TRAILER}: fix.md,\n{turn.PICK_PATHS_TRAILER}: post.md",
        )
        self.assertFalse(turn.is_verified_pick(dup_trailer, main))
        empty_trailer = turn.git(
            "commit-tree", merged_tree, "-p", production,
            "-m", f"Fix\n\n{turn.PICK_TRAILER}: {main}\n{turn.PICK_PATHS_TRAILER}:",
        )
        self.assertFalse(turn.is_verified_pick(empty_trailer, main))

    def test_door_measure_trigger_runs_detached_after_lock_release(self):
        # Parses verified squash SHA from merge-pr.ts's stable verification line only.
        squash_a = "a" * 40
        squash_b = "b" * 40
        self.assertEqual(
            turn.parse_landed_sha(
                json.dumps({"sha": squash_a, "merged": True})
                + f"\nVerified remote squash {squash_a} on origin/main for #7\n"
            ),
            squash_a,
        )
        self.assertEqual(
            turn.parse_landed_sha(f"Verified remote squash {squash_b} on origin/main for #7\n"),
            squash_b,
        )
        self.assertIsNone(turn.parse_landed_sha(json.dumps({"sha": squash_a, "merged": True})))
        self.assertIsNone(turn.parse_landed_sha("unrelated output"))

        head = self.ready
        turn.git("push", "-q", "origin", "HEAD:topic")
        marker = Path.cwd() / ".git/measure-probe.json"
        lock_path, _ = turn.files_of("main")
        probe = Path.cwd() / ".git/measure-probe.py"
        probe.write_text(
            "import fcntl, json, os, pathlib, sys\n"
            "lock_file = pathlib.Path(sys.argv[1])\n"
            "marker = pathlib.Path(sys.argv[2])\n"
            "with lock_file.open('a') as f:\n"
            "    try:\n"
            "        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
            "        lock_free = True\n"
            "        fcntl.flock(f, fcntl.LOCK_UN)\n"
            "    except BlockingIOError:\n"
            "        lock_free = False\n"
            "marker.write_text(json.dumps({\n"
            "    'args': sys.argv[3:],\n"
            "    'cwd': os.getcwd(),\n"
            "    'lock_free': lock_free,\n"
            "    'has_pub_record': 'LIFE_PUBLICATION_RECORD' in os.environ,\n"
            "    'has_heavy_lane': 'HEAVY_LANE' in os.environ,\n"
            "}))\n"
            "sys.exit(42)\n"
        )
        measure_cmd = (sys.executable, str(probe), str(lock_path), str(marker))

        def wait_marker():
            for _ in range(100):
                if marker.exists() and marker.read_text().strip():
                    return json.loads(marker.read_text())
                time.sleep(0.05)
            self.fail("detached measure probe did not write marker")

        # 1. PR squash landing on main: captures exact squash SHA, runs detached from common dir after lock release, ignores exit code 42.
        data = rest_pr(head)
        original_read = turn.read
        fake_read = make_rest_read(original_read, data)
        door_script = Path.cwd() / ".git/fake-door.py"
        door_script.write_text(
            "import sys\n"
            "if '--check-only' in sys.argv or '--prepare' in sys.argv:\n"
            "    sys.exit(0)\n"
            f"print('Verified remote squash {squash_a} on origin/main for #7')\n"
        )
        env_clean = {k: v for k, v in os.environ.items() if k != "LIFE_DOOR_MEASURE"}
        with (
            patch.dict(os.environ, env_clean, clear=True),
            patch.object(turn, "read", fake_read),
            patch.object(turn, "DOOR", (sys.executable, str(door_script))),
            patch.object(turn, "DOOR_MEASURE", measure_cmd),
        ):
            turn.main("merge", "7")
        got = wait_marker()
        self.assertTrue(got["lock_free"])
        self.assertFalse(got["has_pub_record"])
        self.assertFalse(got["has_heavy_lane"])
        self.assertEqual(Path(got["cwd"]).resolve(), turn.common_dir().resolve())
        self.assertEqual(got["args"][:4], ["--target", "7", "--sha", squash_a])
        self.assertNotIn("--base", got["args"])
        marker.unlink()

        # 2. PR targeting production does not trigger post-land measurement.
        turn.git("push", "-q", "origin", f"{self.base}:refs/heads/production")
        prod_data = rest_pr(head, base_ref="production")
        fake_prod_read = make_rest_read(original_read, prod_data)
        with (
            patch.dict(os.environ, env_clean, clear=True),
            patch.object(turn, "read", fake_prod_read),
            patch.object(turn, "DOOR", (sys.executable, str(door_script))),
            patch.object(turn, "LAND_CHECK", ("true",)),
            patch.object(turn, "DOOR_MEASURE", measure_cmd),
        ):
            turn.main("merge", "7")
        time.sleep(0.1)
        self.assertFalse(marker.exists())

        # 3. Off switch file suppresses trigger.
        off_file = turn.common_dir() / "life-door" / "off"
        off_file.parent.mkdir(parents=True, exist_ok=True)
        off_file.touch()
        with (
            patch.dict(os.environ, env_clean, clear=True),
            patch.object(turn, "read", fake_read),
            patch.object(turn, "DOOR", (sys.executable, str(door_script))),
            patch.object(turn, "DOOR_MEASURE", measure_cmd),
        ):
            turn.main("merge", "7")
        time.sleep(0.1)
        self.assertFalse(marker.exists())
        off_file.unlink()

        # 4. Direct push landing triggers with --target direct, exact pushed HEAD, and --base old main tip.
        with (
            patch.dict(os.environ, env_clean, clear=True),
            patch.object(turn, "DOOR_MEASURE", measure_cmd),
        ):
            turn.main("direct")
        got_direct = wait_marker()
        self.assertTrue(got_direct["lock_free"])
        self.assertEqual(got_direct["args"][:4], ["--target", "direct", "--sha", head])
        self.assertIn("--base", got_direct["args"])
        self.assertEqual(got_direct["args"][got_direct["args"].index("--base") + 1], self.base)

    def test_merge_fetches_pr_head_from_another_branch_and_still_guards_head_mismatch(self):
        pr_head = self.ready
        pr_tree = turn.git("rev-parse", f"{pr_head}^{{tree}}")
        turn.git("push", "-q", "origin", "HEAD:topic")
        # Switch to a clean checkout of main under another branch name: not the PR's branch.
        turn.git("checkout", "-q", "-b", "other-work", self.base)
        other_head = turn.git("rev-parse", "HEAD")
        self.assertNotEqual(other_head, pr_head)

        data = rest_pr(pr_head)
        original_read = turn.read
        fake_read = make_rest_read(original_read, data)

        captured = Path.cwd() / ".git/captured-attempt.json"
        door_script = Path.cwd() / ".git/capture-door.py"
        door_script.write_text(
            "import json, os, pathlib, sys\n"
            "if '--check-only' in sys.argv or '--prepare' in sys.argv:\n"
            "    sys.exit(0)\n"
            f"pathlib.Path({str(captured)!r}).write_text(pathlib.Path(os.environ['LIFE_PUBLICATION_RECORD']).read_text())\n"
            f"print('Verified remote squash ' + 'a' * 40 + ' on origin/main for #7')\n"
        )
        # 1. Merging from another branch admits and records the fetched PR head.
        with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", (sys.executable, str(door_script))):
            turn.main("merge", "7")
        recorded = json.loads(captured.read_text())
        self.assertEqual(recorded["head"], pr_head)
        self.assertEqual(recorded["tree"], pr_tree)
        self.assertEqual(recorded["candidateTree"], pr_tree)
        self.assertEqual(recorded["base"], self.base)
        self.assertEqual(turn.git("rev-parse", "HEAD"), other_head)
        captured.unlink()

        # 2. Detached HEAD checkout also works.
        turn.git("checkout", "-q", "--detach", self.base)
        with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", (sys.executable, str(door_script))):
            turn.main("merge", "7")
        self.assertEqual(json.loads(captured.read_text())["head"], pr_head)
        captured.unlink()

        # 3. Privacy scrub runs on the fetched PR commits even when the local checkout is clean.
        turn.git("checkout", "-q", "topic")
        leaked_head = self.commit("sk-" + "z" * 30, "leak.txt")
        turn.git("push", "-q", "origin", "HEAD:topic")
        turn.git("checkout", "-q", "other-work")
        data["head"]["sha"] = leaked_head
        with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", (sys.executable, str(door_script))):
            with self.assertRaises(subprocess.CalledProcessError):
                turn.main("merge", "7")
        self.assertFalse(captured.exists())
        # Restore origin/topic to clean pr_head.
        turn.git("push", "-q", "--force", "origin", f"{pr_head}:refs/heads/topic")
        data["head"]["sha"] = pr_head

        # 4. Production emergency PR from another branch runs check_candidate in a detached checkout for the PR tree.
        turn.git("push", "-q", "origin", f"{self.base}:refs/heads/production")
        prod_data = rest_pr(pr_head, base_ref="production")
        fake_prod = make_rest_read(original_read, prod_data)
        attempt = dict(head=pr_head, tree=pr_tree, base=self.base, phase="preparing", target="7", branch="production")
        with patch.object(turn, "read", fake_prod), patch.object(turn, "DOOR", ("true",)):
            turn.prepare("7", attempt, "production")
        proof = Path(".git/life-check-passed").read_text()
        self.assertIn(pr_tree + " v2=", proof)
        self.assertNotIn(turn.git("rev-parse", "HEAD^{tree}") + " v2=", proof)

        # 5. Fetched remote head mismatch (e.g. force-pushed on origin) and invalid refspec are refused.
        data["head"]["sha"] = other_head
        with patch.object(turn, "read", fake_read), self.assertRaisesRegex(SystemExit, "does not match PR head"):
            turn.main("merge", "7")
        data["head"]["sha"] = pr_head
        bad_ref = turn.map_rest_pr(rest_pr(pr_head, head_ref="topic:refs/heads/other"))
        with self.assertRaisesRegex(SystemExit, "open same-repository PR"):
            turn.fetch_pr_head(bad_ref, "main")

        # 6. PR head moving during prepare checks is refused under the lock before publishing.
        turn.git("checkout", "-q", "topic")
        moved_head = self.commit("pushed during prepare", "MOVED.md")
        turn.git("checkout", "-q", "other-work")
        def move_during_prepare(pr, attempt, target="main", data=None):
            turn.prepare_orig(pr, attempt, target, data)
            turn.git("push", "-q", "origin", f"{moved_head}:refs/heads/topic")
            data_ref["head"]["sha"] = moved_head
        data_ref = json.loads(json.dumps(data))
        fake_moving = make_rest_read(original_read, data_ref)
        turn.prepare_orig = turn.prepare
        try:
            with (patch.object(turn, "read", fake_moving),
                  patch.object(turn, "DOOR", (sys.executable, str(door_script))),
                  patch.object(turn, "prepare", move_during_prepare),
                  self.assertRaisesRegex(SystemExit, "moved during checks")):
                turn.main("merge", "7")
        finally:
            del turn.prepare_orig
        self.assertFalse(captured.exists())
        turn.git("push", "-q", "--force", "origin", f"{pr_head}:refs/heads/topic")

        # 7. Standing on the PR's own branch with an unpushed local commit is still refused.
        turn.git("checkout", "-q", "topic")
        self.assertNotEqual(turn.git("rev-parse", "HEAD"), pr_head)
        with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", ("true",)):
            with self.assertRaisesRegex(SystemExit, "neither origin/main nor the PR head|Local branch topic .* differs from PR head"):
                turn.main("merge", "7")
        self.assertFalse(self.path.exists())

    def test_unknown_mergeable_retries_when_clean_and_still_refuses_conflicts_or_stuck_unknown(self):
        head = self.ready
        turn.git("push", "-q", "origin", "HEAD:topic")
        other = Path.cwd() / ".git/other-main-unknown"
        turn.git("worktree", "add", "-q", "--detach", str(other), self.base)
        (other / "CHANGELOG.md").write_text("unrelated main change\n")
        turn.git("-C", str(other), "add", "CHANGELOG.md")
        turn.git("-C", str(other), "commit", "-qm", "move main")
        moved_base = turn.git("-C", str(other), "rev-parse", "HEAD")
        turn.git("-C", str(other), "push", "-q", "origin", "HEAD:refs/heads/main")
        expected_tree = turn.git("merge-tree", "--write-tree", moved_base, head)

        attempt = dict(head=head, base=moved_base, tree=turn.git("rev-parse", f"{head}^{{tree}}"),
                       phase="preparing", target="7", branch="main")
        original_read = turn.read

        # 1. UNKNOWN -> MERGEABLE on retry succeeds for a clean merge-tree.
        states = iter([None, True])
        sleeps = []
        fake_resolving = make_rest_read(original_read, lambda: rest_pr(head, mergeable=next(states)))
        with patch.object(turn, "read", fake_resolving), patch.object(turn.time, "sleep", sleeps.append):
            self.assertEqual(turn.admit("7", attempt, "main"), expected_tree)
        self.assertEqual(sleeps, [turn.MERGEABLE_RETRY_DELAY])

        # 2. Persistent UNKNOWN still refuses after bounded retries.
        sleeps.clear()
        fake_stuck = make_rest_read(original_read, rest_pr(head, mergeable=None))
        with patch.object(turn, "read", fake_stuck), patch.object(turn.time, "sleep", sleeps.append):
            with self.assertRaisesRegex(SystemExit, "behind origin/main.*mergeable=UNKNOWN"):
                turn.admit("7", attempt, "main")
        self.assertEqual(len(sleeps), turn.MERGEABLE_RETRIES)

        # 3. Draft PR or real merge-tree conflict does not sleep/retry even when mergeable is UNKNOWN.
        sleeps.clear()
        fake_draft = make_rest_read(original_read, rest_pr(head, draft=True, mergeable=None))
        with patch.object(turn, "read", fake_draft), patch.object(turn.time, "sleep", sleeps.append):
            with self.assertRaisesRegex(SystemExit, "draft"):
                turn.admit("7", attempt, "main")
        self.assertEqual(sleeps, [])

        (other / "README.md").write_text("conflicting main edit\n")
        turn.git("-C", str(other), "add", "README.md")
        turn.git("-C", str(other), "commit", "-qm", "conflict main")
        conflict_base = turn.git("-C", str(other), "rev-parse", "HEAD")
        with patch.object(turn, "read", fake_stuck), patch.object(turn.time, "sleep", sleeps.append):
            with self.assertRaisesRegex(SystemExit, "behind origin/main"):
                turn.admit("7", {**attempt, "base": conflict_base}, "main")
        self.assertEqual(sleeps, [])

    def test_merge_refuses_dirty_or_stale_door_files(self):
        # Seed a tracked .work-on-code.json on main and branch topic off it.
        turn.git("checkout", "-q", "-b", "main-seed", self.base)
        base = self.commit('{"strict":["scripts/doors/publication.py"]}\n', ".work-on-code.json")
        turn.git("push", "-q", "origin", "HEAD:main")
        turn.git("checkout", "-q", "-b", "pr-branch", base)
        pr_head = self.commit("pr change\n", "README.md")
        turn.git("push", "-q", "origin", "HEAD:pr-branch")
        # Work from a separate clean checkout on base.
        turn.git("checkout", "-q", "-b", "caller", base)
        data = rest_pr(pr_head, head_ref="pr-branch")
        fake_read = make_rest_read(turn.read, data)

        # 1. Uncommitted edit to .work-on-code.json is refused before DOOR runs.
        Path(".work-on-code.json").write_text('{"strict":[]}\n')
        with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", ("false",)):
            with self.assertRaisesRegex(SystemExit, "local changes in this checkout"):
                turn.main("merge", "7")
        turn.git("checkout", "--", ".work-on-code.json")

        # 2. An untracked file is also refused (it could shadow a module the door imports).
        extra_door = Path("scripts/doors/untracked.py")
        extra_door.parent.mkdir(parents=True, exist_ok=True)
        extra_door.write_text("# stray\n")
        with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", ("false",)):
            with self.assertRaisesRegex(SystemExit, "local changes in this checkout"):
                turn.main("merge", "7")
        extra_door.unlink()

        # 3. Clean checkout whose door files differ from origin/main (stale checkout) is refused.
        other = Path.cwd() / ".git/newer-main"
        turn.git("worktree", "add", "-q", "--detach", str(other), base)
        (other / ".work-on-code.json").write_text('{"strict":["scripts/doors/publication.py","tools/merge-pr.sh"]}\n')
        turn.git("-C", str(other), "add", ".work-on-code.json")
        turn.git("-C", str(other), "commit", "-qm", "tighten strict policy")
        turn.git("-C", str(other), "push", "-q", "origin", "HEAD:refs/heads/main")
        with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", ("false",)):
            with self.assertRaisesRegex(SystemExit, "neither origin/main nor the PR head"):
                turn.main("merge", "7")
        self.assertFalse(self.path.exists())

    def test_only_a_refused_merge_clears_its_record(self):
        turn.git("push", "-q", "origin", "HEAD:topic")
        data = rest_pr(self.ready)
        fake_read = make_rest_read(turn.read, data)
        source = (turn.ROOT / "scripts/doors/merge-pr.ts").read_text()
        self.assertIn(f"MERGE_REFUSED_EXIT = {turn.MERGE_REFUSED_EXIT};", source)
        for code, stays in ((turn.MERGE_REFUSED_EXIT, False), (1, True)):
            door = ("sh", "-c", f'[ "$2" = --prepare ] || exit {code}', "door")
            with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", door):
                with self.assertRaises(subprocess.CalledProcessError) as failed:
                    turn.main("merge", "7")
            self.assertEqual(failed.exception.returncode, code)
            self.assertEqual(self.path.exists(), stays)

    def test_prepare_runs_outside_lock_and_locked_door_omits_prepare(self):
        head = self.ready
        turn.git("push", "-q", "origin", "HEAD:topic")
        data = rest_pr(head)
        fake_read = make_rest_read(turn.read, data)
        lock_path, _ = turn.files_of("main")
        calls_file = Path.cwd() / ".git/door-calls.jsonl"
        door_script = Path.cwd() / ".git/lock-probe-door.py"
        door_script.write_text(
            "import fcntl, json, pathlib, sys\n"
            f"lock_path = pathlib.Path({str(lock_path)!r})\n"
            f"calls_file = pathlib.Path({str(calls_file)!r})\n"
            "with lock_path.open('a') as f:\n"
            "    try:\n"
            "        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
            "        lock_held = False\n"
            "        fcntl.flock(f, fcntl.LOCK_UN)\n"
            "    except BlockingIOError:\n"
            "        lock_held = True\n"
            "with calls_file.open('a') as out:\n"
            "    out.write(json.dumps({'args': sys.argv[1:], 'lock_held': lock_held}) + '\\n')\n"
            "if '--prepare' in sys.argv:\n"
            "    sys.exit(0)\n"
            "print('Verified remote squash ' + 'a' * 40 + ' on origin/main for #7')\n"
        )
        with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", (sys.executable, str(door_script))):
            turn.main("merge", "7")
        calls = [json.loads(line) for line in calls_file.read_text().splitlines()]
        self.assertEqual(
            calls,
            [
                {"args": ["7", "--prepare"], "lock_held": False},
                {"args": ["7"], "lock_held": True},
            ],
        )

    def test_hunk_scoped_pick_verification_and_tamper_rejection(self):
        # Set up pinned base with a multi-line CRLF file (no final LF) and conflicting git diff config / -diff attr.
        turn.git("checkout", "-q", "-b", "hunk-base", self.base)
        (Path(".gitattributes")).write_text("*.txt -diff\n")
        (Path("data.txt")).write_bytes(b"dup\r\ndup\r\nkeep\r\nold-a\r\nmid\r\nold-b")
        (Path("other.txt")).write_text("before\n")
        turn.git("add", ".gitattributes", "data.txt", "other.txt")
        turn.git("commit", "-qm", "seed hunk base")
        pin = turn.git("rev-parse", "HEAD")

        # Conflicting local config must not change hunk numbering or textual detection.
        turn.git("config", "diff.interHunkContext", "10")
        turn.git("config", "core.bigFileThreshold", "1")

        # Bundled commit modifies data.txt in 2 hunks (hunk 1 adds 2 lines, hunk 2 replaces old-b) and other.txt.
        (Path("data.txt")).write_bytes(b"ins1\r\nins2\r\ndup\r\ndup\r\nkeep\r\nold-a\r\nmid\r\nfixed-b")
        (Path("other.txt")).write_text("after\n")
        turn.git("add", "data.txt", "other.txt")
        turn.git("commit", "-qm", "bundled main commit")
        bundled = turn.git("rev-parse", "HEAD")
        turn.git("push", "-q", "origin", "HEAD:main")

        # 1. Valid hunk-only pick (hunk 2 of data.txt) passes verification even under GIT_DIFF_OPTS=-u3 and preserves CRLF / no final LF.
        with patch.dict(os.environ, {"GIT_DIFF_OPTS": "-u3"}):
            scoped = turn.scoped_tree_of(pin, bundled, (), (("data.txt", [2]),))
            self.assertIsNotNone(scoped)
            expected_blob = b"dup\r\ndup\r\nkeep\r\nold-a\r\nmid\r\nfixed-b"
            actual_blob = subprocess.run(["git", "cat-file", "blob", f"{scoped}:data.txt"], capture_output=True).stdout
            self.assertEqual(actual_blob, expected_blob)
            valid_pick = turn.git(
                "commit-tree", scoped, "-p", pin, "-m",
                f"Fix\n\n{turn.PICK_TRAILER}: {bundled}\n{turn.PICK_HUNKS_TRAILER}: data.txt#2",
            )
            self.assertTrue(turn.is_verified_pick(valid_pick, bundled))

        # 2. Valid disjoint Picked-paths + Picked-hunks passes verification.
        combined = turn.scoped_tree_of(pin, bundled, ("other.txt",), (("data.txt", [2]),))
        self.assertIsNotNone(combined)
        combined_pick = turn.git(
            "commit-tree", combined, "-p", pin, "-m",
            f"Fix\n\n{turn.PICK_TRAILER}: {bundled}\n{turn.PICK_PATHS_TRAILER}: other.txt\n{turn.PICK_HUNKS_TRAILER}: data.txt#2",
        )
        self.assertTrue(turn.is_verified_pick(combined_pick, bundled))

        # 3. Tampered tree (both hunks applied, but trailer claims only hunk 2) is rejected.
        tampered_pick = turn.git(
            "commit-tree", turn.git("rev-parse", f"{bundled}^{{tree}}"), "-p", pin, "-m",
            f"Fix\n\n{turn.PICK_TRAILER}: {bundled}\n{turn.PICK_HUNKS_TRAILER}: data.txt#2",
        )
        self.assertFalse(turn.is_verified_pick(tampered_pick, bundled))

        # 4. Overlapping Picked-paths and Picked-hunks on the same file is rejected.
        overlap_pick = turn.git(
            "commit-tree", scoped, "-p", pin, "-m",
            f"Fix\n\n{turn.PICK_TRAILER}: {bundled}\n{turn.PICK_PATHS_TRAILER}: data.txt\n{turn.PICK_HUNKS_TRAILER}: data.txt#2",
        )
        self.assertFalse(turn.is_verified_pick(overlap_pick, bundled))

        # 5. Trailing \x1f, \x1e, \ufeff, non-ASCII digits, and malformed trailers are rejected identically to TS.
        self.assertIs(turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: data.txt#2\x1f"), False)
        self.assertIs(turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: data.txt#2\x1e"), False)
        self.assertIs(turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: data.txt#2\ufeff"), False)
        self.assertIs(turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: data.txt#1\u0662"), False)
        self.assertIs(turn.parse_pick_paths(f"{turn.PICK_PATHS_TRAILER}: data.txt\x1f"), False)
        self.assertIs(turn.parse_pick_paths(f"{turn.PICK_PATHS_TRAILER}: data.txt\x1e"), False)
        self.assertIs(turn.parse_pick_paths(f"{turn.PICK_PATHS_TRAILER}: data.txt\ufeff"), False)
        self.assertIs(turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: data.txt#02"), False)
        self.assertIs(turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: data.txt#9007199254740992"), False)
        self.assertIs(turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: data.txt#2+1"), False)
        self.assertIs(turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: b.txt#1, a.txt#1"), False)
        self.assertIs(turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: "), False)
        # UTF-8 byte order check: U+E000 (ef 80 80) sorts BEFORE U+10000 (f0 90 80 80) in UTF-8, unlike UTF-16.
        self.assertEqual(
            turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: \ue000.txt#1, \U00010000.txt#1"),
            [("\ue000.txt", [1]), ("\U00010000.txt", [1])],
        )
        self.assertIs(
            turn.parse_pick_hunks(f"{turn.PICK_HUNKS_TRAILER}: \U00010000.txt#1, \ue000.txt#1"),
            False,
        )
        # Trailing \x1f inside an actual commit trailer is rejected by is_verified_pick.
        ctrl_pick = turn.git(
            "commit-tree", scoped, "-p", pin, "-m",
            f"Fix\n\n{turn.PICK_TRAILER}: {bundled}\n{turn.PICK_HUNKS_TRAILER}: data.txt#2\x1f",
        )
        self.assertFalse(turn.is_verified_pick(ctrl_pick, bundled))

        # 6. Binary NUL blob is rejected.
        self.assertIsNone(turn.splice_selected_hunks(b"a\x00\n", b"b\x00\n", b"--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n", [1]))

    def test_rest_pr_mapping_reviews_and_zero_graphql(self):
        for url in (
            "https://github.com/acme/life.git",
            "https://github.com/acme/life",
            "ssh://git@github.com/acme/life.git",
            "git@github.com:acme/life.git",
        ):
            self.assertEqual(turn.parse_repository(url), "acme/life")
        self.assertIsNone(turn.parse_repository("/tmp/local/.git/remote"))

        self.assertEqual(turn.map_rest_pr(rest_pr(self.ready, state="open"))["state"], "OPEN")
        self.assertEqual(turn.map_rest_pr(rest_pr(self.ready, state="closed", merged=True))["state"], "MERGED")
        self.assertEqual(turn.map_rest_pr(rest_pr(self.ready, state="closed", merged=False))["state"], "CLOSED")
        self.assertEqual(turn.map_rest_pr(rest_pr(self.ready, mergeable=True))["mergeable"], "MERGEABLE")
        self.assertEqual(turn.map_rest_pr(rest_pr(self.ready, mergeable=False))["mergeable"], "CONFLICTING")
        self.assertEqual(turn.map_rest_pr(rest_pr(self.ready, mergeable=None))["mergeable"], "UNKNOWN")
        self.assertFalse(turn.map_rest_pr(rest_pr(self.ready, head_repo="Test/Repo", base_repo="test/repo"))["isCrossRepository"])
        self.assertTrue(turn.map_rest_pr(rest_pr(self.ready, head_repo="fork/repo"))["isCrossRepository"])
        self.assertTrue(turn.map_rest_pr(rest_pr(self.ready, head_repo=None))["isCrossRepository"])
        self.assertTrue(turn.map_rest_pr(rest_pr(self.ready, draft=True))["isDraft"])

        # Review decision: CHANGES_REQUESTED blocks even after COMMENTED, clears only on APPROVED/DISMISSED by same reviewer.
        self.assertEqual(turn.review_decision_of([
            {"state": "CHANGES_REQUESTED", "user": {"login": "bob"}},
            {"state": "COMMENTED", "user": {"login": "bob"}},
        ]), "CHANGES_REQUESTED")
        self.assertEqual(turn.review_decision_of([
            [{"state": "CHANGES_REQUESTED", "user": {"login": "bob"}}],
            [{"state": "APPROVED", "user": {"login": "bob"}}],
        ]), "")
        self.assertEqual(turn.review_decision_of([
            {"state": "CHANGES_REQUESTED", "user": {"login": "bob"}},
            {"state": "DISMISSED", "user": {"login": "bob"}},
        ]), "")
        self.assertEqual(turn.review_decision_of([
            {"state": "APPROVED", "user": {"login": "alice"}},
            {"state": "CHANGES_REQUESTED", "user": {"login": "bob"}},
        ]), "CHANGES_REQUESTED")

        # Full merge flow issues only REST `gh api` calls (zero `gh pr view` GraphQL calls).
        turn.git("push", "-q", "origin", "HEAD:topic")
        calls = []
        fake_read = make_rest_read(turn.read, rest_pr(self.ready), calls=calls)
        door_script = Path.cwd() / ".git/rest-door.py"
        door_script.write_text(
            "import sys\n"
            "if '--prepare' in sys.argv:\n"
            "    sys.exit(0)\n"
            "print('Verified remote squash ' + 'a' * 40 + ' on origin/main for #7')\n"
        )
        with patch.object(turn, "read", fake_read), patch.object(turn, "DOOR", (sys.executable, str(door_script))):
            turn.main("merge", "7")
        self.assertTrue(calls)
        self.assertTrue(all(call[:2] == ("gh", "api") for call in calls), calls)
        self.assertFalse(any("view" in call for call in calls), calls)


if __name__ == "__main__":
    unittest.main()
