package com.ericedouard.life.pictures

import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import com.ericedouard.life.Store
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.settings.privacy.BackupKeys
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import org.junit.Test

class OfflineBackupPictures : Pictures() {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @Test fun recovery() = withSavedKey {
        val online = AtomicBoolean(false)
        fun computer(): MadeUpLife {
            online.set(false)
            return MadeUpLife(onTool = { tool, _ ->
                if (tool == "read_settings" && !online.get()) "Computer unavailable" to true else null
            })
        }
        at("offline-settings", "Settings", "Local recovery when the computer is unavailable.", "", life = ::computer) {
            see(ROW)
            seeNoKey()
        }
        at("offline-backup", "Backup", "Retry under a saved key.", "backup", life = ::computer) {
            see("Try again")
            see(ROW)
            seeNoKey()
        }
        at("reconnected-backup", "Backup", "One saved key, where it was before reconnecting.", "backup", Light, LargeText, life = ::computer) {
            see("Try again")
            val top = topOf(ROW)
            online.set(true)
            tap("Try again")
            see("Stopped working")
            seeKeyRowAt(top)
        }
    }

    /** The connection drops after a good read, then comes back, with no tap: the thread's own reads find out. */
    @Test fun lostAfterARead() = withSavedKey {
        val away = AtomicBoolean(false)
        val tools = CopyOnWriteArrayList<String>()
        fun computer(): MadeUpLife {
            away.set(false)
            return MadeUpLife(isAway = away::get, onTool = { tool, _ -> tools += tool; null })
        }
        fun Walk.lose(): Int {
            see("Stopped working")
            val top = topOf(ROW)
            away.set(true)
            see(LAST_KNOWN, within = NOTICED_MILLIS)
            seeKeyRowAt(top)
            return top
        }
        at("last-known-backup", "Backup", "Last known, under a saved key that did not move.", "backup", Light, LargeText, life = ::computer) { lose() }
        at("returned-backup", "Backup", "Back in reach: the saved key never moved.", "backup", life = ::computer) {
            val top = lose()
            away.set(false)
            waitFor("the computer, back", within = NOTICED_MILLIS) { !has(LAST_KNOWN) }
            see("Stopped working")
            seeKeyRowAt(top)
        }
        check("change_setting" !in tools) { "coming back changed a setting" }
    }

    private fun Walk.seeKeyRowAt(top: Int) {
        val now = topOf(ROW)
        check(abs(now - top) <= 1) { "“$ROW” moved from $top to $now" }
        check(UiDevice.getInstance(instrumentation).findObjects(By.textContains(ROW)).size == 1) { "“$ROW” shows more than once" }
        seeNoKey()
    }

    /** Anywhere in what is on screen: `seeNo` only finds words that stand alone. */
    private fun Walk.seeNoKey() = check(!has(SAMPLE)) { "the key is on screen" }

    private fun withSavedKey(pictures: () -> Unit) {
        val context = instrumentation.targetContext
        val keys = Store.of(context).backupKeys
        check(keys.list().isEmpty())
        try {
            check(keys.keep(SAMPLE, "Cloud Drive"))
            pictures()
        } finally {
            context.getSharedPreferences("life", Context.MODE_PRIVATE).edit()
                .remove(BackupKeys.META_KEY).remove("backupKeys.val." + BackupKeys.idOf(SAMPLE)).commit()
        }
    }

    private companion object {
        const val SAMPLE = "synthetic-offline-sample"
        const val ROW = "Show backup key"
        const val LAST_KNOWN = "Last known, from before"
        /** The thread's reads are half a minute apart. */
        const val NOTICED_MILLIS = 90_000L
    }
}
