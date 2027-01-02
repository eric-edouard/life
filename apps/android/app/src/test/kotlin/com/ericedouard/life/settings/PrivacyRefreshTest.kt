package com.ericedouard.life.settings

import com.ericedouard.life.settings.hub.rememberPrivacyFreshness

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PrivacyRefreshTest {
    @get:Rule val rule = createComposeRule()

    @Test fun onlyThisForegroundConnectionCanRevealActivity() {
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry(this)
        }
        var offline by mutableStateOf(false)
        var attempt by mutableStateOf(0)
        var pairing by mutableStateOf("first")
        var fresh = false
        val replies = mutableListOf<CompletableDeferred<Boolean>>()
        rule.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                key(pairing) {
                    val live = rememberPrivacyFreshness(offline, attempt) {
                        !offline && CompletableDeferred<Boolean>().also { replies.add(it) }.await()
                    }
                    SideEffect { fresh = live }
                }
            }
        }
        rule.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.STARTED }
        rule.runOnIdle { replies.single().complete(true) }
        rule.runOnIdle {
            assertTrue(fresh)
            offline = true
        }
        rule.runOnIdle {
            assertFalse(fresh)
            assertEquals(1, replies.size)
            offline = false
        }
        rule.runOnIdle {
            assertEquals(2, replies.size)
            attempt++
        }
        rule.runOnIdle { replies[1].complete(true) }
        rule.runOnIdle {
            assertFalse(fresh)
            replies[2].complete(true)
        }
        rule.runOnIdle {
            assertTrue(fresh)
            owner.lifecycle.currentState = Lifecycle.State.CREATED
        }
        rule.runOnIdle {
            assertFalse(fresh)
            offline = true
        }
        rule.runOnIdle { offline = false }
        rule.runOnIdle {
            assertEquals(3, replies.size)
            owner.lifecycle.currentState = Lifecycle.State.STARTED
        }
        rule.runOnIdle {
            assertEquals(4, replies.size)
            pairing = "second"
        }
        rule.runOnIdle { replies[3].complete(true) }
        rule.runOnIdle {
            assertFalse(fresh)
            replies[4].complete(true)
        }
        rule.runOnIdle { assertTrue(fresh) }
    }
}
