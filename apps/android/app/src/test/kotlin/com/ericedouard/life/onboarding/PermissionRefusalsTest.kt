package com.ericedouard.life.onboarding

import com.ericedouard.life.FakePreferences
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PermissionRefusalsTest {
    private val prefs = FakePreferences()
    private fun isForGood(isGranted: Boolean = false, isExplained: Boolean = false) =
        PermissionRefusals(prefs).isForGood("nearby", isGranted, isExplained)

    // Regression case: android-permission-closed-unanswered.
    @Test fun aQuestionClosedUnansweredIsAskedAgain() {
        repeat(2) { assertFalse(isForGood()) }
        assertFalse("refused once", isForGood(isExplained = true))
        assertFalse("then closed", isForGood(isExplained = true))
        assertTrue("refused twice", isForGood())
        assertTrue("and still, the app started again", isForGood())
        assertFalse("another permission", PermissionRefusals(prefs).isForGood("notifications", isGranted = false, isExplained = false))
    }

    @Test fun aRefusalFromBeforeCountsAndAllowingForgetsIt() {
        PermissionRefusals(prefs).asking("nearby", isExplained = true)
        assertTrue(isForGood())
        assertFalse(isForGood(isGranted = true))
        assertFalse("taken back, then closed", isForGood())
    }
}
