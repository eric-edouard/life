package com.ericedouard.life.pictures

import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import com.ericedouard.life.Store
import com.ericedouard.life.settings.privacy.BackupKeys
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Test

class OfflineBackupPictures : Pictures() {
    @Test fun recovery() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val prefs = context.getSharedPreferences("life", Context.MODE_PRIVATE)
        val keys = Store.of(context).backupKeys
        val sample = "synthetic-offline-sample"
        val online = AtomicBoolean(false)
        fun computer() = MadeUpLife(onTool = { tool, _ ->
            if (tool == "read_settings" && !online.get()) "Computer unavailable" to true else null
        })
        check(keys.list().isEmpty())
        try {
            check(keys.keep(sample, "Cloud Drive"))
            at("offline-settings", "Settings", "Local recovery when the computer is unavailable.", "", life = ::computer) {
                see("Show backup key")
                seeNo(sample)
            }
            at("offline-backup", "Backup", "Retry alongside a saved key.", "backup", life = ::computer) {
                see("Try again")
                see("Show backup key")
                seeNo(sample)
            }
            at("reconnected-backup", "Backup", "One saved key after reconnecting.", "backup", life = ::computer) {
                see("Try again")
                online.set(true)
                tap("Try again")
                see("Recordings stay on this phone")
                see("Show backup key")
                check(UiDevice.getInstance(instrumentation).findObjects(By.textContains("Show backup key")).size == 1)
                seeNo(sample)
            }
        } finally {
            prefs.edit().remove(BackupKeys.META_KEY).remove("backupKeys.val." + BackupKeys.idOf(sample)).commit()
        }
    }
}
