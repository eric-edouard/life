package com.ericedouard.life.toasts

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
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
}
