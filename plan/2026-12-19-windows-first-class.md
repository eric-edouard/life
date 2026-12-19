# Windows first-class in the release pipeline [SUPERSEDED]

Superseded on 19 Dec 2026 by `2026-12-19-windows-device-free.md`: the pipeline milestones landed; the owner stopped the real-PC pilots.

Created: 2026-12-19
Updated: 2026-12-19
Branch: t3/windows-first-class
PRs: #3640 (merged), #3643

## Objective

The owner's goal: every Windows row matches the Mac. A tagged release builds, signs and publishes the same full
Windows build we proved in the pilot (local speech, embedded T3), PR CI and promotion exercise Windows, auto-update is
proven, Ask Life runs on Windows, and a real user's PC passes login, pairing and restart.

Observable success: a `v*` tag publishes a signed `Setup.exe` + feed with speech and T3; an installed N updates to N+1
by itself; a Windows PR check and the promotion run include a Windows install check; a real Claude and Codex turn
answers through Ask Life on Windows with the send guard holding; the pilot PC passes its checklist.

## Decisions

- **One publish after both builds.** Today the Mac job publishes, then Windows builds (`release.yml:133-154`): a failed
  Windows job would leave `releases/latest` without `releases.win.json` and break every PC's update check. The Mac and
  Windows jobs only build and upload artifacts; one `publish` job needing both attests and creates the release with
  all assets; it runs when the Windows job succeeded or was skipped (`LIFE_WINDOWS_RELEASE` off), never after a Windows failure.
- **Reuse the pilot's proven path, not a new one.** The Mac release job already builds the embedded T3 server
  (`app.ts` `bundleEmbeddedT3`). It runs `windows-t3.ts` on that build and uploads the verified Windows bundle as a
  workflow artifact (`include-hidden-files: true`). The Windows job downloads it into `LIFE_WINDOWS_T3_BUNDLE` and sets `LIFE_WINDOWS_LOCAL_SPEECH=1`.
  Rejected: building T3 on the Windows runner (a second build of the pin) and packaging all of Windows on the Mac (no
  exe metadata, no Windows signing).
- **Delete the "private pilot" refusals** for a release feed (`copyWindowsT3`'s `releaseRepo` refusal,
  `windows.ts` speech's `feed !== undefined` throw). Their reason was "unproven"; the AWS runs proved install, upgrade
  reuse, offline speech and T3 shutdown. Bundle verification against its record stays.
- **Signing: Azure Artifact (Trusted) Signing through `vpk pack`'s Azure options**, only on the Windows runner,
  through `azure/login` OIDC, credentials from the `release-tags` environment (one extra approval prompt per tag is
  accepted). Signing rewrites binaries under `t3\` after verification, so the bundle's build record describes the
  pre-signing files; nothing reads it at runtime. A tag build with Windows enabled and no signing configuration fails
  rather than publishing unsigned. Needs the owner's spend and identity verification (blocked until then).
- **Windows in CI as a separate `windows` job in `portable.yml`** (not the shared bash `check` job: PowerShell default
  shell, 30-minute cap, `baseline` reuse), gated on a new `hosted-plan.ts` output and added to the dispatch `group`
  choices. It runs the existing diagnostic's build (with `LIFE_WINDOWS_LOCAL_SPEECH=1`), silent install and
  `check-windows-install.ps1` phone-link check. "Every PR" means the Mac's actual flow: Life CI has no
  `pull_request` trigger by design (`releasing.md`), so Windows joins scoped branch dispatches when they touch Windows paths (`apps/server/src/host/windows/`, `core/platform.ts`, `core/helper-environment.ts`,
  `agent-service/runtimes/t3/`, `scripts/packaging/windows*`, `scripts/packaging/check-windows-install.ps1`, `apps/voice-identity/`);
  promotion and full runs always. The production badge already requires a green promotion run, so Windows joins it.
  `windows-codex.yml` keeps only its Codex-signature step or is folded in; no duplicate install job.
- **Ask Life: delete the Windows block in `prepareT3Providers`** only together with two Windows fixes:
  - The send guard hook (`send-guard.ts:37`) is bash syntax. If a runtime runs hooks through cmd or PowerShell, a parse
    failure exits 1 and the call goes through. Make the guard fail closed on Windows by construction: a command with no
    shell syntax that runs the guard directly, the guard itself treating any missing input as a refusal. Proven on
    Windows for **both** Claude and Codex, including a missing or broken guard file still refusing.
  - Skill links (`t3-claude-home.ts:149`, `t3-codex-home.ts:149`) use `symlinkSync`, which throws EPERM on Windows
    without Developer Mode. Use a `"junction"` link on Windows. Prove with a skills folder present.
  Then prove a real turn on Windows (one ask answered, one simulated send refused, a restart) before a tag. Pi on
  Windows is checked explicitly or recorded as blocked.(No update-loop change: turns cut by a restart are due again, `endTurnsCutByRestart`.) Rewrite `t3-runtime.test.ts`'s Windows case and update
  `SECURITY.md` ("The Windows launcher supplies no provider instances or tool bridges"). No flag.
- **Auto-update proof on the AWS Windows PC**: install N built with the feed pointed at a private bucket, publish N+1
  there, confirm Velopack applies it on restart and that speech's environment and T3 survive. Needs spend approval.
- Turning on `LIFE_WINDOWS_RELEASE` comes last, after signing and the update proof.

## Milestones

- [x] Release · Mac job stages and uploads the Windows T3 bundle; Windows job builds with speech + T3; one publish job after both; refusals deleted; manual dispatch builds Windows as a dry run too.
- [x] CI · separate `windows` job in scoped dispatches (Windows paths) and promotion; diagnostic folded in.
- [x] AskLife · shell-free fail-closed guard hook and junction skill links; Windows block removed; real turn, guard refusal (incl. missing guard) on Claude and Codex, and restart proven on Windows.
- [x] Signing · not now: Azure Artifact Signing certifies individuals only in the US and Canada; the owner chose unsigned (19 Dec 2026), the tag job's signature check removed.
- [x] Update · N to N+1 auto-update proven on Windows (AWS, 19 Dec: 0.12.90 → 0.12.91 by itself about 2 min after setup, restarted, setup and T3/uv/speech intact, as a real local user).
- [x] Enable · `LIFE_WINDOWS_RELEASE` on, docs (`use/windows.md`, `releasing.md`, `roadmap.md`) updated.
- [ ] Pilot · real PC: install, Claude login, iPhone pairing, voice note, restart (owner session).

## Checks that would expose a wrong result

- Release: a `workflow_dispatch` dry run whose Windows job must find `t3\bin\node.exe` and the speech service in
  `dist/windows/app`, and whose installed copy passes `check-windows-install.ps1`.
- CI: `hosted-plan.test.ts` cases for a scoped branch dispatch touching Windows paths (job present), an unrelated one (absent), promotion (present).
- Docs and secrets: `SECURITY.md` agents section, `docs/releasing.md` Windows section and secrets list.
- Ask Life: the existing `prepareT3Providers` tests updated so Windows prepares providers; the real-turn proof above.

## Owner decisions (19 Dec 2026)

- Signing: not now. Tag builds keep Windows off; the signature check makes a tag fail closed if it is turned on.
- AWS Windows test PC: up to one hour total, in auto-stopped bursts, for the update proof and the send guard.
- Ask Life proof: the owner's own Claude and Codex logins on the AWS PC, signed out and the instance wiped after.

## Owner decision on signing (19 Dec 2026)

Ship unsigned: SmartScreen shows "Unknown publisher" and users choose Run anyway. Revisit with a cloud OV certificate or a company's Azure account.

## Proofs

- Life CI with the Windows job: run 50479185743 (packaging with speech, silent install, phone link, Codex).
- Send guard on Windows (cmd, PowerShell with Codex's wrapper, Git Bash, direct, PowerShell without PATH; send refused, read allowed, missing guard refused): runs 50480806386, 50481551509.
- Auto-update: AWS, above. Velopack's `Update.exe` cannot run from the SYSTEM profile (it resolves `System32\config\systemprofile` through 32-bit redirection and does not find itself); a test of updates runs as a real user, as on any PC.

## Review

Independent plan review: reshape (send guard shell, skill symlinks, publish order, PR trigger, CI job shape, docs), all folded; recheck passes.

## Next safe action

Release and CI in one PR; Ask Life fixes in a second.
