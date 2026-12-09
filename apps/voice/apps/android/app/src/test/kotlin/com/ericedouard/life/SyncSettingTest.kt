package com.ericedouard.life

import org.junit.Assert.assertEquals
import org.junit.Test

class SyncSettingTest {
    // Regression case: android-sync-resume-without-echo.
    @Test fun serverChangesOnResumeDoNotAskForWriteBack() {
        val stopped = SyncSetting.of(isKept = true, isOn = true, lifeOn = false)
        assertEquals(SyncSetting(syncHere = false), stopped)
        val started = SyncSetting.of(isKept = true, isOn = false, lifeOn = true)
        assertEquals(SyncSetting(syncHere = true), started)
        assertEquals(SyncSetting(), SyncSetting.of(isKept = true, isOn = true, lifeOn = true))
    }

    // android-sync-setting: every first-run, kept, local and server combination.
    @Test fun reconcileSyncSetting() {
        for (kept in listOf(false, true)) for (local in listOf(false, true)) {
            for (remote in listOf(null, false, true)) {
                val expected = when {
                    !kept && local && remote != true -> SyncSetting(tellLife = true)
                    remote != null && remote != local -> SyncSetting(syncHere = remote)
                    else -> SyncSetting()
                }
                assertEquals("kept=$kept local=$local remote=$remote", expected, SyncSetting.of(kept, local, remote))
            }
        }
    }
}
