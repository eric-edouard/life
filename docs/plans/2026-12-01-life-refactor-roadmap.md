# Life refactor roadmap

1 December 2026 · Audit at `c8b3c52b2` · Roadmap checked against `origin/main` at `c43512931`

Life’s application boundaries and one-way server layers are a sound base. The refactor gives destructive operations, device-scoped work and interrupted jobs a single owner. All 18 audit findings are mapped below. [PR #1789](https://github.com/eric-edouard/life/pull/1789) is the existing design for the first deletion and turn slices. It is open. Implementation starts on separate branches.

## Execution order

| Wave | Work to start | What runs in parallel |
|---|---|---|
| **1. Stop privacy and data-loss risks** | Start the Mac voice proof and speech dispatch fixes, the crash-safe lock/append work, and the Voice import guard. Start the Life-side phone pairing fence next as capacity opens. | Voice Mac proof (#2, part of #14), final dispatch policy (#2), core locks and appends (#3), and Voice import protection (#7) touch distinct production files. Fixture design for deletion, backup and desk turns can proceed while they run. |
| **2. Make evidence and recovery reliable** | Build deletion (#1) while the core work runs. Land it after the correction lock and durable append are proven. Start source checkpoint fixes (#4), verified backup snapshots (#5), and the Voice-side pairing fence (#10). Bring up the restore drill once snapshot qualification, the needed lock work and the import guard are in place. | Gmail, WhatsApp and Notes fixes use separate adapters. The local archive startup change has a separate caller. Source work, backup snapshot selection and phone pairing can run side by side. Rebase each slice on overlapping PRs only where files or contracts intersect. |
| **3. Finish turns and client recovery** | Land the first agent-turn slice after deletion’s Ask Life visibility change. Finish durable delivery and card-answer identity (#8), wait ownership and runtime recovery (#9), and phone setup and reconnect (#13). | Build the desk lifecycle and its fixtures alongside deletion in separate worktrees. Keep overlapping Ask Life edits ordered. Phone work can run alongside desk work. Merge connector retries after keyed Ask Life behavior is covered across client and server. |
| **4. Finish the remaining maintenance work** | Complete archive version identity (#11), projection freshness (#12), independent supervisor and Watch recovery (#14), the Voice health query (#15), to-do contract and writes (#16), truthful gate coverage (#17), and Windows release readiness (#18). | Start disjoint work early when a slot opens. Voice health, Watch ordering and gate fixtures have no dependency on the turn refactor. Start versioned executable scenarios with the first fixes and consolidate the check runner after its overlapping PRs. |

### Dependencies that affect landing order

- **Mac voice proof + speech dispatch policy → combined privacy proof.** Build the two slices independently. If the progress proof changes the socket protocol, update both version constants together and ship the Mac helper and Voice endpoint as one release. Verify the handshake before exercising the real cutter and worker boundaries together with fake providers.
- **Safe lock and durable append → deletion confirmation and to-do settlement.** Backup staging needs safe locking only. Shared lock work has one branch owner. JSONL tail recovery can have a separate branch once the writer boundary is agreed. Before deletion or to-do writes land, prove the relevant correction or ledger append on a torn tail from its normal caller.
- **Deletion → turn settlement and projection integration.** The turn builder may start against current main. Land deletion’s replay and session-reuse guard first and retest it after rebasing. Search freshness follows the settled deletion/index boundary. Day-record digests are independent of the search writer.
- **Backup snapshot identity + Voice import guard → restore and reattach → Windows release proof.** Windowing, repository admission, and package plumbing have separate owners. A disposable restore rehearsal is required for the cross-platform path.
- **Life pairing fence and Voice archive fence → setup completion and reconnect.** The phone can adopt each fence separately. Voice must establish which archive an endpoint represents before reusing any cursor or pending operation. Resolve setup and reconnect changes after the required fence is present. Give the pairing, deletion and reconnect slices one active builder at a time for changes to `LifeThread.swift`.
- **Archive checkpoints → legacy/version changes only where they share a writer.** The Notes commit fix and Beeper attachment fix can land independently. Order WhatsApp export work against the existing export PR and coordinate any shared archived-row identity change.
- **Four local coding workers at most and one heavy Mac gate at a time.** Use a worktree per implementation goal. First run focused regressions on synthetic fixtures. Queue full checks, Swift builds and simulator runs through the project’s heavy lane. Share assets or a synthetic fixture contract across workers while giving each file one active builder.

## Implementation backlog

The numbers match the audit. A row can need more than one PR when it crosses independent adapters or requires a separate approval. The proof column is the acceptance criterion for the implementation.

| # | Fix and ownership | Proof before landing |
|---|---|---|
| **1** | **Memory deletion.** Implement the deletion slice from #1789. Reuse source-qualified refs, resolve interior and legacy messages, and pass exact targets through preview and confirmed append. Apply one visibility rule to evidence, index and passages, generated pages and history, conversation/day projections and Ask Life replay and session context. Use a short owner-scoped correction claim while cleanup runs separately. Follow the #1789 slice with deletion-aware invalidation of previously cached iPhone history. Carry bounded server evidence through the existing paired read path so an omitted current page leaves older visible entries alone and confirmed deletions remove the affected entries from persisted and displayed history. Preserve pending unsent work and previous clients’ wire behavior. | Old middle message, same raw ID in a different source, quoted cut and frozen Voice turn. Race two confirms with the nightly lock held. Prove visibility before, during and after a failed rebuild and on retry, late reply and warm-session follow-up. Cache a thread entry outside the current three-day page, delete it, reconnect to the same host, then cold-start. Verify it stays hidden once the client has received the deletion and unrelated history and pending asks survive. |
| **2** | **Voice processing privacy.** Ship two slices. Mac helper progress follows its existing sequenced queue and carries proof past pending quiet-range events. The Voice server advances its watermark from applied proof. In a separate slice, one Voice speech policy authorizes each whole, partial or realtime dispatch at the final boundary, including fallback and token issuance. Follow the documented no-service behavior and explicitly resolve any change to instant dictation’s independent opt-in. | Delayed microphone event, dropped acknowledgement, reconnect and delayed sleep completion. Cover the documented helper absence and sleep paths as separate cases. A mismatched helper must be rejected cleanly, and an updated helper must reconnect and replay pending events before the new proof is applied. With fake providers, verify each routing mode, local failure and a setting change before dispatch. Exercise the iPhone realtime path if its policy changes. |
| **3** | **Crash-safe locks and JSONL.** In `core/lock.ts`, publish a populated owner, fail closed on unreadable state, fence release and prove single-winner stale takeover. Move every direct unlink caller to the same ownership-checked release, including the nightly memory lock, host migrations and question-case runner. Prove old and new processes can coexist safely or coordinate a quiescent upgrade for shared lock paths. In `core/files.ts`, keep the valid prefix readable and retain torn bytes for recovery. Preserve the existing append rules, including concurrent single-line writers. | Child processes die during publication and append. Test zero-byte lock, simultaneous stale takeover, stale release through real callers and append after an interrupted tail. Cover mixed-version holders and contenders or prove the shared writers stop before the upgrade. Verify valid rows and retained bytes on a copied ledger. |
| **4** | **Archive catch-up.** `gmail-archive.ts` advances a completed checkpoint per account after the whole window saves. Commit each message and its related file records together. Keep a restarted first pass classified as historical until its account checkpoint records completion. `whatsapp.ts` resumes from a completed native window, with overlap and conservative replay when the checkpoint is missing. `notes.ts` publishes checked state after the insert commits. `host/archive.ts` starts the existing local loop while remote startup copies run and keeps `--once` waiting for all sources. | Interrupt page two and restart with two accounts. Inject failure between the Gmail message and file inserts. Verify restart stores both and historical mail from an interrupted first pass never wakes the desk. Cover more than seven days offline, imports without a native poll, a failed Notes insert, and a stalled remote copy alongside local polls. Resumed data matches uninterrupted capture. |
| **5** | **Complete backup snapshots.** Share Restic result interpretation through existing `core/restic.ts`. Life and Voice own separate component receipts. Identify each complete snapshot by repository, originating install or archive, component, and full snapshot ID. The fixed legacy Restic host values name components, so counts and labels alone establish neither origin nor completeness. Keep partial attempts retryable and out of the complete-snapshot retention slots. Keep unverified legacy snapshots until they can be identified safely. Make completion evidence recoverable from the repository on a fresh installation. Replace the restore guide’s unqualified latest-snapshot command with selection of a verified complete snapshot ID in `docs/use/backup.md`. | Fake Restic complete, partial (exit 3), required-file omission and maintenance error. Store two hosts and both components in a test repo. Follow the published restore procedure on a clean install and verify it picks only complete IDs for the intended host and component. Run retention with complete, partial and unverified legacy snapshots from both installs. Preserve the last verified complete backup for each component and keep partial failure retryable. |
| **6** | **Backup staging and reattach.** `host/backup.ts` serializes staging through cleanup for manual and scheduled work. `restore.ts` owns restore admission and rehoming, including desk notes. Keep an occupied Life archive only when read-only evidence proves that it contains the exported records and required media. Refuse when that proof is incomplete. Leave the occupied archive intact. Setup verifies the existing repository and its credential before recording readiness, then refreshes the Voice child. Keep initialization separate from reattach. | Overlap two backup processes. Reject a same-count archive with different data and an archive missing required media. Accept a proven complete continuation of the exported archive. Restore to a different path, test missing or wrong credentials and successful reattach, then produce the next complete backup. Verify the previous install and snapshots are intact. |
| **7** | **Voice import guard.** Give `apps/lifelog/apps/server/src/export.ts` one definition of an empty supported destination. Check every table that can contain owner state, including timeline, health, quiet ranges and other pre-transcription state. Account for required seed rows and reject unknown layouts safely before import. | Try quiet-only, timeline-only, health-only, WAL-backed, unknown-schema and clean destinations. Compare database and media contents after refusal. A supported clean destination still restores. |
| **8** | **One agent-turn lifecycle and reliable event delivery.** First implement #1789’s claim, cancellation, settlement and recovery modules. Follow with stable ask and handoff receipts, durable exact event membership where needed, and versioned card answers behind the current public event ID. Uncertain external effects remain unresolved until there is evidence of the outcome. Take any new desk-store fields through an approved store step. | Retry the same ask across dispatch, restart and settlement. Race duplicate finalizers and check usage includes each actual run once. Undo then re-answer before the tick, with both the same and a different option. Late events survive. A potentially executed external act stays unreplayed. |
| **9** | **Waits that correspond to real work.** Hook keyed Stop to the exact queued, opening or running ask in #1789. In the follow-on, retain a question until its specific delivery or answer is known, and bind spending resumption to the visible approval card and approved option for the correct assignment. Use runtime evidence to reconcile dead runs. Keep the existing quiet-background policy and reminder continuation. | Failed unbegun turn preserves its question. A sent-back or unrelated card cannot authorize spend. A Stop for ask A cannot stop ask B. A watched, already-begun turn emits output and then loses its transport while its completion remains unresolved. Prove recovery frees that assignment and leaves a healthy quiet turn running. |
| **10** | **Pairing-scoped state.** Life reuses `PairingGeneration`/`PairedLife` in `LifeThread.swift` and `LifeStore.swift`. Check after awaits before applying acts and committing cache. Voice binds driver and credentials once per verified archive; scope feed cursor, quiet readiness, uploads and pending edits to the intended destination. Keep pending legacy work local if the destination is uncertain. | A→B and A→B→A with read, settings act, feed and upload in flight. Exercise restart, failed pairing, restored identity and legacy checkpoints. Preserve local work and ensure the new host receives only work for it. |
| **11** | **Source revision and deduplication.** Keep event revision identity per source and compare newest state on polling sources. Prevent cross-chat WhatsApp matches and keep Beeper’s durable attachment path if the cache copy disappears. If old uniqueness constraints prevent A→B→A, use an explicitly approved additive representation and read old and new rows deterministically. | Repeated event, A→B→A, matching text in separate chats, cache eviction and legacy reads. Archived rows and export copies stay intact. Reconcile the WhatsApp portion against #1788. |
| **12** | **Projection invalidation.** Give search one input fingerprint and publish completed rebuilds off the serving path where a full rebuild is needed. Keep deletion checks on reads even with old index files. Separately, `day-records.ts` should include meaningful evidence revision with the stable episode ID. | A card-only answer triggers zero full rebuilds. A real index input schedules one. The connector remains responsive during rebuilding. A visit that becomes canceled changes the day digest, while an existing rename-only case behaves as expected. Rebase search on #1775. |
| **13** | **One setup and reconnect rule per subsystem.** Pairing distinguishes transport proof from usable phone sign-in; retain successful Life/Voice halves across partial retry. Have the active scene and foreground entry use the same reconnect path for queued asks and cards. Start the existing Voice driver with optional capture and route first-time and later Pendant pairing through one discovery entry. | Successful proof with refused token, Life success with Voice failure and retry/restart, connection return while the app stays open, and skip Bluetooth followed by feed sync and later discovery. |
| **14** | **Recovery at the real supervisor.** First prove that the gateway supervisor in #1777 recovers from a failed bind on restart. Add bounded retry at the active listener owner only if the existing restart fails the proof. Fold the stale Mac sleep-close into #2’s helper slice. Give Watch publications an ordering shared by both delivery channels and check it before applying state. | A busy port that frees up yields one listener while other jobs continue. A stale sleep callback leaves the wake connection open. Newer Watch state survives reversed deliveries, restart and legacy input. |
| **15** | **Voice health query.** Keep overlap counting in `archive-health.ts`. Replace the pairwise scan with ordered endpoints or an equivalent sweep that preserves live scope, boundary semantics and exact counts. | Compare against the existing query on generated and edge fixtures, including nested, identical and touching intervals. Record timings at 1,250 and 5,000+ conversations and check the normal status call. |
| **16** | **To-do capability and writes.** Make `todo-list/contract.ts` express the edit capability used by each backend. For Google Tasks, refuse a subtask edit the backend cannot perform before changing the parent. Keep `host/change-todo-item.ts` as the one owner of duplicate check, intent, write and terminal result, using the proven cross-process primitive. | Fake Google runner shows capability refusal or confirmed operations. Race writes from two processes. Cover overlapping duplicate checks, partial child failure and unresolved intent, with truthful outcomes and safe retry. |
| **17** | **Checks that say what ran.** Keep `scripts/check.ts` as the gate. Track executable scenario membership and actual outcomes, keyed by tree, required steps and platform. Check clean checkout behavior without a local board. Apply the owner’s choice to keep screenshot parity manual, with component input checks and live UI evidence serving their current purposes. | Prove a skipped native step cannot satisfy a full Mac check. A non-Mac pass cannot satisfy a subsequent Mac pass. Missing required behavior scenarios are visible. No local screenshot board is required for automated gates. Rebase on #1787 and include #1785’s fixture isolation. |
| **18** | **Windows install and pairing.** Keep setup HTTP private. Use the existing remote pairing route when independently reachable and report when it cannot be advertised to a separate phone. Share the packaged Restic path and have the Windows supervisor reconcile changed backup config with its child and verify health. Keep Android parked; track Omi partial-write recovery and relay compatibility as requirements for a future restart. | Run the actual package on disposable Windows with a separate client. Cover missing reachable route, usable pairing, backup toggles while Voice is running and restore to a new root. Require Android relay and interrupted-outbox fixtures before reopening that release lane. |

## Resulting folder structure

This is the proposed destination for affected files and their owners. Other application directories keep their current home. Move tests next to the implementation they cover. The layout can land one capability at a time.

~~~text
apps/
  edge/                                  relay transport
  design/                                design library previews
  claude-plugin/                         agent integration
  server/src/
    core/
      files.ts                           JSONL boundaries
      lock.ts                            lock ownership
      protobuf.ts                        shared parser
      restic.ts                          shared Restic process result
    sources/
      contract.ts                        built-in source contract
      archive/
        archived.ts                      archive row and version access
        archive-checkpoint.ts            completed-window checkpoint storage
      gmail-archive.ts                   Gmail cursor and paging
      whatsapp.ts                        native polling
      whatsapp-export.ts                 imported export matching
      notes.ts                           Notes source copy
      bridged.ts                         bridge-specific media and edits
    memory/
      deletion/
        deletions.ts                     read visibility policy
        deletion-plan.ts                 resolve targets and preview
        delete-from-memory.ts            confirmed append
      search/
        search.ts                        read entry point
        index-rows.ts                    projection inputs
        index-writer.ts                  publication
        passages.ts                      passage index
        passage-rebuild.ts               passage rebuild
      find-refs.ts                       bounded evidence lookup
      words.ts                           unit and source text
      who.ts                             identity resolution pending local split
      day-records.ts                     day summary inputs and revisions
    personal/                           person add-on projection ownership
    host/
      archive.ts                         starts and schedules source copies
      backup/
        backup.ts                        staging and backup result
        backup-snapshots.ts              complete snapshot selection and retention
        restore.ts                       install and restore paths
      export.ts                          standalone export
      change-todo-item.ts                operation intent and settlement
      http/                              connector and local setup boundaries
      windows/                           supervision and private setup
    desk/
      agent-turns/
        run-agent-turn.ts
        settle-agent-turn.ts
        recover-agent-turns.ts
      main-session.ts                    Ask Life policy and FIFO
      desk-clock.ts                      wake and reminder policy
      desk-store.ts                      durable desk rows
      store-step.ts                      approved shape changes
      event-queue.ts                     event routing and identity
      runtimes/                          transport
  mac/Sources/LifeApp/
    SetupWindow.swift                    uses verified setup completion
    Supervisor.swift                     owns Mac process lifecycle
  lifelog/
    packages/db/                         Voice schema and migrations
    apps/
      identity/                          speaker embedding service
      stt-bench/                         transcription benchmarks
      server/src/
        mac-socket.ts                      helper connection and applied watermark
        speech/
          speech-policy.ts                 dispatch authorization
          hear-routed.ts                   transcription routing
          speech-service.ts                speech service adapter
        jobs.ts                            queued processing and receipts
        routes/                            existing Voice REST doors
        archive/
          export.ts                        export, admission and import
          archive-health.ts                archive measurements
          restic.ts                        Voice backup receipt
      mac-quiet/Sources/                   microphone events and ordered proofs
      ios/
        Kit/Sources/LifeConnector/         Life pairing, thread and action state
        Kit/Sources/Library/               archive-bound feed data
        Kit/Sources/Upload/                pinned Voice driver and receipts
        Lifelog/                           app composition, setup, reconnect
        Watch/                             Watch display and receipt application
      android/                             parked
packages/config/                         shared TypeScript config
docs/                                    architecture, operations and plans
prompts/                                 model inputs
scripts/
  check.ts                               single gate
  check-scope.ts                         required steps by changed paths
  check-trees.ts                         exact pass accounting
  check-scenarios.ts                     tracked executable scenario membership
  parity.ts                              manual screenshot comparisons
~~~

### Moves, naming and shared patterns

- Move `sources/archive/archived.ts`, the search files, the Life backup and restore files, and the Voice archive and speech files to the folders shown as their behavior changes. Update imports, tests, builder paths, allowlists and docs in the same PR. Keep source paging with each adapter and preserve server and Voice package boundaries.
- In the evidence changes, shrink `memory/words.ts` by placing the search hit rendering with search when the existing callers allow it. Give stable unit and source-line reads their own descriptive file if they still have several consumers. Rename `who.ts` when its card ownership and observation projection move to their existing owners. When speaker code next changes, separate Voice’s recognition, upkeep and assignment jobs from `people.ts` by their callers. These naming steps can land as local follow-ups if a behavior fix would otherwise become too large.
- Share only a proven rule. Reuse `core/lock.ts`, `core/restic.ts`, `core/protobuf.ts`, the source registry, and the existing Swift pairing checks. Fold the duplicated event/Apify option checks into their existing card validation owner when touching that validation, with adapter-specific checks preserved. Move Notes protobuf parsing to the core parser where its supported wire cases match.
- Use glossary language. A turn, thread entry, source revision, completed checkpoint and backup snapshot have different lifetimes. Name module entry points by action; keep persisted and wire vocabulary stable unless an approved transition calls for a change. Add one pointer to the capability owner and its proof in existing architecture/navigation docs as each slice lands.

## Coordinate with open work

PR states were checked on 1 December. Verify them again when creating an implementation branch.

| PR | Where to reconcile |
|---|---|
| [#1789](https://github.com/eric-edouard/life/pull/1789) | Existing reviewed deletion and turn plan. Start from its detailed behavior and integrate this roadmap’s dependencies. |
| [#1775](https://github.com/eric-edouard/life/pull/1775) | Deletion and index publication in #1 and #12. Carry forward the accepted index-cleanup behavior and prove the wider read policy. |
| [#1776](https://github.com/eric-edouard/life/pull/1776) | Client transport and app composition in #10 and #13. |
| [#1777](https://github.com/eric-edouard/life/pull/1777) | Core lock, gateway process, watcher and Mac supervision in #3, #13, #14 and #18. The bind retry follows the actual listener owner. |
| [#1788](https://github.com/eric-edouard/life/pull/1788) | Archive and WhatsApp export behavior in #4 and #11. Preserve original exports. |
| [#1785](https://github.com/eric-edouard/life/pull/1785) and [#1787](https://github.com/eric-edouard/life/pull/1787) | Test isolation and check runner semantics in #17. Keep the manual parity decision. |

## Debt plan

**Tier.** The roadmap is hard architecture planning. Each implementation PR has its own tier, dependency list and acceptance tests. Treat privacy, writes, retries, queue ownership, contracts and store changes as hard work.

**Inventory and ownership.** The backlog identifies the live callers and affected modules. Recheck them with `rg` from fresh main before implementing. Core owns process primitives, each source owns its completed window, deletion owns visibility, the desk owns turn transitions, pairing owns the client destination, and the gate owns its actual check results. Keep one live writer for each stored record.

**State and approval.** Start with existing identity and provenance. For each slice, name any planned state precisely, whether it is a per-source checkpoint, per-archive client state, verified snapshot receipt or per-turn delivery evidence. Identify restart behavior and what older clients or stored rows can establish. New archive tables, stored-data migrations and heavy reprocessing require owner approval. Preserve append-only history and original export files. Use synthetic fixtures, a disposable archive and fake providers for failure-path verification.

**Deletes and measures.** Remove duplicate finalization, timestamp-based event guesses, global pairing cursors, partial-success checkpoints, duplicate reconnect kickoff and misleading pass records as their replacements land. Measure production additions and deletions per implementation PR, excluding pure moves, with tests separate. Pay for explicit receipts or crash tests where required; delete superseded paths in the same change.

**Proof and review.** Confirm each regression through its normal caller, including interruption and old data. Run focused tests first, then the repository gate and the applicable native or isolated integration scenarios. For strict paths, use independent plan review and a confirming round, then the debt verdict on the current implementation head. These are implementation gates. This document records planned outcomes.

**Plan review.** Astra passed the architecture and all 18 implementation rows. The review added the published restore rehearsal, the watched-turn transport-loss fixture, and coordinated Voice helper and server protocol checks.
