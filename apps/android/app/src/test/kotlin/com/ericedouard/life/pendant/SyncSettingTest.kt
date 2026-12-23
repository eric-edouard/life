package com.ericedouard.life.pendant

import org.junit.Assert.assertEquals
import org.junit.Test

class SyncSettingTest {
    // Regression case: android-sync-resume-without-echo.
    @Test fun serverFollowDoesNotEchoButDeniedPermissionStillNotifiesLife() {
        assertEquals(false, SyncSetting.shouldNotifyLife(notifyLife = false))
        assertEquals(false, SyncSetting.shouldNotifyLife(notifyLife = false, permissionRefused = false))
        assertEquals(true, SyncSetting.shouldNotifyLife(notifyLife = false, permissionRefused = true))
        assertEquals(true, SyncSetting.shouldNotifyLife(notifyLife = true))
        assertEquals(true, SyncSetting.shouldNotifyLife(notifyLife = true, permissionRefused = true))
    }

    // android-sync-setting: every first-run, kept, local and server combination.
    @Test fun reconcileSyncSetting() {
        for (kept in listOf(false, true)) for (local in listOf(false, true)) {
            for (remote in listOf(null, false, true)) {
                val expected = when {
                    !kept && local && remote != true -> SyncSetting(syncOnForLife = true)
                    remote != null && remote != local -> SyncSetting(syncHere = remote)
                    else -> SyncSetting()
                }
                assertEquals("kept=$kept local=$local remote=$remote", expected, SyncSetting.of(kept, local, remote))
            }
        }
    }
}
