package com.ericedouard.life

import org.junit.Assert.assertEquals
import org.junit.Test

class SyncSettingTest {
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
