package com.ericedouard.life.settings.phone

import android.provider.Settings
import com.ericedouard.life.pendant.PendantState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PhonePermissionTest {
    // Regression case: android-full-screen-alarm-refusal-unseen.
    @Test fun fullScreenAlarmsAreListedOnlyWhereAndroidCanRefuseThem() {
        assertTrue(PhonePermission.FullScreenAlarms in PhonePermission.asked(PendantState.None, sdk = 34))
        assertFalse(PhonePermission.FullScreenAlarms in PhonePermission.asked(PendantState.None, sdk = 33))
        assertTrue(PhonePermission.Alarms in PhonePermission.asked(PendantState.None, sdk = 33))
    }

    @Test fun eachAlarmSwitchOpensItsOwnPageAndNoOtherDoes() {
        val pages = PhonePermission.entries.associateWith { it.settingsIntent("com.example.life") }
        assertEquals(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pages[PhonePermission.FullScreenAlarms]?.action)
        assertEquals("package:com.example.life", pages[PhonePermission.FullScreenAlarms]?.dataString)
        assertEquals(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pages[PhonePermission.Alarms]?.action)
        (PhonePermission.entries - PhonePermission.Alarms - PhonePermission.FullScreenAlarms).forEach { assertNull(it.name, pages[it]) }
    }
}
