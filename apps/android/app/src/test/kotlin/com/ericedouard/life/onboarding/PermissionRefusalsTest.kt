package com.ericedouard.life.onboarding

import com.ericedouard.life.maclink.PermissionRefusals

import com.ericedouard.life.FakePreferences
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PermissionRefusalsTest {
    private val prefs = FakePreferences()
    private fun isForGood(isGranted: Boolean = false, isExplained: Boolean = false) =
        PermissionRefusals(prefs).isForGood("nearby", isGranted, isExplained)

    @Test fun notificationRetryEndsOnlyWhenAndroidAnswers() {
        val refusals = PermissionRefusals(prefs)
        val alerts = "android.permission.POST_NOTIFICATIONS"
        assertFalse(refusals.isForGood(alerts, isGranted = false, isExplained = true))
        assertTrue(refusals.wasRefused(alerts))
        val first = refusals.revision.value
        refusals.asking(alerts, isExplained = true)
        assertTrue(refusals.revision.value == first)
        assertTrue(refusals.isForGood(alerts, isGranted = false, isExplained = false))
        assertTrue(refusals.revision.value > first)
        assertTrue(refusals.wasRefused(alerts))
        assertFalse(refusals.isForGood(alerts, isGranted = true, isExplained = false))
        assertFalse(refusals.wasRefused(alerts))
    }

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
