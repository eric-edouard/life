# Releasing Life for macOS, Windows and TestFlight

A public minor release selects the changed platforms. Desktop downloads go to GitHub and iOS builds go to the internal Pilots group.

The owner's own Mac, iPhone and relays follow main by themselves: `tools/release-main.sh` (three
LaunchAgents, `install <mail-to>` once) swaps the Mac app, sends a phone build over the air (the install page on his tailnet) and
deploys the push relay and the web relay for what each landing touches, 10 minutes after main was last seen to move
(or once work has waited 15 minutes, so a steady stream of landings never starves delivery); routine build or single-rollback failures launch a repair builder quietly, mailing him only on failed recovery, stopped recovery, or repeated rollbacks;
a new phone build reaches him as the install page's notification, never a mail. The phone never waits for main to rest: it gets its new build at once, at most one every 60 minutes (15 after a try that delivered none), and waits while this Mac is offline in Tailscale (a VPN cuts it), which serves the install page. GitHub compiles it (or first the compile command, when set) and the Mac signs it ("Phone builds" below). A swap held by an
open agent turn, by his ask however long it works, or by a night run until its backup is made (`night_running`, `tools/build-and-swap.sh`), is never marked failed and shows as `waiting` in `status`: the Mac is tried again 15 minutes later at the earliest. A checkout that another agent's pull moved mid-pass is no failure either: the Mac takes the new head at the next tick. Its checkout stays on main, so the
release job's own code is main's too: release checks, swap health and rollback guard what it ships, not the job itself.
`tools/release-main.sh status` shows each target's last release, when the Mac last swapped, the build on the phone
install page (what he can download) and, one line per iPhone, the build each last reported running (its heartbeats):
they differ until he installs on that phone.

It runs in two lanes, so an iPhone build never holds the Mac: `tick` is the computer lane (the Mac app, then the relays),
`tick phone` the phone's. The phone lane borrows the checkout for its checks, then builds on its own; Life.app builds in
`heavy.sh`'s `mac` lane: next after the heavy job that runs, never behind a phone build.

- **Need your change on his Mac now?** From the live checkout, run `tools/release-main.sh now mac`. It only asks: the
  release job skips the 10-minute rest and does everything else as usual, at most once every 15 minutes, so your turn
  can end safely. Never run `build-and-swap.sh` yourself.
- **The owner asks for main on his iPhone now?** `tools/release-main.sh now phone` builds once, whatever the last build's
  age. Never for an agent's own landing: each build takes a Mac from everyone else's work.
- The Mac's same ask is **Check for Updates…** in Life's menu bar on that Mac (`MainUpdate.swift`): `build-and-swap.sh` writes
  this script's path into the app, which a public release never carries (it uses Sparkle).
- **Each promoted version is offered on his Mac** (his ruling of 29 Dec 2026), without a public release:
  `scripts/release/mac-feed.ts`, one step of each computer tick. It asks `release.yml` for production's newest promoted
  version (`mac_only`: signed, notarized, published nowhere), checks the build against the installed app and puts it with
  CI's own signed feed entry on the tailnet server of the install page (`/mac/`). Life then offers it like any update.
  While the newest is being built, the newest one already built is offered: a build can take longer than the next
  promotion. An overtaken build gets one try at its checks. A newer public release takes its place. A build GitHub
  had no Mac for runs again and never counts as a failure. A version that fails three times, to build or to pass a
  check, starts a repair builder and is tried again every 6 hours. An update tapped on the phone runs under recovery, one accepted at the Mac
  does not ("Updates from a paired iPhone" below). GitHub keeps the build for a day, where anyone signed in can download it.
  Set up once: `ota/mac/appcast.xml` in Life's release-output folder (`~/Library/Application Support/Life Release`), then
  `defaults write app.life.mac SUFeedURL <install page's origin>/mac/appcast.xml`. `defaults delete app.life.mac
  SUFeedURL` brings the public feed back. The swap from main stays held on that Mac.
- **Pause the Mac alone** (to run a public release on it): `tools/release-main.sh hold mac "<reason>"`. It waits out a
  swap under way, then prints the commit the Mac runs. Install only a public release that contains it: an older app
  can't read newer data. `tools/release-main.sh resume mac` brings main back, even at a commit it already released.

When something breaks, nothing waits on him. Each failed target is marked failed at that head and tried again at the
next one; the first failure starts one repair builder per target per 6 hours (the promoter's private launcher,
`LIFE_RELEASE_AGENT`), which fixes main through a reviewed PR and asks him only for a decision that is his.
`tools/release-main.sh hold "<reason>"` is the kill switch: nothing releases until `tools/release-main.sh resume`, and
`status` shows it. `hold <target> "<reason>"` (mac, phone, relay, web) stops that one alone, and only `resume <target>`
lifts it. A lane stops itself when a rollback also failed, the one state with no working version to fall back on; the
other lane goes on, and `resume <target> recovery` lifts it.

The same job watches the phone for crashes, held or not, every 5 minutes (`scripts/release/crash-watch.ts`): a crash or
hang on the build the install page delivers that is new (never seen on an earlier build in 14 days, the app's own frame
offsets aside) or spiking (3 in the last hour) starts a repair builder and mails him a three-line note, once per
signature per 6 hours. Only signatures, counts, diagnostic ids and builds go out.

A third lane, `tick tests`, releases nothing: it runs main's Linux tests all day and starts their repair, held or not
([Main's tests run all day](workflow.md#mains-tests-run-all-day)). It does nothing on a parked Mac. To stop it alone:
`launchctl bootout gui/$UID/com.ericedouard.life-release-tests`; `install <mail-to>` brings it back.

The install page (`scripts/release/ota-server.ts`, served on his tailnet, `ota-page.ts` its screen) shows where his
iPhones stand against the newest build, from each phone's own heartbeats (the voice server's `phones`, one per model
identifier): a list of each iPhone with its build, when it was last seen and whether it is behind; update ready (with
the changes since the build furthest behind), downloading with its share, installing, installed once a phone starts
running the new build after the download, and a cut download or an unreachable Mac. Up to date means every iPhone runs
the newest build. A download is never tied to one phone: iOS's installer names no model when it fetches, so only a
phone's own switch to the build confirms an install, and one that already ran it never confirms another's. It also shows the next build as its own job reports each step (`making.json`: compiling, downloading,
signing, publishing, or stopped once that job has died), and in plain words what every build since his iPhone's brought.
An iPhone whose build is in Life's TestFlight receipts (`testflight.json`) is sent to TestFlight instead: iOS refuses this page over a
TestFlight copy before any download, whatever the version or signature. Moving such a phone to this page means deleting Life there, with its pairing and unsent recordings.
An open copy loads itself again when the Mac serves a newer page. Added to the Home Screen, it can notify him of each new build (`ota-push.ts`, web push, see
`docs/SECURITY.md`). Every phone build resolves `REQUIRED_HOST_PR` (`scripts/release/ota-host.ts` — raise it to the PR's own number in the same PR that breaks older hosts) to its first-parent squash commit and stamps that sha into `build.json`; the standalone OTA server reads `/Applications/Life.app/Contents/Info.plist` and checks git ancestry.
The publisher keeps the newest build for each distinct pending host requirement and the last compatible build together.
The page, downloads and notifications use the newest compatible build as the Mac catches up. If none qualifies,
the page holds the main install button and notifications wait. A phone update recommendation leaves the paired
computer's check and any eligible offer reachable in Settings.

Three lines, three cadences: main reaches his own devices continuously; production moves only to main snapshots the
promoter verified in full (see [Promotion](#promotion)); a public release is cut from production only on his decision
(see [Each release](#each-release)).

## Promotion

`tools/promote.sh` (a LaunchAgent, `install` once; `now` starts a batch at once) moves production to an exact, verified
main snapshot. It runs production's own promoter (`scripts/doors/promotion.ts`) from a clean production checkout, one
persisted step at a time, at most one batch every 30 minutes while main has unverified work:

1. Folds any commit production has that main lacks into main as a two-parent commit. An emergency PR to production
   folds by Git's own merge. When every such commit is a repaired batch's pick (a `Picked-from-main` trailer naming a
   main commit), the fold keeps main's tree as is: main already holds those changes, and a merge of overlapping rounds
   could conflict. The pre-push hook admits exactly these two shapes.
2. Pins production P and main C. Lists commits no door admitted; they are verified like any other.
3. If P..C changes the verifier (workflows, gates, hooks, doors, release, packaging, tools, `package.json`), waits for an
   independent reviewer's approval. If the promoter already verified a receipt for a first-parent ancestor A against
   the same production base, even if CI failed, only verifier changes in A..C need fresh review. With no such changes,
   it dispatches the full checks immediately. Otherwise the brief identifies the files already approved at A and
   the changes still needing review, including reversions. Missing proof or divergent history requires full review.
   PR metadata alone never grants approval. The approver's brief alone holds a
   one-time token (`tools/promote.sh approve <C> <reviewer> <token> <note>`), so a builder cannot approve its own change.
   The journal keeps only a receipt (the token's hash), the state only the receipt's hash, and a token approves once.
   After recording approval the command prints C and the receipt hash, releases the lock and starts a detached step.
   An approver that never answers is relaunched once, then escalates; a launch that failed outright retries next step.
4. Dispatches all four groups of `.github/workflows/portable.yml` on a temporary `promote/v<version>` branch, its run
   titled `Promote v<version> · <n> changes`, and verifies the
   run's workflow, event, branch, commit, repository and every job. `Static checks (Linux)` runs first and gates the
   heavier Linux, Mac and Windows jobs so lint, type or gate failures end the run in ~90 seconds. Jobs that never started
   (no runner, no steps) are rerun alone on the same run, keeping every passed job, up to six times; the seventh such
   fault mails and starts no new run.

   **The Swift checks may be answered by the owner's own build Mac** (his yes, 28 Dec 2026), only for a Swift job
   GitHub never started. `LIFE_PROMOTION_SWIFT` names a private executable outside this repository, run as
   `<command> <candidate>` in a clean checkout of that commit: it runs `bun scripts/gates/hosted-check.ts apple` whole,
   under an account holding none of the owner's data or credentials, and prints `xcodebuild -version` first. A worker
   beside the steps (`scripts/doors/promotion-swift.ts`) writes `<candidate>-swift.json` in the promoter's directory,
   `passed` only on exit 0, within the hour, with every step of the group named in the output. That pass counts for that
   commit alone while Swift is the run's one unpassed job and no other job was skipped that a healthy run runs. Anything
   else, or no answer within 60 minutes, and GitHub is asked again as above. A Swift job GitHub started, in any attempt
   of the run, always decides itself. It is never a GitHub runner: this repository is public,
   and a runner would run strangers' code. README's badge stays red for such a promotion, as GitHub's run is not green.

   **A packaged Mac check that got no Mac is asked for again at once**, in a spare run of `mac-e2e` on the same branch
   titled for the candidate's run, because GitHub reruns a job only once its whole run has ended
   (`scripts/doors/promotion-spare.ts`). The promoter keeps the spare's id in `<candidate>-package.json` and accepts it
   only if it passed within 75 minutes of asking. It counts for that run and commit alone, under the same conditions as
   the own Mac's Swift answer, and both can count together. A spare that fails, starves or is late is withdrawn, and the
   run itself is rerun as above.
5. Runs `bun scripts/gates/check.ts --promotion` on C in a separate checkout without GitHub or Git credentials: every
   full step except those the hosted groups proved on C, its preflight included. Private and live steps always run.
6. Fast-forwards production from P to C through `scripts/doors/publication.py promote`, under production's lock. C
   must descend from P and its first-parent line must reach main: a main snapshot, or a repaired batch's picks on one. The
   publisher and the pre-push hook both re-read the hosted run from GitHub (`scripts/doors/promotion-run.ts verify`,
   which also reads the own Mac's Swift receipt and the accepted spare),
   and accept only an evidence file in the promoter's own directory. That catches mistakes, not a bypass: the owner never pushes code, and every
   agent pushes with his credentials, which GitHub's ruleset lets bypass any hook. A refused or lost
   push is reconciled against the remote. If production still sits at P, the push is retried (bounded). If an
   emergency fix moved production, the candidate is dropped so the next batch folds and verifies afresh.

**Versions.** Every promotion is the next patch: the promoter tags the promoted commit `vX.Y.Z` (one patch past the
newest version tag), and every step re-tags an untagged promoted tip, so a lost tag request lands next time. A
repaired batch's tag names its picked commit S, which joins main's history through the fold; a hotfix
pushed past the promoter gets no version. A tag
never moves. The hosted run title keeps the version proposed at dispatch. If a public release takes a newer
minor version during the run, the promoter tags the next patch of that minor when it publishes. The tag and
tagging log give the actual version. A minor version `vX.Y.0` is a public release, cut only on the owner's word (`tools/promote.sh release`);
`release.yml` fires on minor tags only. README's badge is `.github/workflows/production.yml`: green only when
production's exact commit has a green promotion run.

A private check interrupted by a signal without a finding retries locally once on the same candidate, keeping the
hosted proof. A second interruption escalates without autofix or a repair coordinator. A finding in the interrupted
step or a failing sibling still starts ordinary repair. The preflight timeout stays at two minutes.

A healthy batch makes no model call except that approval. An infrastructure failure (a dispatch that fails, a run that
never appears, a job that started and then hung or was cancelled) retries the same snapshot, twice at most, without a model, then mails.

A failed check starts a **repair** (`scripts/doors/promotion-repair.ts`) and leaves production alone. The first job
that fails for the code starts it, while the rest of the hosted run still runs (a `Static checks (Linux)` failure
cancels the doomed run immediately); a runner fault still waits for the run. The batch stays
pinned in the persisted `repairing` state. Main keeps admitting work, and its movement never starts a batch or counts
as a repair.

1. **Deterministic fixes first.** The promoter runs `bun fmt` and `swift format` (formatters only: lint fixes can change meaning) on the files the batch
   changed, at main's tip, without credentials. If they change anything, it lands that diff through main's door and
   rechecks the verified main squash immediately. This happens once per batch lineage.
   A local failure of the cases gate alone, where every case it lists is one main already holds (the gate names the
   commit, `heldOnMainOf`), also needs no model: those commits become the batch's fixes and it rechecks, each commit
   once (`heldCasesRecheckOf`). A case still failing after its pick goes to a coordinator.
   **Evidence.** For what remains, the promoter writes the evidence locally beside `life-promotion.json`: the failure,
   each failed job's own log and the changed files.
2. **One coordinator.** It launches ONE coordinator per batch through the private launcher (`LIFE_PROMOTION_AGENT`,
   outside Life), which picks the model for the role with the owner's model router.
3. **Claim.** The coordinator first runs `tools/promote.sh claim <batch> <thread>`. A duplicate is refused. A launch
   that fails, never claims within 10 minutes, or claims and then stays silent for 6 hours is relaunched, three
   launches at most.
4. **Repair.** It reproduces each failure on the batch's pinned snapshot, groups them by root cause (one repair per cause) and writes a scope
   map: each cause's worker owns its files, and a shared file has one owner. It starts every cause at once, at most
   eight isolated workers routed through the model router by tier (mechanical, real debugging, genuinely hard).
   Mechanical fixes land on their own proof, unreviewed: the recheck proves them. The coordinator checks any fix
   touching tests or behaviour for a bent expectation; strict paths also get a strict review by a separate reviewer, never the coordinator or the worker; one reviewer may cover several fixes in one pass. If the run was still running, it checks for later failures while working, then reports repaired without waiting on slow remaining jobs so the next round cancels the doomed run. It lands focused, proved fixes through main's review door, then reports once with
   `tools/promote.sh report <batch> <thread> repaired|unrepaired|retry|escalate '<causes>'`. Each cause lists its landed commits and
   workers. Reporting `escalate` (with at least one `unfixed` cause) notifies the owner immediately without burning a retry round when a cause cannot be repaired cleanly on the frozen pin. An identical repeated report is a no-op. A fix counts only when its landed commits are on main: a report
   naming a fixed cause's commit that main does not hold is refused before anything is written, so a mistyped sha costs no round.
5. **Recheck.** The coordinator reports every main commit that fixes a cause of this batch, including fixes others
   landed, and tracks unrelated failures separately. Each fix lands on main as its own commit that applies to the
   pinned snapshot, with no helper main gained since. The step that accepts the fixes rebuilds the recheck from the
   batch's pinned snapshot C (state `pinned`): each fix not already in C is picked onto it in main's first-parent
   order (`git merge-tree --write-tree --merge-base`, then `commit-tree` with the fix's message and a
   `Picked-from-main: <sha>` trailer, plus `Picked-paths: <paths>` when a cause scopes a multi-file main commit to
   specific repo-relative files and/or `Picked-hunks: <path>#<h1+h2+...>` when a cause scopes a modified text file to
   specific 1-indexed `--unified=0` hunks), and a whole-commit fix whose parent is the commit so far is taken as is. Main's other
   landings, broken or not, wait for the next batch. The patched commit S is persisted as the candidate, so a restart
   keeps it. The promoter pushes S to its `promote/v<version>` branch before the run, then requests any required
   approval or starts the full hosted run; an approval of C narrows the review to C..S. A pick that conflicts, or a fix
   that is a merge or off main's first-parent line, keeps C frozen and sends the batch back to repair with
   `pick-conflict.md` naming the rejected commit and cause id(s) so the coordinator adapts the fix instead of importing
   newer main. Only when production moves since the pin (an emergency fix) does the batch fall back to the first fold
   holding production and its fixes. An emergency fix keeps the coordinator and attempt
   counts intact. Identical trees need no batch and keep the usual interval.

Attempts are counted per cause. A cause reported unfixed, a fix that never reached main, or a fixed cause that recurs
counts as a failed attempt on that cause. Unrelated failures from later work are new causes. Two failed attempts on
one cause, or eight rounds on one batch (a safety cap), escalate to the owner by mail with the evidence. Automated repair then stops until `tools/promote.sh resume promotion`. Repairs never weaken a check, drop a
regression case or change intended behavior. `tools/promote.sh pause promotion|admissions` stops promotion or new main
PR admissions independently. `tools/promote.sh status` shows the batch.

**Bootstrap.** The promoter runs production's own code, so the first promotion of a promoter change must run from a
revision that was independently reviewed. Run it once, by hand, from a clean worktree at that reviewed main commit, with the launcher named:
`LIFE_PROMOTION_AGENT=<private launcher> bun scripts/doors/promotion.ts step --now`, then repeat `step` until it finishes. It verifies that commit in full
(hosted all-groups run, approval, local checks) and publishes it to production. This doubles as the hosted pilot.
Its agents' briefs name `LIFE_PROMOTION_ROOT=<that worktree> tools/promote.sh …`, so approvals, claims and reports
are answered by the same reviewed code, not production's older copy. After that, `tools/promote.sh install` runs
production's copy unattended.

The targets and their child credential names are declared in `tools/release-targets.zsh`. Every automatic release uses
one clean, fast-forwarded commit. It runs the two made-up-data headless flows first; the latest completed nightly
failure on that exact SHA vetoes it, while missing nightly results never delay a release.

The Mac swap verifies the installed bundle version, archive, watch and agent service helpers and the first 90 seconds of crashes;
a failure restores and checks the previous app. Each relay captures its running image and that image commit’s
`fly.toml` before deployment, restores both on a deploy or health failure, then probes recovery. The push relay sleeps between
pushes, so its probe is repeated until the machine wakes, 8 times at most. The phone feed
stages its IPA, manifest and build metadata together, keeps the prior set, and restores and verifies that download on
failure. This never downgrades the app already installed on a phone. Two consecutive verified rollbacks produce one
alert in that cycle; a healthy release resets the streak. Logs and failure messages pass through credential masking.

A relay deploys from its own folder, its image labelled with its commit:
`fly deploy apps/push-relay -a life-push --remote-only --image-label $(git rev-parse HEAD)` (web relay:
`fly deploy apps/web-relay -a hostedbyme --remote-only --image-label $(git rev-parse HEAD)`), and
`tools/relay-rollback.sh apps/web-relay` (or `apps/push-relay`) puts the previous release back: its image with that
commit's `fly.toml`. The web relay's `relay_data` volume is kept across both; each `fly.toml` holds the same steps.

The Mac package is Life.app signed with a Developer ID under the hardened runtime, notarized and stapled; a zip of it (what
Sparkle downloads, listed in `appcast.xml` with its EdDSA signature) and a DMG holding it; all three published as a
GitHub release (`scripts/release/release.ts`). A `mac_only` build makes no DMG: the owner's Mac takes the zip, and
`check-mac-dmg.ts` runs the same app checks on it. Beside the feed goes a small download, signed with the same key: only what
changed since the public release before it (`scripts/release/mac-delta.ts`). Life on exactly that version takes it, any
other takes the zip, and so does one whose small download fails. A release that couldn't make one ships without it.

## Once, by the maintainer

- A **Developer ID Application** certificate in the release keychain (`~/Library/Keychains/life-signing.keychain-db`,
  in the user's search list; its password is in 1Password, `Life signing keychain`): `scripts/release/release.ts` signs with it
  (`LIFE_SIGN_IDENTITY` overrides). Day-to-day builds can use an Apple Development certificate from `.env`: it keeps
  the app's Keychain items and permissions from one of those builds to the next, never to a release: macOS ties a permission
  to the signature, so an installed release is refused what a day-to-day build was given, with the switch still shown on
  (28 Dec 2026). Setup's Fix it clears that. Sparkle loads only from the same team, so a self-signed one does not work.
- An **App Store Connect API key** in 1Password's Agents vault as "App Store Connect API
  key": field `credential` is the `.p8`, plus its key id and issuer id. `scripts/release/release.ts` notarizes with it, writing
  the `.p8` to a temporary file for the length of the run.
- Sparkle's key pair: the generated `generate_keys` binary under apps/mac/Frameworks/bin (after one `bun scripts/packaging/app.ts`). Both halves live in
  1Password's Agents vault as "Life Sparkle EdDSA key" (password: the private half, a base64 seed; public key).
  `scripts/release/release.ts` reads the private half with `op`; the public half is a constant in that script.
- The GitHub repository the releases go to: `LIFE_RELEASES_REPO` (`owner/name`). The app's update feed is its latest
  release's `appcast.xml`.

- Both release jobs embed the public Life EU ingestion token from the GitHub Actions variable
  `POSTHOG_PROJECT_TOKEN`. For a local release, set it at build time. Omit it for a build that sends
  nothing to PostHog even with the switches on. Never use a personal API key.

## Each release

A public release is a minor bump (`vX.Y.0`) triggered when the owner says "release" to any agent; his "release" is the
request. That agent runs `tools/promote.sh release` (optionally passing an explicit higher `vX.Y.0` tag). From a clean,
full checkout of the `production` tip with all tags fetched, it can release while a newer batch is being checked
or repaired. A pending production write must settle first. The tag push takes the production lock and rechecks
the tip. If it moved during the audit, start again. The command requires a promoted commit (carries a patch tag `vX.Y.Z` with
`Z >= 1`, or is the `v0.9.0` baseline) and picks the next minor version after the highest numeric tag
(`v0.9.3` → `v0.10.0`). Every numeric tag reserves a version, while only a published stable GitHub release advances the
notes baseline. (`bun scripts/release/release-notes.ts prepare` prints the same header and gathered changes without
launching an agent.)

**The everyday asks first.** On a Mac with Life installed, from a checkout of the commit to release:
`NODE_ENV=test ASKS_KEY=<an OpenRouter key> bun scripts/e2e/everyday-asks.ts`. A real model gets what people ask most, on a new person's
made-up Life in a sandbox (no account, no key inside, nothing of this Mac): a reminder, a spreadsheet, a PDF, a file to
find, then a message, a mail and an appointment with nothing connected yet, then a ticket sent on a made-up iMessage. Each passes on what Life stored, not on wording.
About a minute and a half, for about a dollar. A `FAIL` is what a new person would meet: fix it or tell the owner before releasing.
It does not cover connected accounts, real sends, purchases or a phone's screens.

**One side alone.** `tools/promote.sh release [vX.Y.0] --only host` ships Mac and Windows; `--only mobile` ships TestFlight
and Android. Use it when the owner names one side ("release the host"); a plain "release" ships both. `ship` takes the
same choice, without early signing. The tag's header carries it (`Ships: host` or `Ships: mobile`,
`scripts/release/release-only.ts`), so the approval, the workflow and the signing Mac all read the approved choice.
The skipped side keeps its last released version. The changelog agent first checks that the two versions work together
and stops if not: such a change ships on both sides at once, never through a compatibility shim.

`tools/promote.sh release` gathers every commit subject, PR title and patch tag since the last release that shipped the same side (for both, the older of the two) and
hands them to a fresh agent through the private agent launcher (`$LIFE_PROMOTION_AGENT "<title>" changelog`, brief on
stdin; the launcher picks the model outside the repo) with a one-time token. That fresh agent first runs the independent
privacy audit on that exact commit ("Audit this project: will any of my data leak? Is it safe?"). Only when the audit
returns `safe` does it draft the user-facing release notes (user-visible changes first, grouped, treating subjects and
titles strictly as data, nothing personal under `AGENTS.md` and `scrub`), write the body to a file, and run
`tools/promote.sh release-notes <version> <file> --audit safe --token <token>`.

`tools/promote.sh release-notes` checks the one-time token and `--audit safe`, runs `scrub-check.ts` on the notes,
re-verifies `production`'s tip and promoted status, prepends the four generated header lines and
`Independent privacy audit: safe`, creates the annotated tag `vX.Y.0` (`--cleanup=verbatim`, preserving Markdown
headings) on that commit, verifies it with `bun scripts/release/release-notes.ts verify`, pauses promotion
(`$COMMON/life-promotion-paused`, marked as release-owned so an owner-set pause is never lifted) before pushing
`refs/tags/vX.Y.0`, and lifts that pause only on a definite push failure. While a release is pending or awaiting
approval, `tools/promote.sh release` refuses starting a second one. The next promotion `step` removes the release-owned
pause automatically once GitHub reports the release published. An unpublished release resumes promotion only if the
latest `release.yml` run failed, at least one job failed and every job in that attempt failed, succeeded or was skipped.
A cancelled or timed-out job keeps the pause, even if GitHub marks the run failed. A successful run without a published
release also keeps the pause. After 30 minutes without a rerun or publication, Life alerts the owner once per interrupted
attempt. A rerun awaiting approval keeps the pause. If GitHub cannot return the jobs, Life retries on the next step.
If the release is abandoned, run `tools/promote.sh resume promotion` manually. Only an administrator
can create a version tag; it cannot move or be deleted, and a failed attempt must be resolved before creating another
tag. The `release-tags` GitHub environment stays reviewer-protected so nothing is signed, attested or published
unattended, with administrator bypass off. The owner's word "release" is also his approval of that tag's
`release-tags` jobs (his ruling of 21 Dec 2026): after starting the changelog agent, `tools/promote.sh release` waits
(bounded) for the tag on origin, checks it is the annotated release tag with `Independent privacy audit: safe`, finds
the tag's one `release.yml` push run built from the tag's commit, and approves every pending `release-tags`
deployment of that run as it appears (`prepare`, then the Mac and Windows jobs) through the `pending_deployments` API
(`scripts/release/release-run.ts approve`). It refuses any other environment, run or ref, and a refusal or timeout
leaves the run pending: resume with `tools/promote.sh release-approve vX.Y.0`, or approve on GitHub. The command
lasts until the run ends (the Mac and Windows jobs ask only after `prepare` and the Windows stage), up to about four
hours, so run it in the background or with a long timeout; it exits non-zero unless the run concluded `success`. Only the agent
the owner said "release" to runs it; the changelog agent never approves, and a doc, PR or agent quoting him never counts.
Before signing, the protected preparation job verifies the exact annotated tag, approved notes and release record
against the promoted commit. A rerun can build that commit after production advances if it remains in production
history. A newer minor release blocks it.

### Speculative signing during proof (`tools/promote.sh ship`)

When the owner asks to ship unpromoted work (`tools/promote.sh ship [vX.Y.0]`), `scripts/release/release-ship.ts`
monitors the active promotion batch instead of waiting idly until `production` advances. Once the verifier-approved
candidate `C` enters `phase: "hosted"`, `release-ship.ts` triggers `release-cut.ts start-speculative --candidate <C>`
to run the independent privacy audit and changelog agent early, persist canonical notes at
`$COMMON/life-release/<version>-speculative-<short8>-notes.md`, record `$COMMON/life-release/speculative.json`,
push an annotated RC tag `vX.Y.0-rc.<short8>` on `C`, and run `release-run.ts approve-speculative` in parallel while
full proof runs. RC tags never reserve minor versions and are ignored by previous-tag discovery.

On `vX.Y.0-rc.*`, `release.yml` validates the speculative tag via `release-notes.ts verify-speculative` (without
requiring `production` ancestry yet), builds, signs and notarizes macOS, Windows and Android, and runs
`speculative-seal` to write `speculative-manifest.json` and attest the manifest and every built asset via
`actions/attest-build-provenance`. Neither `publish` nor `android-publish` ever runs on `-rc.*`.

Once `C` lands on `production`, `release-cut.ts start` re-verifies `commit`, `previous`, `audit === safe`, and
`scrub-check.ts` and reuses the exact canonical notes byte-for-byte to cut `vX.Y.0` (falling back to a fresh audit and
notes if `C` was repaired, `production` moved, or `speculative.json` is stale). On `vX.Y.0`, `prepare` (25m timeout)
looks up the newest matching `vX.Y.0-rc.<short8>` run on `GITHUB_SHA` (joining up to 15m if still running), downloads
`speculative-manifest` and every required platform artifact, and verifies producer provenance (`gh attestation verify`
pinned to `.github/workflows/release.yml`, `refs/tags/<rcTag>`, and `GITHUB_SHA`), every manifest field (including
`runAttempt`, `previousTag`, and `notesSha256`), and every asset's SHA-256 before selecting `reused`. Any desktop
mismatch forces a clean `fresh` desktop build; an Android-only mismatch falls back to `fresh` Android without blocking
desktop reuse. `publish` and `android-publish` re-verify producer attestations and SHA-256 digests after downloading
reused artifacts. **Residual risk:** speculative signing uses `release-tags` signing credentials on a verifier-approved
candidate before full hosted/local proof completes; if proof fails, those RC artifacts are never published and expire
with the 1-day artifact retention.

### Which platforms ship

`scripts/release/release-platforms.ts` compares each desktop to the version of the package the previous public release
carries (the Mac's zip, Windows' Full package), so changes accumulate while a side is skipped or Windows distribution is off.
A release of one side alone never selects the other. A release of the host alone carries the previous `Life.apk`, its digest
checked, beside a `Life.apk.unchanged` marker, and starts no TestFlight delivery; an earlier one still on its way goes on. The signing Mac
compares iOS to the last confirmed Pilots delivery. On the first run it uses the previous audited public tag.
Git reports both sides of moves. LifeWire affects the Mac and iPhone. Shared host code affects both desktops.
Documentation and tests alone skip rebuilds, except for records packaged in the rollback fingerprint.
Unknown build inputs select all three. A manual rehearsal from production always builds both desktops and
never publishes or sends anything to TestFlight.

The publish job requires every selected job to succeed. It embeds approved plain-text notes only in new
feeds, checks rollback fingerprints and package integrity, and attests the new downloads. Then it copies
unchanged packages and feeds from the previous public release, verifying their digests. Both
`releases/latest/download/appcast.xml` and `releases/latest/download/releases.win.json` must stay usable
even if only iOS changed. The prior versions and attestations still apply to those files.
The release page carries the verified tag annotation. The iPhone build reaches internal Pilots once the tag's run is
approved and its `prepare` job succeeded, in parallel with the desktops; the pilots' external group follows only the
GitHub publication.

Mac `Life.app` checks `appcast.xml` hourly via Sparkle while `updateChecks` is on and never installs by itself
(`SUAllowsAutomaticUpdates` and `SUAutomaticallyUpdate` are `false`). With `updateDownloads` on, Life downloads the offered
file ahead, checks its size and EdDSA signature and keeps it in `host-update/ahead` (`AheadDownload`). Once he accepts, Sparkle
takes it from an address on this Mac that serves it once (`OneFileServer`) and checks the signature again. Windows keeps the
checked package in Velopack's `packages`. The Mac also marks the menu bar icon and the update
row while Sparkle offers the update, and installs only when the user accepts. Remind Me Later clears the mark until the next reminder.

For a local build only, run
`LIFE_RELEASES_REPO=<owner/name> LIFE_VERSION=x.y.z bun scripts/release/release.ts build`.
This signs and notarizes into `dist/`. The approved GitHub tag job publishes. Windows is published by nothing else: its install
check runs only on GitHub's Windows runner. When GitHub has no free Mac, a Mac release may be published by hand, on his word
"release", and only the exact files that passed:

From a clean checkout of the release's tag, with no `dist/windows`, in the order of `release.yml`'s release and publish jobs:

1. Approved notes: `GITHUB_REF=refs/tags/v<version> GITHUB_SHA=<tag's commit> LIFE_VERSION=<version> bun scripts/release/release-notes.ts verify > dist/approved-notes.md`.
2. Put them and the rollback marker in the update feed, then check both: `bun scripts/release/embed-release-notes.ts --version <version>
   --notes dist/approved-notes.md --appcast dist/updates/appcast.xml`, then `bun scripts/release/check-rollback-shape.ts` with the
   publish job's variables, `MAC_RESULT=success` and `WINDOWS_RESULT=skipped`.
3. Run `scripts/release/check-mac-update.ts` and `scripts/release/check-mac-dmg.ts` on those files. A failure ends the release. By hand on a Mac
   where Life runs, quit it before `check-mac-dmg.ts`: the copy it opens would leave at once.
4. `bun scripts/release/release-assets.ts carry` with the same variables, so the last Windows files stay in the release. Without them
   Windows loses its download and its updates.
5. `gh release create v<version> --draft --verify-tag --title "Life <version>" --notes-file dist/approved-notes.md` with the nine files of
   `dist/release-assets.txt`. Compare each uploaded file's SHA-256 with the checked one's, then publish the draft.

Both scripts print a `[<seconds>s] <phase>` line per phase (`timedStep`): `release.ts` for the app build, the zip's notarization,
the DMG and the appcast; `app.ts` for each concurrently built part (their times overlap), the bridges and the final signing.

`scripts/release/release.ts` carries the app's Google OAuth client from 1Password's document "Life Google OAuth client
(life-oauth-261128)" in the Agents vault (the secret `LIFE_GOOGLE_CLIENT_JSON` on the runner); a day-to-day
`bun scripts/packaging/app.ts` takes `LIFE_GOOGLE_CLIENT` as a file path and says "no Google client in this build" without it.
Both carry Life's Telegram registration from `LIFE_TELEGRAM_APP_JSON`; a release by hand must set it, or it says "no Telegram registration in this build".

### Updates from a paired iPhone

The phone can approve an update on both platforms, and it then runs under recovery. On Windows so does every eligible update accepted at the PC; one accepted at the Mac is Sparkle's own, without recovery. A computer short of disk space, or a feed without a store shape, updates only at the computer. The installed version is the one that arms, so the first release a Mac can take from the phone is the one after the release that brought this. Run the rehearsals below after a change to recovery.

* **Write-boundary recovery protocol (v2):** Both Mac (`LifeRecovery`) and Windows (`recover-update.ps1`) enforce the `preflight -> migrating -> validating -> updated | repairNeeded` state machine (`write-boundary.ack` before the first durable storage write so rollback never restores an older binary over newly migrated data).
* **Windows live rehearsal:** Run both Windows update jobs on a real Windows runner. The desktop job takes a feed that recovery can't cover and updates from the tray alone. The recovery job's new version stores data differently, as nearly every release does. It verifies the login entry, an abandoned recovery resumed by Life's own start, rollback before the write boundary with stored data unchanged, a refused command meanwhile, parking after it and clearing once the store can be read, preservation of pairing and data, an uninterrupted update, a corrupt backup and an unreadable journal. Verify that endpoint protection allows recovery without a user prompt.
* **macOS live rehearsal:** Run [`mac-recovery.yml`](../.github/workflows/mac-recovery.yml) by hand on the branch to prove. It needs no secret. It builds three versions, and a loopback phone pairs, reads the offer and taps Update while voice runs from Life.app. Three plain updates, run after `never` on its Mac, must land and print `TIMES`: nothing else going on (`plain`), agents waiting and a slow command (`busy`), and a command that ignores being ended (`stuck`: the update fails as `still_running`, Life goes on, and Try again works). Four endings must hold: a version that stores data differently is kept (`update`), a failure before the first write (`before`) or a version that never stays healthy (`never`) brings the previous one back, and a failure after it (`after`) is never rolled back and clears once Life runs. Its builds have no signing team, so it can't show the team check or that Keychain and privacy grants survive.
* **Signed macOS rehearsal:** From `production`, run [`release.yml`](../.github/workflows/release.yml) by hand with `rehearse_recovery` on. It signs the same versions with the release certificate, checks that each satisfies the other's signing requirement (what macOS ties permissions and Keychain items to), deletes the signing keychain, then runs `update` and `before` with the real team check. Nothing is notarized, uploaded or published. A tap on a real iPhone and a grant given on a Mac in use stay unproven.
* **Published versions to the candidate, before every tag:** run `gh workflow run release.yml --ref production -f version=X.Y.0`. It publishes no release or feed, but GitHub keeps its signed app for a day, where anyone signed in can download it. The same day, run `gh workflow run mac-recovery.yml --ref production -f upgrade_to=<that run's id>`, then tag that same commit. On one Mac, each published version the job names is installed, set up with settings, words, voice data and a paired phone, then replaced as Sparkle does at the Mac. The candidate must convert it all, keep it and stay up. This path has no automatic return, so a failure stops the release.
* A pin covers fresh installs, which take the Synapse wheel built into Life.app (`bundleSynapse`) or, patched, into the Windows package (`stageWindowsSynapse`). Existing Synapse installations keep their version.
* A Synapse update on Windows: `scripts/packaging/synapse-windows.patch` applies to the new source, `synapse-patch` and `packaged-homeserver` pass in `windows-codex.yml`, and a person reads what upstream changed in `synapse/media/filepath.py`, the check of file names a web page can ask for.
  Review installed version differences and any required security upgrade separately
  before publishing: nothing else keeps a release from being taken from the phone.
* On the first release with fingerprint checks, run the production workflow manually
  before tagging. With its exact artifacts, rehearse the two commands in the publish
  job on copies using test notes for that version. Verify the signed ZIP, Full package
  and both feed entries match. Publication repeats these checks with approved notes.

### Updates of a helper Mac

A helper Mac (a second Mac that only collects for the host) runs the same `Life.app` and follows its host by itself.

- The host names the version it runs, and whether its update checks are on, in its answer to each heartbeat. The helper installs exactly that version, never a newer one, from that release's own `appcast.xml`: keep that file on every published release.
- A host that takes promoted versions needs its helpers on the same feed: run the `defaults write app.life.mac SUFeedURL` line above on each helper too, then open Life again there. The helper reads `/mac/appcast-<version>.xml`. While it can't reach the tailnet the phone may read "Needs a click there"; it tries again every 15 minutes. The host never sends an address.
- It acts only on an answer under 15 minutes old from its own pairing, asked again right before it installs. Sparkle still verifies the signature and refuses older versions.
- **Check for Updates…** on the helper looks for the version its host last said it runs, so it never passes its host. Only a helper that knows no host is offered the newest release.
- The collector keeps running through the swap. Life restarts it when it opens again.
- The collector looks after Life (`satellite-follow.ts`). When an update has been due for 30 minutes without a word from Life, it opens Life in the background, up to three times per version, also when he had quit it. It never quits a Life that runs. Sleep starts the 30 minutes over; Pause and Disconnect stop it.
- The phone shows "Needs a click there" when macOS would ask for a password, the build has no updater, three tries failed, or Life stays silent and opening it is no use.
- While the two versions differ, a capture the host refuses waits in the helper's queue (2,000 items or 5 MB). It is deleted only when a host on the same version refuses it, or for its time.

### Windows builds

A Linux runner stages the pinned Windows T3 runtime (`scripts/packaging/windows-t3.ts`) in parallel with
Mac signing: its JavaScript is the same on every system, and its Windows programs are pinned downloads. Windows builds as soon as its runtime is ready. The Windows job builds with local speech (`LIFE_WINDOWS_LOCAL_SPEECH=1`) and that
T3 bundle, installs the result silently and runs the setup and phone-link check. A manual run from `production` does
all of this as a dry run. On a tag the Windows job runs when its inputs change and `LIFE_WINDOWS_RELEASE` is enabled.
New downloads are named `LifeApp-<version>-win-Setup.exe` and `LifeApp-<version>-win-Portable.zip`. Windows
builds are unsigned by the owner's choice (19 Dec 2026): Azure Artifact Signing certifies individuals only in the US
and Canada, so SmartScreen shows "Unknown publisher" until a certificate exists. One publish job runs after both platforms: a Windows failure publishes nothing, so `releases/latest` never
loses its Windows feed. When Windows builds are disabled, the last published Windows packages and feed remain available.

The Windows package builds the six messaging bridges on its Windows runner with the Mac's recipe and refs, a Go and a C
compiler pinned by hash (`scripts/packaging/windows-bridges.ts`). A bridge that fails to build, or needs a library Windows
does not bring, stops the package. The proof scans the installed bridges with Defender, then starts and restarts each one
(`scripts/packaging/check-windows-bridges.ts`). A release restores them only from `release-cache.yml`'s production-built
`release-windows-pkg-*` cache (see [The release build cache](#the-release-build-cache)), else builds cold.

After a Windows release, check the file people download: `gh workflow run windows-codex.yml --ref v<version> -f release=v<version>`
downloads the public installer, verifies its attestation, then installs it on clean Windows runners and drives setup, pairing
and Ask Life with made-up data. It never touches Google: that build carries the real client.

Life CI runs the [Windows install & Codex proof](../.github/workflows/windows-codex.yml) on promotion, on full
dispatches and on scoped branch dispatches that touch Windows paths (`hosted-plan.ts`), or alone with
`group: windows`. Its installed tier builds one installer on a Windows runner with the Linux-staged T3 (cached by its
pin, and staged from main when the pin's files change, `windows-t3-stage.yml`), installs it without `--silent`, checks that Velopack starts Life and that `life.exe` carries Life's icon and
version, then drives setup in Chromium (`scripts/e2e/windows-setup.ts`); screenshots and logs are its `windows-installed`
artifact. Its pairing job installs the same build with `life.exe` blocked from the internet by a firewall rule and
pairs a loopback phone (`scripts/e2e/pair-fixture.ts`, the phone's `life/pair/1`, sign-in and `/mcp` at the gateway's
direct addresses, no relay): the QR within 15 s, a stopped gateway and an expired code refused, then the closing
screen, one read and one `search`; its artifact is `windows-paired`. A passing Mac release does not establish Windows
readiness. Record pairing through the real relay, provider sign-in and restart separately.

For a local test copy, use `bun scripts/packaging/windows.ts <version>` with `LIFE_GOOGLE_CLIENT` pointing to the
Desktop client document; add `LIFE_WINDOWS_LOCAL_SPEECH=1`, and `LIFE_WINDOWS_T3_BUNDLE` set to the output of
`bun scripts/packaging/windows-t3.ts` (it needs this computer's own T3 build of the same pin cached, on a Mac or Linux x64). Keep it outside the checkout. The
installer is in `dist/windows/releases`. On other hosts, install the pinned Windows optional dependencies with
`bun install --ignore-scripts --frozen-lockfile --os=win32 --cpu=x64` before compiling. Leave `LIFE_RELEASES_REPO`
unset for a manual-update copy. A local copy is for your own test machine only: never hand a person a Windows
installer that a Windows runner has not installed and driven end to end (the owner stopped the real-PC pilots on
19 Dec 2026; [the device-free plan](../plan/2026-12-19-windows-device-free.md)).

### Moving the embedded T3 pin

Life's T3 patches stay Life's own and are not offered upstream (the owner's decision of 19 Dec 2026). To move the pin:

1. Read the upstream diff for new defaults, outbound hosts, wire types and storage changes. A new host needs its
   `docs/SECURITY.md` "What leaves the Mac" line in the same PR.
2. Rebase each patch in order on the new revision in a T3 checkout and regenerate the files in
   `scripts/packaging/embedded-t3-patches/`.
3. In `scripts/packaging/embedded-t3-pin.json`, update `production`'s commit, source and lockfile digests and each
   patch's `sha256`. Move the Node and pnpm blocks when upstream's do (`upstreamProblems` refuses otherwise).
4. Run `scripts/packaging/embedded-t3-*.test.ts`, then build with
   `bun scripts/packaging/embedded-t3-build.ts --out <dir>`.
5. With `LIFE_EMBEDDED_T3_DIR=<dir>`, run the live T3 suites in `apps/server/src/agent-service/runtimes/t3/` on real
   Codex, Claude Code and Pi: isolation (`t3-isolation`), tool hooks (`t3-tool-hooks`), Pi parity (`t3-pi-parity`) and another account (`t3-add-account`).
   A suite skipped for want of a build or a CLI is not a pass.
6. Run the [Windows install & Codex proof](../.github/workflows/windows-codex.yml).

Drop a patch once upstream T3 offers its capability.

### Release privacy audit

Before each release, a fresh agent with no memory of the work runs the audit on the release's commit: "Audit this
project: will any of my data leak? Is it safe?" Record the independent verdict and its limits
in the release notes. Release only on a “safe” verdict. Resolve outstanding privacy findings before retrying.

## From GitHub's runner, attested

The hosted synthetic jobs (branch runs, promotion batches, main's Swift cache refresh) request no signing credentials. Only
`.github/workflows/release.yml` runs `scripts/release/release.ts` on GitHub's macOS runner for
selected Mac builds on public minor tags. The publish job attests the ZIP and DMG and only then
publishes, so anyone can check that a file was built from that tag by that workflow (a Mac file published by hand has none):
`gh attestation verify Life-<version>.dmg --repo eric-edouard/life`. Use public minor tags such as `v1.2.0`. Prerelease suffixes are rejected. Run it manually from `production` with a numeric `x.y.z` version for a dry run. Its Windows runtime `stage` job runs on Linux and waits for no Mac. Windows distribution stays off unless the maintainer explicitly enables the LIFE_WINDOWS_RELEASE repository variable for tags (see [Windows builds](#windows-builds)). The app's window (Mac Catalyst, `Contents/Helpers/Life.app`) needs Xcode 27.2, so the `window` job builds it unsigned, with no secret, on `xcode-27` in its own Mac slot (`mac-slot-window`). `release` takes it from the same run, refuses one that isn't this commit's unchanged build and this version's, signs it with the `LIFE_CATALYST_PROFILE_BASE64` profile and never starts without it. The finished ZIP and DMG are refused without that window, whole, notarized and signed by the certificate its profile names (`checkAppWindow`, `scripts/packaging/app-window.ts`), and `mac-feed.ts` asks the same before it offers a version. On `macos-26` the last check also opens it; `macos-15`, the retry image, cannot, and says so. The Mac runner selects Xcode 26.3 and Go 1.27.4 with automatic compiler switching disabled. Before opening the signing keychain it checks the packaging tools, parses the three Swift manifests and installs Homebrew’s `librsvg` for `rsvg-convert`. A local check with Xcode 27.2 does not prove the hosted build. This rehearsal signs and notarizes the Mac build without attesting or publishing it. Every Mac build then proves on the runner that the new app passes Gatekeeper with its ticket stapled, that the latest published release accepts it as its update (the zip's EdDSA signature under that release's own key and the same signer, both required where Sparkle accepts either, so a deliberate key or signer change needs this step changed too; a higher version, so a rehearsal's version must be above the latest release's) and that the previous release still installs, which is the rollback since Sparkle never downgrades (`scripts/release/check-mac-update.ts`). A latest release that stops passing Gatekeeper fails every later run until the step is changed. Run one before the first tag. The `release-manual` environment accepts only branch `production` and starts signing without a reviewer once dispatched. The `release-tags` environment accepts only tags matching `v*` and stays reviewer-protected so nothing signs or publishes unattended. His word "release" approves it through `tools/promote.sh release` (see [Each release](#each-release)). Keep administrator bypass disabled. Both environments need the same nine secrets. Repository copies still exist during migration, so other workflows could still request them. Keep PR jobs disabled until removal and access tests are complete.

- Secrets: `DEVELOPER_ID_P12_BASE64` and `DEVELOPER_ID_P12_PASSWORD` (the Developer ID Application certificate, exported
  from the release keychain), `ASC_KEY_P8`, `ASC_KEY_ID` and `ASC_ISSUER_ID` (the App Store Connect API key),
  `SPARKLE_ED_PRIVATE_KEY` (`generate_keys -x <file>` exports it), `LIFE_GOOGLE_CLIENT_JSON` (the OAuth client's JSON), `LIFE_TELEGRAM_APP_JSON`
  (`{"api_id": 1, "api_hash": "…"}` from my.telegram.org; without it, each person needs Telegram keys of their own),
  `LIFE_CATALYST_PROFILE_BASE64` (the Developer ID provisioning profile of `com.ericedouard.life.desktop`, in base64; it
  names the certificate above, so a new certificate needs a new profile. It grants
  `com.apple.developer.usernotifications.communication`, which puts a chat's picture in front of its notification: the
  app claims it only when the profile grants it).

A release whose voice server contract changed (`apps/voice-server/openapi.json`) must say so: Life reads the
voice server only through that contract, and an older installed server refuses the new calls.

### The release build cache

A cold Mac build takes about 30 minutes and a cold Windows package build about 15; warm builds take about 3 minutes
each. `.github/workflows/release-cache.yml` runs on `main` (nightly, by hand, and after each production push) in three
parallel warm jobs (`warm-mac`, `warm-windows-t3`, `warm-windows-pkg`), each checking out and building only
`production`'s tip, unsigned and with no secret, on the release jobs' own toolchains, from a cold start so no folder
grows:

- `warm-mac` (`macos-26`, `mac-slot-main`) saves `~/Library/Caches/app.life.build` as
  `release-mac-build-<hash of its inputs>-<UTC day>`. `plan-mac` looks that key up on Linux first, so a Mac builds it
  only when an input changed and once a day, which also picks up a runner image with a new compiler. Its parts are keyed
  on the compiler and SDK, not on the runner's own macOS, so a release retried on the other Mac image uses them too.
- `warm-windows-t3` (`ubuntu-24.04`) saves the staged Windows
  T3 as `release-windows-t3-<hash>`.
- `warm-windows-pkg` (`windows-latest`) saves `~/.dotnet/tools` (`vpk`), `dist/synapse-windows`,
  `dist/windows-cache/bridges-bin` and `apps/windows-screen/target` as `release-windows-pkg-<hash>` (never caching
  `dist/windows-cache/downloads`, so pinned downloads are always freshly fetched and hashed).

`prune` runs after all three (`if: always()`) and keeps only the newest entry of each prefix on `refs/heads/main` (the
repository's caches sit near GitHub's 10 GB cap). The release restores the newest Mac build cache, and the Windows
package cache of its own inputs, else the newest earlier one, before any signing keychain exists; `app.ts`,
`windows-synapse.ts` and `windows-bridges.ts` rebuild any entry whose pin or inputs changed, and every pinned download
is hashed again before use (`apps/server/src/core/pinned.ts`). On an exact Windows T3 hit `stage` is skipped. Each run's
summary says what it restored (the owner's "bounded cache" choice, 21 Dec 2026; parallel warming and Windows
package cache approved 28 Dec 2026).

Residual risk: GitHub scopes caches by branch, not by workflow, and a key, once written, is never replaced. Any job
running on `main` (where main may be red) could write a `release-*` key first, or any newer `release-mac-build-` or
`release-windows-pkg-` key at all, which the release's prefix fallback takes (and which pushes the real key out of the
prune). A Mac entry serves every promotion until the next one is saved, usually a day. Downloaded pins are
re-hashed, but built intermediates (the T3 build, git, the bridges, Synapse, `vpk` and the Windows screen target) and
the Windows T3, whose record only checks itself, are trusted as restored, then packaged or signed. Whoever can push to
main can already change what a later promotion builds; this widens that to code that was never promoted. To rule a
cache out, delete the `release-*` keys (`gh cache delete`) before the release: it then builds cold.

## Phone builds

Once the owner approved a public minor release tag (its `release.yml` run's `prepare` job, "Verify the release and select changed platforms", succeeded) or GitHub published it, the production promoter on the signing Mac checks for iOS changes on its next five-minute tick (the owner's ruling of 21 Dec 2026: Pilots at the approved tag). The trigger (`release-cut.ts`) accepts only the tag's one `push` run of `.github/workflows/release.yml` whose ref is the tag and whose head is the tag's commit, and only its latest attempt's `prepare`; rehearsals never count. Not yet approved, or GitHub unreadable, records nothing and asks again next tick. It compares with the last confirmed Pilots commit, starting with the previous audited public tag. A failed delivery preserves that comparison point. It also checks for publication after a failed workflow is rerun. A rerun of the same tag uploads nothing again. If a desktop build then fails, Pilots keeps its build. A release cut before this automation was installed does not trigger an upload.

The worker verifies the tag (not superseded by a newer published release that ships mobile), audit and production commit, archives a clean detached checkout in the release lane, and uploads to the internal Pilots group (then the external hop below). The Mac must be awake with signing and App Store Connect access. The worker shares a lock and receipt with manual delivery in the Git common directory under `life-release/`. It records the build number before uploading. After the upload it checks Apple itself until the build is valid and links it to Pilots with its notes. On interruption it checks that build with Apple before any further action. If Apple finished processing after the upload command timed out, the worker verifies the internal group again and links the existing valid build without uploading another copy. A valid build linked to Pilots confirms delivery. A final failure sends its own alert even after an earlier processing notice. Check `tools/promote.sh status` for the receipt. An unresolved upload or missing group needs investigation before retrying. Delivery failures and confirmed automatic uploads notify the owner. Desktop publication and promotion can proceed independently.

Before archiving, a first French dictation must bring words on Apple's real engine, with no speech model yet and no computer
(`scripts/release/first-dictation-check.ts`): none stops the delivery, a Mac that can't check leaves it queued.

The archive is unsigned, so it needs no Xcode account; the export signs it for the App Store with the App Store Connect
key `asc` uses, after the pinned tree's own entitlements went on ad hoc (`scripts/release/testflight-ipa.ts`).

**A failed delivery starts one agent, "TestFlight repair"** (`scripts/release/testflight-repair.ts`), through the private
launcher that starts promotion repairs. It lands a fix on main, then runs, from that reviewed checkout,
`LIFE_PROMOTION_ROOT=<checkout> tools/promote.sh testflight-retry <version>`: the release is verified and enqueued from
the start and delivered at once, three retries at most. The command refuses once an upload may have reached Apple; only
Apple's answer settles that build. The owner is mailed on the first failure and once the retries are spent. An enqueue
that throws starts the same agent and mails the same way, each once, and every later step tries the enqueue again. A
launcher that fails is tried three times; one cut off after five minutes may have started its agent, so it is not. The
retry needs a production that already
has this record's fields: an older one cannot read them, so to roll production back past them first remove `repair` from
`testflight.json` and `testFlightRepair` from `pending.json` in `life-release/`.

Once a release's build is confirmed in Pilots, the same worker sends it to the app's one external group (the pilots,
who join by public link) and to Beta App Review (`scripts/release/testflight-external.ts`): the iPhone side of
publishing the desktops to every user, under the same release approval. It waits silently until GitHub publishes the
release (the "is on TestFlight" mail says the external group follows). Each pass first re-verifies that the tag is
still the newest published release that ships mobile, then reads Apple and does only the missing step: link the build to the group,
then submit it. It counts as sent only when Apple reports the build in review, approved or in testing, never from a
command's exit. A failure keeps Pilots confirmed, mails once (inside the "is on TestFlight" mail when both happen in
one pass) and is retried on each five-minute tick for 24 hours after the Pilots confirmation (or the release adopting a manual build), then left to a person.
A manual build reaches the external group only when a release adopts it (its exact commit). Apple's review decides
when pilots get it; testers with automatic updates then get it without a tap, unlike Sparkle's offer on the Mac.

Every phone release archives its dSYMs (`scripts/release/dsyms.ts`):

- `bun run install:phone` (`scripts/release/install-phone.ts`): build from a clean standing worktree (`~/Library/Caches/life-build/install-build`) and install onto the owner's connected phone over USB/Wi-Fi.
- `bun run install:phone --delivery ota` (`scripts/release/install-phone-ota.ts`): signed over-the-air build uploaded to the phone update feed. With `--compile-on github`, GitHub's runner compiles the commit unsigned (`.github/workflows/phone-build.yml`: no secret, a public artifact kept one day), and this Mac downloads, signs and serves it (`scripts/release/phone-ci-archive.ts`); the certificate never leaves the Mac. It compiles here when GitHub fails (for a runner fault, never a commit or launch failure), gives the job no Mac within 15 minutes (one phone build at a time, then the line for a free runner), or takes over 68 minutes once a Mac has it. During dispatch and the remote compile, the scheduler keeps other releases out but admits queued default jobs. Before downloading, signing or falling back locally, it stops admitting default jobs and waits up to 15 minutes for active ones to finish. Only a fallback compile waits up to another 15 minutes for safe memory and swap. A failed handoff stops the release. Either way, a build that lost an entitlement its targets declare is never served.
  - **1 MB stack launch gate.** Every offered iPhone build (GitHub, compile command, local OTA fallback, and TestFlight) goes through `scripts/release/phone-archive.ts`, which runs `scripts/release/phone-launch-check.ts`: it compiles `Release` for iOS Simulator (sharing the archive's package checkouts, with E2E launch arguments compiled in), patches `LC_MAIN`'s stack size to 1 MB, ad-hoc re-signs a copy, launches paired on made-up data on an ephemeral iPhone Duo simulator (falling back to the newest available iPhone simulator if Duo is absent on the runner), and requires the process to make its first call to fake Life (up to 60 s) and stay open for 9 more seconds. A launch that dies or never calls fake Life fails the commit (exit 65; never falls back to another compiler, never retries). A missing simulator, runtime, or machine, a simulator service error, or a `simctl launch` that has not returned after 5 minutes (the first one after a first boot can take over a minute) is "could not check" (exit 75; in `phone-build.yml`, the `Simulator unavailable` step fails instead of `Archive`; in TestFlight automated delivery, the attempt stays `queued` for the next tick): the release waits and never ships unchecked. **What this does not prove:** it runs the arm64 simulator binary with `DEBUG` compilation conditions enabled for the E2E harness, not the exact signed arm64 device binary or device-only signing/entitlements.
  - **Chat speed.** On the same simulator before signing, scroll a generated heavy chat up to three times. Stop only if the lowest of three valid instruction counts exceeds twice the good count in `scripts/release/phone-speed-check.ts`. The log shows main-thread samples on failure. If measurement fails or takes over seven minutes, delivery continues and the log says `speed not measured`. Accept an intentional slowdown by changing the good count in a PR.
  - **Compile command.** `LIFE_PHONE_COMPILE` in the checkout's `.env` (empty is unset) is an absolute path to your own executable, which `--compile-on github` then runs first, with no shell: `<command> <commit sha> <archive path>`. It compiles that public commit away from this Mac and exits 0 with a `.tar.gz` holding the unsigned `Life.xcarchive`, as `scripts/release/phone-archive.ts` makes it; 65 (launch or chat speed check failed) fails the commit immediately without falling back to GitHub, while 75 (no machine or simulator unavailable), 124 (time limit) and other non-zero exits fall back to GitHub. It starts in the new empty folder of the archive path with only `HOME`, `PATH`, `TMPDIR`, `USER` and `LOGNAME`, only a short chat slowdown summary read from stderr on exit 65; after 48 minutes, or when Life is stopped, its process group is killed (a process that leaves the group is the command's to end). If it gives no accepted archive, GitHub compiles; this Mac never does. When neither gives one the release waits (exit 75, one mail until the next release, tried again after the usual 15 minutes) and marks nothing failed. A commit fails only on the compile command's launch or chat speed check failing (exit 65), GitHub's Archive step failing (compile or launch check), GitHub's archive not passing the checks, or signing, export or publishing. The "phone released" line says which compiled it. Life prints the chat speed result the command passes on through stderr (`Heavy chat N: X instructions` or `speed not measured`) and nothing else from it. A command that runs the build through a terminal (`ssh -tt`) must redirect that output to stderr. **TestFlight** runs the command first, for the launch and chat speed checks of a committed tree only: it still archives and signs here, after checking that the returned archive carries the same commit, and drops that archive. 65 fails the commit. Anything else without a verdict is "could not check": it waits, with no GitHub and no local check. TestFlight reads `LIFE_PHONE_COMPILE` from the environment (empty turns it off), else from the main checkout's `.env`, so a worktree needs none. Unset, or with uncommitted changes, it checks on this Mac.
- `bun run install:phone --delivery testflight` (`scripts/release/testflight.ts`) remains available for a deliberate manual build. Locally archive, retain dSYMs and match every main executable UUID before exporting an IPA, then upload to TestFlight's internal group via `asc`.
- The production promoter on the signing Mac checks external TestFlight availability hourly,
  independently of uploads. It matches the configured iPhone app and its single external group,
  checks linked, valid, unexpired builds for Apple's `IN_BETA_TESTING` state and confirms changes
  twice. It fast-forwards the [pilot feed](https://github.com/eric-edouard/life/blob/pilot-ios/pilot-ios.json)
  on the separate `pilot-ios` branch to the newest eligible build and UTC expiry, or `{}` after
  withdrawal. The feed itself never writes main, changes testers or submits builds. Errors preserve the last
  published record. See `~/.local/state/life-promotion/pilot-feed.log`. Run
  `bun scripts/release/pilot-feed.ts` for a read-only comparison. Paired computers check the
  feed at most hourly while the phone is active. TestFlight decides access.
- Keep paired GET /host-update readable across breaking changes. Its Life-Protocol header and iPhone
  PhoneVersionFit each start at generation 1 through 1. Keep the range for additive changes.
  For a break, expand support first where possible, ship both sides, then raise the minimum when
  old support is removed. Test both disjoint directions and overlap. Never infer support from build dates.

## The Android app

`Life.apk` is signed by [`android-release.yml`](../.github/workflows/android-release.yml) on GitHub and nowhere else, and joins the public release. The desktops are published first, so a
failure of Android's never holds them: rerun the failed job. That failure still ends the run red, so `tools/promote.sh release` exits 1 although the desktops
shipped: look at which job failed before calling the release failed. The file is built anew for every release, never carried forward.
`releases/latest/download/Life.apk` is the newest release's: from the moment the desktops are out until Android's job ends, some minutes later, it answers 404,
and it does until the first Android release. Until Google Play, people install it by hand ([how](use/android.md)).

- **Version.** The newest version tag of the commit: `0.18.0` is version code `180000` (`major × 10,000,000 + minor × 10,000 + patch`), so a
  release always installs over the builds before it, and never under a later one.
- **What lets a file out.** The reviewer of the `release-tags` environment, and nothing else: `LIFE_ANDROID_RELEASE` only says whether a release starts this
  workflow by itself. Started by hand on a version tag it would sign and publish too, once that reviewer approves. On `production` it signs without a reviewer
  (`release-manual`), and publishes nothing.
- **What refuses a file** (`apps/android/release/check.sh`, run after signing and again before publishing): no signature, any signer but the fingerprint in
  `apps/android/release/signer.sha256`, a debuggable build, another version or app. The job that builds sees no secret; the job that
  signs runs no build. On main `android.yml` proves each refusal with a throwaway key and starts the minified app on an emulator (`release/rehearse.sh`, `release/try.sh`).
- **On a phone's processor.** One file holds arm64 and 32-bit ARM. Without the second, phones that run a 32-bit Android 13 (the Galaxy A13) answer "App not installed".
- **The offer in the app.** A paired phone asks its own computer (`GET /host-update?phone=android`), which looks for the newest release's `Life.apk` at most hourly (stepping back past releases marked `Life.apk.unchanged`) while
  `updateChecks` is on, whatever version the computer runs. A release without its Android file offers nothing.
- **A build for a tester, before a release:** `gh workflow run android-release.yml --ref production`. Once it ends, `gh run download <run> -n Life-android-<version>`, then
  send them the file. It publishes nothing, but GitHub keeps the file with the run for seven days, where anyone signed in can download it. Its signature is the
  release's, so the next release installs over it. A phone holding a debug build must send its recordings, then uninstall that first. A tester whose build is
  newer than the public release is refused its file as older: they keep what they have, and never uninstall for it.

Once, by the maintainer:

1. Make the key, valid 30 years. `ANDROID_KEYSTORE_PASSWORD` is a new long password:
   `keytool -genkeypair -storetype PKCS12 -keystore life-android.p12 -alias life -keyalg RSA -keysize 4096 -sigalg SHA256withRSA -validity 10950 -dname "CN=Life" -storepass:env ANDROID_KEYSTORE_PASSWORD`
2. Keep the file and its password in 1Password's Agents vault. Android has no way back from a lost key: every person would have to uninstall Life and pair again.
3. Put `ANDROID_KEYSTORE_BASE64` (`base64 -i life-android.p12`) and `ANDROID_KEYSTORE_PASSWORD` in both GitHub environments, `release-tags` and `release-manual`.
4. Write the certificate's SHA-256 in `apps/android/release/signer.sha256`, 64 lowercase digits and nothing else:
   `keytool -exportcert -keystore life-android.p12 -alias life -storepass:env ANDROID_KEYSTORE_PASSWORD | shasum -a 256 | cut -d' ' -f1`
   Then check that the file in 1Password opens, and delete the local `life-android.p12`.
5. Set the repository variable `LIFE_FIREBASE_KEY`, Google's key for registering a phone for pushes (no secret, but shaped like one, so not in git):
   `gh variable set LIFE_FIREBASE_KEY --body "$(gcloud services api-keys get-key-string 6a49b327-96d6-4e38-9497-b57240db8c2d --project life-oauth-261128 --format 'value(keyString)')"`
6. Prove it with a tester's build, then set the repository variable `LIFE_ANDROID_RELEASE` to `enabled`: releases carry Android from then on.
   After the first one, verify the release download link in [the Android guide](use/android.md) and [the install guide](use/install.md).

**The key leaked.** Whoever holds it can sign a file that installs over Life and reads what it keeps.

1. Unset `LIFE_ANDROID_RELEASE`, so no release starts Android's job.
2. Delete `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD` from both environments, `release-tags` and `release-manual`.
3. Remove every `Life.apk` you did not build from the releases, and the runs' files with it. When in doubt, remove them all.
4. Replace the key, as below, and tell people why: a phone keeps trusting the old key until Life is uninstalled.

**The key is lost, or replaced.** Android refuses a file signed by the new one over the old app, so everyone reinstalls once.
Life's own panel still says "Your pairing stays": that is not true for this one update.

1. Unset `LIFE_ANDROID_RELEASE` first, so no release goes out half changed.
2. Make a new key and put it in 1Password and in both environments (steps 1 to 3 above).
3. Write its fingerprint in `signer.sha256` (step 4) and bring that to `production`.
4. Prove it with a tester's build.
5. Set `LIFE_ANDROID_RELEASE` to `enabled` again: the next release carries the new file.
6. Once that release is out, tell people that Life's panel is wrong this time, and what to do: open Life near your recorder and wait until everything is sent, uninstall it, install the new file, pair again.

**Google Play later, without anyone reinstalling.** Play signs what it delivers. By default it makes a new key, which phones holding today's file would refuse. Before the
first release to open testing or production, choose **Change key** and give Play a copy of this key (Google takes RSA of 2048 bits or more, encrypted by its own tool;
[Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756)). Then make a separate upload key. Do it at the first upload: once a release is out in production, Play's own key stays.

**Google's developer verification.** Since 30 September 2026 it covers some stores in Brazil, Indonesia, Singapore and Thailand; a file installed by hand is not covered yet. It
[reaches every country in 2027](https://developer.android.com/developer-verification/guides/faq), and then an unregistered app needs a one-day unlock on each phone. Registering `com.ericedouard.life` with this key, in a Play Console account or for up to 50
phones in a free limited account, avoids that.

## A release that migrates stored data

Under the 22 Dec 2026 continuous-upgrade policy (`plan/2026-12-22-continuous-updates-and-migrations.md`), forward migrations stay in the host across releases until a tested upgrade and restore path retires their generation (zero runtime compatibility shims; fresh installs and migrated installs run identical code).

- Every durable stored-shape change follows the unified 5-category flow in `.claude/rules/memory.md` ("Changing stored data?"), is covered by `scripts/packaging/rollback-shape.ts`, and must pass `scripts/gates/data-migration-gate.test.ts` against frozen shipped fixtures (`fixtures/migrations/`).
- Startup migrations run under the installed app only (never from a dev checkout against live app state via `isAppState`), take pre-migration backups before writing, and coordinate with the host recovery transaction so rollback never restores an older binary over newly migrated data.
- Backup restores migrate staged copies before rehoming and publishing into the live install.

## A release that changes the connector's values or keys

An app that reads the connector (ChatGPT, Claude) keeps the descriptions it was given when it connected. After such a
release (`names-2026-11` renamed values and output keys, no tool or argument), remove the Life connector in each app
and add it again with a code from `bun life pair`. Until then an old description names values that now return nothing
(`types: ["identity"]`, `["rating"]`) and a saved changes cursor replays his fact-check answers once.
