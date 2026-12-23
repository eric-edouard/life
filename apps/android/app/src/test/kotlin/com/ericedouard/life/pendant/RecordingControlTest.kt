package com.ericedouard.life.pendant

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `RecordingMachine` tests. */
class RecordingControlTest {
    private val t0 = 1_750_000_000_000L

    private fun recording() = RecordingControl().apply { reported(RecordingReport.Recording, t0, isAnswer = false) }

    @Test fun aPauseIsPendingUntilTheAnswerConfirmsIt() {
        val control = recording()
        assertTrue(control.ask(toRecord = false, t0))
        control.reported(RecordingReport.NotRecording, t0, isAnswer = false)
        assertEquals("a report nobody asked for confirms nothing", RecordingState.Asked(false, t0), control.state)
        control.reported(RecordingReport.NotRecording, t0 + 1, isAnswer = true)
        assertEquals(RecordingState.Paused(t0 + 1), control.state)
        assertFalse(control.hasStoppedByItself)
        assertFalse("already paused", control.ask(toRecord = false, t0 + 2))
    }

    @Test fun anUnconfirmedPauseFailsAndStaysFailed() {
        val control = recording().apply { ask(false, t0); failed(t0 + 10) }
        val failed = RecordingState.Failed(false, t0 + 10)
        assertEquals(failed, control.state)
        control.reported(RecordingReport.Recording, t0 + 20, isAnswer = false)
        assertEquals("it still records", failed, control.state)
        control.linkLost()
        control.reported(RecordingReport.Recording, t0 + 30, isAnswer = false)
        assertEquals("a new link doesn't meet his request", failed, control.state)
    }

    @Test fun aFailedRequestEndsOnlyWhenHeIsServed() {
        fun failed() = recording().apply { ask(false, t0); failed(t0 + 10) }
        failed().run {
            reported(RecordingReport.NotRecording, t0 + 20, isAnswer = false)
            assertEquals("it may be a silence", RecordingState.Failed(false, t0 + 10), state)
            paged(RecordingSign(false, t0 + 20))
            assertEquals(RecordingState.Paused(t0 + 20), state)
        }
        failed().run {
            assertTrue(ask(true, t0 + 20))
            assertEquals(RecordingState.Asked(true, t0 + 20), state)
        }
        failed().run {
            toggled()
            reported(RecordingReport.Recording, t0 + 21, isAnswer = false)
            assertEquals("he held its button", RecordingState.Recording(t0 + 21), state)
        }
    }

    @Test fun aLongPressIsReflected() {
        val control = recording().apply { toggled(); reported(RecordingReport.NotRecording, t0 + 1, isAnswer = false) }
        assertEquals(RecordingState.Paused(t0 + 1), control.state)
        assertFalse(control.hasStoppedByItself)
    }

    @Test fun aSilenceIsNeverAPause() {
        val control = recording()
        for (at in t0 + 5..t0 + 60 step 10) {
            control.reported(RecordingReport.NotRecording, at, isAnswer = false)
            assertEquals(RecordingState.Recording(at), control.state)
            control.reported(RecordingReport.Recording, at + 5, isAnswer = false)
        }
        assertFalse(control.hasStoppedByItself)
    }

    @Test fun idleNobodyAskedForIsSaidOnce() {
        val control = recording().apply { reported(RecordingReport.NotRecording, t0 + 1, isAnswer = false); paged(RecordingSign(false, t0 + 2)) }
        assertEquals(RecordingState.Paused(t0 + 1), control.state)
        assertTrue(control.hasStoppedByItself)
        control.reported(RecordingReport.NotRecording, t0 + 40, isAnswer = false)
        assertFalse(control.hasStoppedByItself)
    }

    @Test fun aFirstReportInASilenceWaitsForThePages() {
        fun quiet() = RecordingControl().apply { reported(RecordingReport.NotRecording, t0, isAnswer = false) }
        assertEquals(RecordingState.Unknown, quiet().state)
        assertEquals(RecordingState.Recording(t0), quiet().apply { paged(RecordingSign(true, t0 - 20)) }.state)
        assertEquals(RecordingState.Paused(t0), quiet().apply { paged(RecordingSign(false, t0 - 600)) }.state)
        assertEquals("a silent night leaves no page", RecordingState.Unknown, quiet().apply { paged(null) }.state)
    }

    @Test fun pagesThatSayNothingKeepTheModeFromBefore() {
        val quiet = recording().apply { linkLost(); reported(RecordingReport.NotRecording, t0 + 600, isAnswer = false) }
        assertEquals("he may have pressed it out of reach", RecordingState.Unknown, quiet.state)
        assertEquals(RecordingState.Recording(t0 + 600), quiet.apply { paged(null) }.state)
        val paused = recording().apply {
            ask(false, t0 + 1); reported(RecordingReport.NotRecording, t0 + 2, isAnswer = true)
            linkLost(); linkLost()
            reported(RecordingReport.NotRecording, t0 + 600, isAnswer = false); paged(null)
        }
        assertEquals("over two links", RecordingState.Paused(t0 + 600), paused.state)
    }

    @Test fun oldPagesNeverOverrideANewerSign() {
        val control = recording().apply { reported(RecordingReport.NotRecording, t0 + 5, isAnswer = false); paged(RecordingSign(false, t0 - 3_600_000)) }
        assertEquals(RecordingState.Recording(t0 + 5), control.state)
    }

    @Test fun listeningIsRecordingAndWhatIsNotKnownIsNothing() {
        val control = RecordingControl().apply { ask(true, t0); reported(RecordingReport.Listening, t0 + 1, isAnswer = true) }
        assertEquals(RecordingState.Recording(t0 + 1), control.state)
        control.reported(RecordingReport.of(9), t0 + 2, isAnswer = false)
        assertEquals(RecordingState.Unknown, control.state)
    }
}
