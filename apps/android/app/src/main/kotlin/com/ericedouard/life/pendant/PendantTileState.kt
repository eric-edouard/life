package com.ericedouard.life.pendant

/**
 * Pure model of the Quick Settings tile for a Limitless Pendant (`C134`, mirroring iOS `RecordingControl`).
 * It ALWAYS shows the pendant's own confirmed state, never the last wish: while a pause/resume request waits for
 * confirmation, the tile is unavailable and says "Waiting" so it can neither look done nor be tapped twice.
 */
data class PendantTileState(
    val mode: Mode,
    val label: String,
    val subtitle: String,
    val action: Action,
    val isRecordingIcon: Boolean,
) {
    enum class Mode { Active, Inactive, Unavailable }

    sealed interface Action {
        data object None : Action
        data object OpenPendant : Action
        data class Ask(val toRecord: Boolean) : Action
    }

    companion object {
        fun of(hasPendant: Boolean, kind: PendantKind, status: PendantStatus, isSyncOn: Boolean): PendantTileState = when {
            !hasPendant || kind != PendantKind.Limitless -> PendantTileState(
                mode = Mode.Unavailable,
                label = "Pendant",
                subtitle = "No Limitless",
                action = Action.None,
                isRecordingIcon = false,
            )
            status.failure == CopyFailure.NotBonded -> PendantTileState(
                mode = Mode.Inactive,
                label = "Pendant",
                subtitle = "Pair again",
                action = Action.OpenPendant,
                isRecordingIcon = false,
            )
            !isSyncOn -> PendantTileState(
                mode = Mode.Inactive,
                label = "Pendant",
                subtitle = "Sync is off",
                action = Action.OpenPendant,
                isRecordingIcon = false,
            )
            status.link == PendantLink.BluetoothOff -> PendantTileState(
                mode = Mode.Inactive,
                label = "Pendant",
                subtitle = "Bluetooth off",
                action = Action.OpenPendant,
                isRecordingIcon = false,
            )
            !status.link.isUp -> PendantTileState(
                mode = Mode.Inactive,
                label = "Pendant",
                subtitle = "Not connected",
                action = Action.OpenPendant,
                isRecordingIcon = false,
            )
            else -> when (val recording = status.recording) {
                RecordingState.Recording -> PendantTileState(
                    mode = Mode.Active,
                    label = "Recording",
                    subtitle = "Tap to pause",
                    action = Action.Ask(toRecord = false),
                    isRecordingIcon = false, // Icon shows what tapping does (pause).
                )
                RecordingState.Paused -> PendantTileState(
                    mode = Mode.Inactive,
                    label = "Paused",
                    subtitle = "Tap to resume",
                    action = Action.Ask(toRecord = true),
                    isRecordingIcon = true, // Icon shows what tapping does (resume).
                )
                is RecordingState.Asked -> PendantTileState(
                    // Never pretend the requested change happened before the pendant confirms it.
                    mode = Mode.Unavailable,
                    label = "Waiting",
                    subtitle = if (recording.toRecord) "Resuming…" else "Pausing…",
                    action = Action.None,
                    isRecordingIcon = recording.toRecord,
                )
                is RecordingState.Failed -> PendantTileState(
                    mode = Mode.Inactive,
                    label = "Not confirmed",
                    subtitle = if (recording.toRecord) "Didn’t resume" else "Didn’t pause",
                    action = Action.OpenPendant,
                    isRecordingIcon = recording.toRecord,
                )
                RecordingState.Unknown -> PendantTileState(
                    mode = Mode.Inactive,
                    label = "Pendant",
                    subtitle = "Not confirmed",
                    action = Action.OpenPendant,
                    isRecordingIcon = true,
                )
            }
        }
    }
}
