package com.ericedouard.life.shell

import com.ericedouard.life.pendant.CopyFailure
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.RecordingState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShortcutsTest {
    private val up = PendantStatus(syncing = true, link = PendantLink.Held)

    @Test fun omitsPendantShortcutsWhenNotPaired() {
        val plan = Shortcuts.plan(hasPendant = false, PendantKind.Omi, PendantStatus(), isSyncOn = false)
        assertEquals(listOf("ask"), plan.map { it.id })
        assertFalse(plan.any { it.kind == ShortcutPlan.Kind.Pendant })
    }

    @Test fun pairAgainReplacesSyncWhenBondIsGone() {
        val unbonded = up.copy(link = PendantLink.Away, failure = CopyFailure.NotBonded, recording = RecordingState.Recording)
        val plan = Shortcuts.plan(hasPendant = true, PendantKind.Limitless, unbonded, isSyncOn = true)
        assertEquals(listOf("ask", "pair-again", "pendant"), plan.map { it.id })
        assertEquals("Pair again", plan.first { it.id == "pair-again" }.label)
        assertFalse(plan.any { it.kind == ShortcutPlan.Kind.Sync })
        assertFalse(plan.any { it.kind == ShortcutPlan.Kind.Pause || it.kind == ShortcutPlan.Kind.Resume })
    }

    @Test fun offersPauseOrResumeOnlyForConnectedConfirmedLimitless() {
        val recording = Shortcuts.plan(true, PendantKind.Limitless, up.copy(recording = RecordingState.Recording), isSyncOn = true)
        assertEquals(listOf("ask", "sync", "pause", "pendant"), recording.map { it.id })

        val paused = Shortcuts.plan(true, PendantKind.Limitless, up.copy(recording = RecordingState.Paused), isSyncOn = true)
        assertEquals(listOf("ask", "sync", "resume", "pendant"), paused.map { it.id })

        val asked = Shortcuts.plan(true, PendantKind.Limitless, up.copy(recording = RecordingState.Asked(false)), isSyncOn = true)
        assertEquals(listOf("ask", "sync", "pendant"), asked.map { it.id })

        val omi = Shortcuts.plan(true, PendantKind.Omi, up.copy(recording = RecordingState.Recording), isSyncOn = true)
        assertEquals(listOf("ask", "sync", "pendant"), omi.map { it.id })

        val away = Shortcuts.plan(true, PendantKind.Limitless, PendantStatus(link = PendantLink.Away, recording = RecordingState.Recording), isSyncOn = true)
        assertEquals(listOf("ask", "sync", "pendant"), away.map { it.id })
    }

    @Test fun keepsAtMostFourShortcutsAndHonestWords() {
        val plan = Shortcuts.plan(true, PendantKind.Limitless, up.copy(recording = RecordingState.Recording), isSyncOn = true)
        assertTrue(plan.size <= 4)
        assertEquals("Pausing… waiting for your pendant", recordingShortcutWords(toRecord = false, canAsk = true))
        assertEquals("Resuming… waiting for your pendant", recordingShortcutWords(toRecord = true, canAsk = true))
        assertEquals("Your pendant isn’t connected", recordingShortcutWords(toRecord = false, canAsk = false))
    }

    @Test fun staleRecordingShortcutRefusesUnconfirmedOrWrongStates() {
        assertTrue(Shortcuts.canRunRecordingShortcut(toRecord = false, true, PendantKind.Limitless, up.copy(recording = RecordingState.Recording), isSyncOn = true))
        assertFalse(Shortcuts.canRunRecordingShortcut(toRecord = true, true, PendantKind.Limitless, up.copy(recording = RecordingState.Recording), isSyncOn = true))

        assertTrue(Shortcuts.canRunRecordingShortcut(toRecord = true, true, PendantKind.Limitless, up.copy(recording = RecordingState.Paused), isSyncOn = true))
        assertFalse(Shortcuts.canRunRecordingShortcut(toRecord = false, true, PendantKind.Limitless, up.copy(recording = RecordingState.Paused), isSyncOn = true))

        val blockedStates = listOf(
            RecordingState.Unknown,
            RecordingState.Asked(toRecord = false),
            RecordingState.Asked(toRecord = true),
            RecordingState.Failed(toRecord = false),
            RecordingState.Failed(toRecord = true),
        )
        for (state in blockedStates) {
            assertFalse("pause must be rejected for $state", Shortcuts.canRunRecordingShortcut(false, true, PendantKind.Limitless, up.copy(recording = state), true))
            assertFalse("resume must be rejected for $state", Shortcuts.canRunRecordingShortcut(true, true, PendantKind.Limitless, up.copy(recording = state), true))
        }
        assertFalse(Shortcuts.canRunRecordingShortcut(false, true, PendantKind.Limitless, up.copy(link = PendantLink.Away, failure = CopyFailure.NotBonded, recording = RecordingState.Recording), true))
        assertFalse(Shortcuts.canRunRecordingShortcut(false, true, PendantKind.Omi, up.copy(recording = RecordingState.Recording), true))
    }
}
