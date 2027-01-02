package com.ericedouard.life.pictures

import android.content.Context
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import com.ericedouard.life.App
import com.ericedouard.life.CONNECTION
import com.ericedouard.life.MainActivity
import com.ericedouard.life.Store
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.settings.privacy.BackupKeys
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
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
            missAgain()
            seeKeyRowAt(top)
            return top
        }
        at("last-known-backup", "Backup", "Last known, under a saved key that did not move.", "backup", Light, LargeText, life = ::computer) { lose() }
        at("returned-backup", "Backup", "Back in reach: the saved key never moved, and Back online sits clear of it.", "backup", Light, LargeText, life = ::computer) {
            val top = lose()
            away.set(false)
            waitFor("the computer, back", within = NOTICED_MILLIS) { !has(LAST_KNOWN) }
            see("Stopped working")
            seeKeyRowAt(top)
            see(BACK_ONLINE)
            seeClearOf(ROW, BACK_ONLINE)
            seeClearOf(BACK_ONLINE, ASK)
        }
        // A revealed key is not pictured: he goes back, where the toast held off Backup stands.
        at("lost-while-revealed", "Settings", "Off Backup, the toast says the computer isn’t answering.", "backup", LargeText, life = ::computer) {
            see("Stopped working")
            withScreenLock {
                tapRow(ROW)
                enterPin()
                val top = topOf(SAMPLE)
                away.set(true)
                readThread()
                see(LAST_KNOWN)
                missAgain()
                check(abs(topOf(SAMPLE) - top) <= 1) { "the key moved" }
                seeIcon("Copy backup key")
                tapIcon("Back")
                see(TOAST)
                seeNoKey()
            }
        }
        check("change_setting" !in tools) { "coming back changed a setting" }
    }

    /** The second miss in a row, when the toast about it stands for the app: here it is not drawn over the key. */
    private fun Walk.missAgain() {
        readThread()
        waitFor("the toast of the second missed read") {
            var stands = false
            instrumentation.runOnMainSync { stands = app().let { it.thread.outOfReachSince != null && it.toasts.stack.stands(CONNECTION) } }
            stands
        }
        staysUnsaid(TOAST)
    }

    /** One read of his thread, from its start to its end, without waiting for the next one due. */
    private fun readThread() = runBlocking(Dispatchers.Main) { check(!app().thread.refresh()) { "the computer answered" } }

    /** Paused counts: Android's prompt for the PIN may still be closing over it. */
    private fun app(): App = listOf(Stage.RESUMED, Stage.PAUSED).flatMap { ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(it) }
        .filterIsInstance<MainActivity>().first().let { ViewModelProvider(it)[App::class.java] }

    private fun Walk.seeKeyRowAt(top: Int) {
        val now = topOf(ROW)
        check(abs(now - top) <= 1) { "“$ROW” moved from $top to $now" }
        check(UiDevice.getInstance(instrumentation).findObjects(By.textContains(ROW)).size == 1) { "“$ROW” shows more than once" }
        seeNoKey()
    }

    private fun seeClearOf(upper: String, lower: String) {
        val device = UiDevice.getInstance(instrumentation)
        val upperBounds = checkNotNull(device.findObject(By.textContains(upper))) { "“$upper” is not on screen" }.visibleBounds
        val lowerBounds = checkNotNull(device.findObject(By.textContains(lower))) { "“$lower” is not on screen" }.visibleBounds
        check(lowerBounds.top >= upperBounds.bottom) {
            "“$lower” (${lowerBounds.top}..${lowerBounds.bottom}) overlaps “$upper” (${upperBounds.top}..${upperBounds.bottom})"
        }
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
        const val BACK_ONLINE = "Back online"
        const val ASK = "Ask for any change"
        /** What only the toast offers. */
        const val TOAST = "I see a code"
        /** The thread's reads are half a minute apart. */
        const val NOTICED_MILLIS = 90_000L
    }
}
