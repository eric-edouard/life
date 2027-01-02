package com.ericedouard.life.toasts

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import com.ericedouard.life.dictation.DICTATION_BAR_ROOM
import com.ericedouard.life.toastHostModifier
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ToastHostTest {
    @get:Rule val rule = createComposeRule()

    private fun says(words: String) = rule.onNodeWithText(words, useUnmergedTree = true)

    /** Backup says the lost connection itself: that toast alone stays off its page, and is back on the next one. */
    @Test fun whatThePageSaysItselfIsNotDrawnOverIt() {
        val toasts = Toasts()
        var said by mutableStateOf<String?>("connection")
        rule.setContent { ToastHost(toasts, saidOnPage = said) }
        rule.runOnIdle {
            toasts.stand(Toast("Out of reach"), "connection")
            toasts.stand(Toast("Adding"), "file")
        }
        says("Adding").assertExists()
        says("Out of reach").assertDoesNotExist()
        rule.runOnIdle { said = null }
        says("Out of reach").assertExists()
        rule.runOnIdle { said = "connection" }
        says("Out of reach").assertDoesNotExist()
        // News about it is no standing toast.
        rule.runOnIdle { toasts.post(Toast("Back online"), "connection") }
        says("Back online").assertExists()
    }

    /** Put away, it stays away after the page that says it. */
    @Test fun putAwayItStaysAwayAfterThatPage() {
        val toasts = Toasts()
        var said by mutableStateOf<String?>(null)
        rule.setContent { ToastHost(toasts, saidOnPage = said) }
        rule.runOnIdle { toasts.stand(Toast("Out of reach"), "connection") }
        rule.runOnIdle { toasts.dismiss("connection"); said = "connection" }
        rule.runOnIdle { toasts.stand(Toast("Out of reach"), "connection"); said = null }
        says("Out of reach").assertDoesNotExist()
    }

    /** On Backup, transient "Back online" and standing update toasts dock above the foot: clear of the top key row, clear of the foot bar, never moving rows or silencing warnings. */
    @Test fun bottomDockedToastClearsTopKeyRowAndFootBarWithoutMovingRows() {
        val toasts = Toasts()
        var said by mutableStateOf<String?>("connection")
        var atBottom by mutableStateOf(true)
        var dictationShown by mutableStateOf(false)
        rule.setContent {
            Box(Modifier.size(360.dp, 640.dp)) {
                Box(Modifier.align(Alignment.TopStart).fillMaxWidth().padding(top = 64.dp).height(64.dp)) {
                    BasicText("Show backup key")
                }
                Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(72.dp)) {
                    BasicText("Ask for any change")
                }
                ToastHost(
                    toasts,
                    toastHostModifier(atBottom = atBottom, footRoom = 72.dp, dictationShown = dictationShown),
                    saidOnPage = said,
                    atBottom = atBottom,
                )
            }
        }
        val keyBounds = says("Show backup key").getUnclippedBoundsInRoot()
        val footBounds = says("Ask for any change").getUnclippedBoundsInRoot()

        // 1. Outage on Backup: standing connection toast is held off the page; key row stays still.
        rule.runOnIdle { toasts.stand(Toast("Your computer isn’t answering"), "connection") }
        says("Your computer isn’t answering").assertDoesNotExist()
        assertEquals(keyBounds, says("Show backup key").getUnclippedBoundsInRoot())

        // 2. Return on Backup: transient "Back online" shows above the foot, clear of both the key row and the foot bar.
        rule.runOnIdle {
            said = null
            toasts.post(Toast("Back online", tone = Toast.Tone.Done), "connection")
        }
        val backBounds = says("Back online").getUnclippedBoundsInRoot()
        assertTrue("Back online ($backBounds) overlapped key row ($keyBounds)", backBounds.top >= keyBounds.bottom)
        assertTrue("Back online ($backBounds) overlapped foot bar ($footBounds)", backBounds.bottom <= footBounds.top)
        assertEquals(keyBounds, says("Show backup key").getUnclippedBoundsInRoot())

        // 3. Standing update progress toast while reachable: still visible and clear of the key row.
        rule.runOnIdle {
            toasts.stand(Toast("Updating your computer, 45%", action = Toast.Action("Open") {}), "connection")
        }
        val updatingBounds = says("Updating your computer, 45%").getUnclippedBoundsInRoot()
        assertTrue("Updating toast ($updatingBounds) overlapped key row ($keyBounds)", updatingBounds.top >= keyBounds.bottom)
        assertTrue("Updating toast ($updatingBounds) overlapped foot bar ($footBounds)", updatingBounds.bottom <= footBounds.top)
        assertEquals(keyBounds, says("Show backup key").getUnclippedBoundsInRoot())

        // 4. Essential standing update failure warning: never silenced, clear of key row and foot bar.
        rule.runOnIdle {
            toasts.withdraw("connection")
            toasts.stand(Toast("The update stopped", action = Toast.Action("Open") {}, tone = Toast.Tone.Problem), "update_failure")
        }
        val failureBounds = says("The update stopped").getUnclippedBoundsInRoot()
        assertTrue("Update failure ($failureBounds) overlapped key row ($keyBounds)", failureBounds.top >= keyBounds.bottom)
        assertTrue("Update failure ($failureBounds) overlapped foot bar ($footBounds)", failureBounds.bottom <= footBounds.top)
        assertEquals(keyBounds, says("Show backup key").getUnclippedBoundsInRoot())

        // 5. Active dictation bar lifts the bottom-docked toast by DICTATION_BAR_ROOM.
        rule.runOnIdle { dictationShown = true }
        val liftedBounds = says("The update stopped").getUnclippedBoundsInRoot()
        assertEquals(DICTATION_BAR_ROOM.value, (failureBounds.bottom - liftedBounds.bottom).value, 1f)
        assertTrue("Lifted toast ($liftedBounds) overlapped key row ($keyBounds)", liftedBounds.top >= keyBounds.bottom)

        // 6. Leaving Backup restores top placement.
        rule.runOnIdle {
            dictationShown = false
            atBottom = false
        }
        val topBounds = says("The update stopped").getUnclippedBoundsInRoot()
        assertTrue("Leaving Backup did not restore top placement ($topBounds)", topBounds.top < failureBounds.top)
    }
}
