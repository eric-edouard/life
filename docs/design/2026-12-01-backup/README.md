# Backup and restore · 1 December 2026

[Compare the three directions](index.html). Choose a screen or state and appearance. Each phone plays independently.
The three directions are proposals, not a pick. The HTML prototype and debug Swift comparison use the same invented readings, names, sizes and counts.
They concern the phone's private ZIP backup, not the Mac's separate encrypted daily backup.

## Recommendation: A · Next step

The owner should never have to know how Life's storage works. A leads with a clear answer, then what it means
and what to do. In particular, “Your backup is restored” is not “Your restored library is now in use.”
A makes the distinction before the switch, after scheduling it, and after the next launch.
The file is shown when it is ready to share, and the restored folder when it is ready to use.
The less likely actions are quiet and follow the result.

| A · Next step | B · The copy | C · Two jobs |
|---|---|---|
| Large, direct answer; consequence; relevant file or copy; one main action | A contained card for the actual ZIP or separate restored copy, with the report and controls within it | Two unboxed job sections stay in their original positions, and the result replaces the active job's controls |
| Least to read when something goes wrong or needs action | Strongest sense of a tangible, identifiable copy; more vertical space | Useful for repeat visits: a familiar place for each job; an inactive section can still precede the important result |

All preserve the picked continuous thread, caption, fixed count and pendant, and field. The phone answers locally,
including offline. No navigation stack, new screen outside the thread, new model or new setting. The system
share sheet, Files folder picker and explicit switch confirmation are the same boundary in all directions.
They are illustrated with their payload and return behavior, not a redesign of native iOS.
There is no fake encryption claim; share only the private file the owner chose, via iOS.

## Coverage

The [state fixtures](states.js) cover the six states in
`apps/lifelog/apps/ios/Lifelog/Export/BackupStore.swift`, the branches in `BackupView.swift`, and the launch outcomes
of `Kit/Sources/Export/Restore.swift` (`LibrarySwitch`). They are all selectable in both themes.

| Family | Included states |
|---|---|
| Initial turn | Create and restore, returning from a cancelled operation or Files dismissal |
| Create | In progress, cancel, ZIP ready, iOS share handoff and dismissal, library unavailable, insufficient free space |
| Restore | Unzipped-folder instructions, iOS Files handoff and dismissal, picker failure, in progress and cancel, separate copy ready with counts, already restored without rewriting or invented counts, explicitly reported omissions, invalid file, newer format, wrong folder |
| Make the copy live | System confirmation and cancellation, preparing and cancellation, preparation failure, switch scheduled (no claim it has happened), next-launch instruction |
| Next launch | Switch succeeded with previous library retained, succeeded without a previous library, switch failed with current one intact, and the exceptional failure where the previous folder could not be moved back |

The actual store reports a working label, not a measurable percentage or ETA. The static ring is indeterminate; the
one quiet line changes with the actual job. Cancellation returns to idle only after the operation really cancels.
The sample timer just plays the selected success path, not a latency promise. Share dismissal leaves the ZIP ready:
iOS does not tell this store that a durable off-phone copy was saved. Restore only checks and stages a copy; choosing
to use it calls the existing confirmation before scheduling the next-launch switch. The confirmation names the loss of
access to later recordings and changes from the live library, their preservation in the previous folder, and the
rollback exception. The error stays visible until acknowledged; no fictitious repair or Undo.

## Library and build handoff

Composes `AskCard`, `QuestionBlock` and the library's marks, tick, still ring and box. The local result composition
mirrors the existing Swift view. **New component** (library counterpart not yet built): `Export/BackupView.js`.
Its data is the six-state store union, plus working operation, ready ZIP metadata, restore report (folder,
already-restored, conversation/page counts and omissions), failure message and last switch outcome. Register its
coverage when adding it to the shared library; library and registry files stay unchanged in this design-only PR.
The native handoff uses the existing `OutsideThread.confirm`, `filesPicker` and `ShareLink`; the thread shell is
illustrative and unchanged. The sample file's size and date are display metadata to read from the ready file, not
a new backup service. No new export or restore capability is proposed.

The prototypes keep inactive actions quiet (hide them while a job runs in A/B; disable them in C). They show another
backup or restore only while no switch is scheduled. A/B acknowledge failure before returning to the initial controls;
C keeps the other job visible. The exceptional launch recovery does not invite creating a backup from an unopened
library. These are presentation and control-state proposals, not claims that the current Swift controls already do
this. All real operations are still driven by the existing report/store; no native testing or live data access.

Earlier rough design: [30 November](../2026-11-30-undesigned-areas/backup.html).
Decision sources: [life-design brief](../../../.claude/skills/life-design/SKILL.md) and [dated decisions](../philosophy.md).

## Rendered previews

| Scene | Dark | Light |
|---|---|---|
| Backup turn | [Dark](previews/dark-idle.png) | [Light](previews/light-idle.png) |
| Ready to share | [Dark](previews/dark-ready.png) | [Light](previews/light-ready.png) |
| Restored separate copy | [Dark](previews/dark-restored.png) | [Light](previews/light-restored.png) |
| Restored with omissions | [Dark](previews/dark-unsupported.png) | [Light](previews/light-unsupported.png) |
| System confirmation | [Dark](previews/dark-confirm.png) | [Light](previews/light-confirm.png) |
| Switch scheduled | [Dark](previews/dark-scheduled.png) | [Light](previews/light-scheduled.png) |
| Failed rollback | [Dark](previews/dark-switch-recovery.png) | [Light](previews/light-switch-recovery.png) |

29 states × 3 directions × 2 themes = 174 rendered combinations. All are viewable from the state selector.
The final render was checked for horizontal overflow, 44-point action targets, and text clipping at comparison width
and a 375-point viewport. In long turns the whole answer scrolls; the count, pendant and input keep their
places. The preview plays the create/share/dismiss, restore/confirm/cancel, and confirm/schedule paths. No physical
phone, personal library or actual backup is used. Native Dynamic Type and system UI parity remain unverified.

## Swift comparison (debug builds)

Launch the app with `-backup-gallery` to choose A, B or C, any of the 29 scenes, and either theme. Optional launch
arguments select a specific sample: `-backup-gallery b restored light`. Add `shot` to omit the gallery selectors for
comparison screenshots. All buttons play fictional outcomes; system handoffs are illustrated, never performed.
The production backup turn is unchanged.
