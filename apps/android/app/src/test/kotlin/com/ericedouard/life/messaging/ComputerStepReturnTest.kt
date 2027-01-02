package com.ericedouard.life.messaging

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import com.ericedouard.life.settings.FULL_DISK_ACCESS
import com.ericedouard.life.settings.Integration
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

    private fun step(id: String, status: MacStep.Status) = MacStep(id, id, section = "host", status = status, canOpen = false)

    private var id = FULL_DISK_ACCESS
    private var isListed by mutableStateOf(true)
    private var isRead by mutableStateOf(true)
    private var status by mutableStateOf(MacStep.Status.Needed)
    private var isOffered by mutableStateOf(true)
    private var isReachable by mutableStateOf(true)
    private var isShown by mutableStateOf(true)
    private var refreshes = 0
    private var hold: CompletableDeferred<Unit>? = null

    private fun show() = rule.setContent {
        if (isShown) {
            RefreshOnceStepIsDone(
                "imessage", step(id, status).takeIf { isOffered },
                SettingsView(sections = emptyList(), settings = emptyList(), macSteps = listOf(step(id, status)).filter { isListed }).takeIf { isRead },
                isReachable,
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

    /** The computer drops a network's step once its keys are in. */
    @Test fun aNetworkStepThatIsGoneRefreshesOnce() {
        id = "network:line"
        show()
        assertRefreshes(0)
        rule.runOnIdle { isListed = false; isOffered = false }
        assertRefreshes(1)
        rule.runOnIdle { isReachable = false }
        rule.runOnIdle { isReachable = true }
        assertRefreshes(1)
    }

    @Test fun aNetworkStepThatReadsDoneRefreshesOnce() {
        id = "network:line"
        show()
        rule.runOnIdle { status = MacStep.Status.Done; isOffered = false }
        assertRefreshes(1)
    }

    /** What he can do next comes with the refresh: Set up gives way to Reconnect, which waits for his tap. */
    @Test fun aNetworkWhoseKeysAreInOffersReconnect() {
        val line = ListedNetwork("line", "LINE", state = "signed_out")
        val needsKeys = Integration(id = "network:line", name = "LINE", group = "messaging", setup = Integration.Setup.NeedsKeys)
        fun view(vararg steps: MacStep) = SettingsView(sections = emptyList(), settings = emptyList(), macSteps = steps.toList())
        var integrations by mutableStateOf(listOf(needsKeys))
        var settings by mutableStateOf(view(step("network:line", MacStep.Status.Needed)))
        fun action() = line.reconnectAction(integrations, null, settings)
        rule.setContent {
            RefreshOnceStepIsDone("line", (action() as? NetworkAction.ComputerStep)?.step, settings, isReachable = true) {
                refreshes++
                integrations = listOf(needsKeys.copy(setup = null, canReconnectFromPhone = true))
            }
        }
        rule.runOnIdle { assertEquals("network:line", (action() as? NetworkAction.ComputerStep)?.step?.id) }
        rule.runOnIdle { settings = view() }
        assertRefreshes(1)
        rule.runOnIdle { assertEquals(NetworkAction.Reconnect("line", "LINE"), action()) }
    }

    /** Declining or cancelling the step leaves its status as it was; an unread one is not done either. */
    @Test fun anUnchangedOrUnreadStepRefreshesNothing() = assertNothingUnfinishedRefreshes()

    @Test fun anUnchangedOrUnreadNetworkStepRefreshesNothing() {
        id = "network:line"
        assertNothingUnfinishedRefreshes()
    }

    private fun assertNothingUnfinishedRefreshes() {
        show()
        for (other in listOf(MacStep.Status.Waiting, MacStep.Status.Broken, MacStep.Status.Needed)) {
            rule.runOnIdle { status = other }
            assertRefreshes(0)
        }
        rule.runOnIdle { status = MacStep.Status.Unknown; isOffered = false }
        assertRefreshes(0)
        rule.runOnIdle { isRead = false }
        assertRefreshes(0)
    }

    /** Only a network's step is done when gone: a permission's may be missing because this computer has none. */
    @Test fun aMissingPermissionStepRefreshesNothing() {
        show()
        assertRefreshes(0)
        rule.runOnIdle { isListed = false; isOffered = false }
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
