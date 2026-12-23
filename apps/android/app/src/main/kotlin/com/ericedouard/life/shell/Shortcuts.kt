package com.ericedouard.life.shell

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.os.Bundle
import android.widget.Toast
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.Store
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.SyncService

/** What the app's icon offers when held (the iPhone's `LifeShortcuts`). Ask Life is also Life's own place at the top of Android's
 * share sheet: `xml/shortcuts.xml` names its category. */
object Shortcuts {
    const val ASK = "com.ericedouard.life.ASK"

    /** From the app in front: Android counts how often one behind changes them. */
    fun offer(context: Context) {
        val manager = context.getSystemService(ShortcutManager::class.java) ?: return
        // False: Android had enough of them for now. The ones it has stay.
        manager.setDynamicShortcuts(
            listOf(
                shortcut(context, "ask", "Ask Life", R.drawable.shortcut_ask, 0, ask(context)).setCategories(setOf(ASK)).setLongLived(true),
                shortcut(context, "sync", "Sync now", R.drawable.shortcut_sync, 1, Intent(context, SyncNowActivity::class.java).setAction(Intent.ACTION_SYNC)),
                shortcut(context, "pendant", "Pendant status", R.drawable.shortcut_pendant, 2, page(context, ScreenLink.PENDANT_LINK)),
            ).map { it.build() },
        )
    }

    fun ask(context: Context): Intent = Intent(ASK, null, context, MainActivity::class.java)

    private fun page(context: Context, link: String) = Intent(Intent.ACTION_VIEW, link.toUri(), context, MainActivity::class.java)

    private fun shortcut(context: Context, id: String, label: String, icon: Int, rank: Int, intent: Intent) =
        ShortcutInfo.Builder(context, id).setShortLabel(label).setIcon(Icon.createWithResource(context, icon)).setRank(rank).setIntent(intent)
}

/** "Sync now" from the app's icon: it shows no screen of its own. No other app can start it. */
class SyncNowActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pendant = Store.of(this).pendant
        val words = syncNowWords(pendant.status.value, canSync = pendant.recorder != null && SyncService.mayRun(this))
        if (words == null) {
            startActivity(Intent(Intent.ACTION_VIEW, ScreenLink.PENDANT_LINK.toUri(), this, MainActivity::class.java))
        } else {
            SyncService.syncNow(this)
            Toast.makeText(this, words, Toast.LENGTH_SHORT).show()
        }
        finish()
    }
}

/** What is so as he taps, never that it synced. Null: the Pendant page says what it needs first. */
internal fun syncNowWords(status: PendantStatus, canSync: Boolean): String? = when {
    !canSync || status.link == PendantLink.BluetoothOff -> null
    status.link == PendantLink.Away -> "Life syncs once your pendant is in range"
    else -> "Syncing your pendant"
}
