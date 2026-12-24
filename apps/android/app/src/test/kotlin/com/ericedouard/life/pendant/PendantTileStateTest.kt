package com.ericedouard.life.pendant

import com.ericedouard.life.pendant.PendantTileState.Action
import com.ericedouard.life.pendant.PendantTileState.Mode
import org.junit.Assert.assertEquals
import org.junit.Test

class PendantTileStateTest {
    private val up = PendantStatus(syncing = true, link = PendantLink.Held)

    @Test fun unavailableWithoutLimitlessPendant() {
        assertEquals(
            PendantTileState(Mode.Unavailable, "Pendant", "No Limitless", Action.None, isRecordingIcon = false),
            PendantTileState.of(hasPendant = false, PendantKind.Limitless, up, isSyncOn = true),
        )
        assertEquals(
            PendantTileState(Mode.Unavailable, "Pendant", "No Limitless", Action.None, isRecordingIcon = false),
            PendantTileState.of(hasPendant = true, PendantKind.Omi, up, isSyncOn = true),
        )
    }

    @Test fun showsPairAgainWhenBondIsGone() {
        val unbonded = up.copy(link = PendantLink.Away, failure = CopyFailure.NotBonded)
        assertEquals(
            PendantTileState(Mode.Inactive, "Pendant", "Pair again", Action.OpenPendant, isRecordingIcon = false),
            PendantTileState.of(hasPendant = true, PendantKind.Limitless, unbonded, isSyncOn = true),
        )
    }

    @Test fun showsConfirmedRecordingAndPausedStates() {
        val recording = PendantTileState.of(true, PendantKind.Limitless, up.copy(recording = RecordingState.Recording), isSyncOn = true)
        assertEquals(Mode.Active, recording.mode)
        assertEquals("Recording", recording.label)
        assertEquals("Tap to pause", recording.subtitle)
        assertEquals(Action.Ask(toRecord = false), recording.action)

        val paused = PendantTileState.of(true, PendantKind.Limitless, up.copy(recording = RecordingState.Paused), isSyncOn = true)
        assertEquals(Mode.Inactive, paused.mode)
        assertEquals("Paused", paused.label)
        assertEquals("Tap to resume", paused.subtitle)
        assertEquals(Action.Ask(toRecord = true), paused.action)
    }

    @Test fun pendingRequestNeverShowsLastWishAsConfirmedState() {
        val pausing = PendantTileState.of(true, PendantKind.Limitless, up.copy(recording = RecordingState.Asked(toRecord = false)), isSyncOn = true)
        assertEquals(Mode.Unavailable, pausing.mode)
        assertEquals("Waiting", pausing.label)
        assertEquals("Pausing…", pausing.subtitle)
        assertEquals(Action.None, pausing.action)

        val resuming = PendantTileState.of(true, PendantKind.Limitless, up.copy(recording = RecordingState.Asked(toRecord = true)), isSyncOn = true)
        assertEquals(Mode.Unavailable, resuming.mode)
        assertEquals("Waiting", resuming.label)
        assertEquals("Resuming…", resuming.subtitle)
        assertEquals(Action.None, resuming.action)
    }

    @Test fun unknownAndFailedOpenPendantInsteadOfGuessing() {
        val unknown = PendantTileState.of(true, PendantKind.Limitless, up.copy(recording = RecordingState.Unknown), isSyncOn = true)
        assertEquals(Mode.Inactive, unknown.mode)
        assertEquals("Not confirmed", unknown.subtitle)
        assertEquals(Action.OpenPendant, unknown.action)

        val failedPause = PendantTileState.of(true, PendantKind.Limitless, up.copy(recording = RecordingState.Failed(toRecord = false)), isSyncOn = true)
        assertEquals(Mode.Inactive, failedPause.mode)
        assertEquals("Not confirmed", failedPause.label)
        assertEquals("Didn’t pause", failedPause.subtitle)
        assertEquals(Action.OpenPendant, failedPause.action)
    }
}
