package com.ericedouard.life.messaging

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import com.ericedouard.life.settings.FULL_DISK_ACCESS
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsView
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ComputerStepReturnTest {
    @get:Rule val rule = createComposeRule()

    private fun step(status: MacStep.Status) = MacStep(FULL_DISK_ACCESS, "Full Disk Access", section = "host", status = status, canOpen = false)

    private var status by mutableStateOf(MacStep.Status.Needed)
    private var isOffered by mutableStateOf(true)
    private var isReachable by mutableStateOf(true)
    private var isShown by mutableStateOf(true)
    private var refreshes = 0
    private var hold: CompletableDeferred<Unit>? = null

    private fun show() = rule.setContent {
        if (isShown) {
            RefreshOnceStepIsDone(
                "imessage", step(status).takeIf { isOffered },
                SettingsView(sections = emptyList(), settings = emptyList(), macSteps = listOf(step(status))), isReachable,
            ) {
                refreshes++
                hold?.await()
            }
        }
    }

    private fun assertRefreshes(expected: Int) = rule.runOnIdle { assertEquals(expected, refreshes) }

    @Test fun aDoneStepRefreshesTheWaitingNoticeOnce() {
        show()
        // His integrations can be read before his settings: the step is gone, and not yet done.
        rule.runOnIdle { isOffered = false }
        assertRefreshes(0)
        rule.runOnIdle { status = MacStep.Status.Done }
        assertRefreshes(1)
        rule.runOnIdle { isReachable = false }
        rule.runOnIdle { isReachable = true }
        assertRefreshes(1)
    }

    /** Cancelling the step leaves its status as it was; an unread one is not done either. */
    @Test fun anUnchangedOrUnreadStepRefreshesNothing() {
        show()
        for (other in listOf(MacStep.Status.Waiting, MacStep.Status.Broken, MacStep.Status.Needed)) {
            rule.runOnIdle { status = other }
            assertRefreshes(0)
        }
        rule.runOnIdle { status = MacStep.Status.Unknown; isOffered = false }
        assertRefreshes(0)
    }

    @Test fun aNoticeHeLeftRefreshesNothing() {
        show()
        rule.runOnIdle { isShown = false }
        rule.runOnIdle { status = MacStep.Status.Done; isOffered = false }
        rule.runOnIdle { isShown = true }
        assertRefreshes(0)
    }

    @Test fun aRefreshCutShortIsDueOnceLifeIsBack() {
        hold = CompletableDeferred()
        show()
        rule.runOnIdle { status = MacStep.Status.Done; isOffered = false }
        assertRefreshes(1)
        rule.runOnIdle { isReachable = false }
        rule.runOnIdle { hold = null; isReachable = true }
        assertRefreshes(2)
        rule.runOnIdle { isReachable = false }
        rule.runOnIdle { isReachable = true }
        assertRefreshes(2)
    }
}
