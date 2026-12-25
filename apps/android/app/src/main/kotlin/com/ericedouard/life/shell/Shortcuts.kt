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
import com.ericedouard.life.pendant.CopyFailure
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.pendant.SyncService

/** One dynamic shortcut planned for the app icon held. */
data class ShortcutPlan(val id: String, val label: String, val kind: Kind) {
    enum class Kind { Ask, Sync, PairAgain, Pause, Resume, Pendant }
}

/** What the app's icon offers when held (the iPhone's `LifeShortcuts`). Ask Life is also Life's own place at the top of Android's
 * share sheet: `xml/shortcuts.xml` names its category. Every acting shortcut targets a non-exported activity so no other app can
 * trigger sync or stop recording. */
object Shortcuts {
    const val ASK = "com.ericedouard.life.ASK"
    const val PAUSE = "com.ericedouard.life.PAUSE_RECORDING"
    const val RESUME = "com.ericedouard.life.RESUME_RECORDING"

    /** Pure plan (max 4 shortcuts, Android's safe limit). Pendant shortcuts show only when Paired. */
    fun plan(hasPendant: Boolean, kind: PendantKind, status: PendantStatus, isSyncOn: Boolean): List<ShortcutPlan> = buildList {
        add(ShortcutPlan("ask", "Ask Life", ShortcutPlan.Kind.Ask))
        if (!hasPendant) return@buildList
        when {
            status.failure == CopyFailure.NotBonded -> add(ShortcutPlan("pair-again", "Pair again", ShortcutPlan.Kind.PairAgain))
            isSyncOn -> add(ShortcutPlan("sync", "Sync now", ShortcutPlan.Kind.Sync))
        }
        if (kind == PendantKind.Limitless && status.link.isUp && status.failure != CopyFailure.NotBonded) {
            when (status.recording) {
                RecordingState.Recording -> add(ShortcutPlan("pause", "Pause recording", ShortcutPlan.Kind.Pause))
                RecordingState.Paused -> add(ShortcutPlan("resume", "Resume recording", ShortcutPlan.Kind.Resume))
                else -> {}
            }
        }
        if (size < MAX_SHORTCUTS) add(ShortcutPlan("pendant", "Pendant status", ShortcutPlan.Kind.Pendant))
    }

    /** Re-checks eligibility at execution time so a stale shortcut never issues an unconfirmed recording command. */
    fun canRunRecordingShortcut(
        toRecord: Boolean,
        hasPendant: Boolean,
        kind: PendantKind,
        status: PendantStatus,
        isSyncOn: Boolean,
    ): Boolean {
        val wanted = if (toRecord) ShortcutPlan.Kind.Resume else ShortcutPlan.Kind.Pause
        return plan(hasPendant, kind, status, isSyncOn).any { it.kind == wanted }
    }

    /** From the app in front: Android counts how often one behind changes them. */
    fun offer(context: Context) {
        val manager = context.getSystemService(ShortcutManager::class.java) ?: return
        val pendant = Store.of(context).pendant
        val planned = plan(
            hasPendant = pendant.chosen.value != null,
            kind = pendant.kind,
            status = pendant.status.value,
            isSyncOn = pendant.isSyncOn,
        )
        // False: Android had enough of them for now. The ones it has stay.
        manager.setDynamicShortcuts(
            planned.mapIndexed { rank, item -> buildShortcut(context, item, rank) },
        )
    }

    fun ask(context: Context): Intent = Intent(ASK, null, context, MainActivity::class.java)

    private fun buildShortcut(context: Context, item: ShortcutPlan, rank: Int): ShortcutInfo {
        val (icon, intent) = when (item.kind) {
            ShortcutPlan.Kind.Ask -> R.drawable.shortcut_ask to ask(context)
            ShortcutPlan.Kind.Sync -> R.drawable.shortcut_sync to Intent(context, SyncNowActivity::class.java).setAction(Intent.ACTION_SYNC)
            ShortcutPlan.Kind.PairAgain -> R.drawable.shortcut_pendant to page(context, ScreenLink.PENDANT_LINK)
            ShortcutPlan.Kind.Pause -> R.drawable.shortcut_pause to Intent(context, RecordingShortcutActivity::class.java).setAction(PAUSE)
            ShortcutPlan.Kind.Resume -> R.drawable.shortcut_resume to Intent(context, RecordingShortcutActivity::class.java).setAction(RESUME)
            ShortcutPlan.Kind.Pendant -> R.drawable.shortcut_pendant to page(context, ScreenLink.PENDANT_LINK)
        }
        return ShortcutInfo.Builder(context, item.id)
            .setShortLabel(item.label)
            .setIcon(Icon.createWithResource(context, icon))
            .setRank(rank)
            .setIntent(intent)
            .apply {
                if (item.kind == ShortcutPlan.Kind.Ask) {
                    setCategories(setOf(ASK))
                    setLongLived(true)
                }
            }
            .build()
    }

    private fun page(context: Context, link: String) = Intent(Intent.ACTION_VIEW, link.toUri(), context, MainActivity::class.java)

    private const val MAX_SHORTCUTS = 4
}

/** "Sync now" from the app's icon: it shows no screen of its own. No other app can start it. */
class SyncNowActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pendant = Store.of(this).pendant
        val words = syncNowWords(pendant.status.value, canSync = pendant.recorder != null && SyncService.maySyncPendant(this))
        if (words == null) {
            startActivity(Intent(Intent.ACTION_VIEW, ScreenLink.PENDANT_LINK.toUri(), this, MainActivity::class.java))
        } else {
            SyncService.syncNow(this)
            Toast.makeText(this, words, Toast.LENGTH_SHORT).show()
        }
        finish()
    }
}

/** Pause/Resume recording from the app's icon: non-exported, so no other app can stop his recording. */
class RecordingShortcutActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val toRecord = when (intent?.action) {
            Shortcuts.PAUSE -> false
            Shortcuts.RESUME -> true
            else -> null
        }
        val pendant = Store.of(this).pendant
        val canAsk = toRecord != null && Shortcuts.canRunRecordingShortcut(
            toRecord = toRecord,
            hasPendant = pendant.chosen.value != null,
            kind = pendant.kind,
            status = pendant.status.value,
            isSyncOn = pendant.isSyncOn,
        )
        if (toRecord != null && canAsk) {
            pendant.recordingAsked.trySend(toRecord)
            Toast.makeText(this, recordingShortcutWords(toRecord, canAsk = true), Toast.LENGTH_SHORT).show()
        } else {
            if (toRecord != null) {
                Toast.makeText(this, recordingShortcutWords(toRecord, canAsk = false), Toast.LENGTH_SHORT).show()
            }
            startActivity(Intent(Intent.ACTION_VIEW, ScreenLink.PENDANT_LINK.toUri(), this, MainActivity::class.java))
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

/** Honest words for a pause/resume shortcut tap: never claims the pendant paused or resumed before it confirms. */
internal fun recordingShortcutWords(toRecord: Boolean, canAsk: Boolean): String = when {
    !canAsk -> "Your pendant isn’t connected"
    toRecord -> "Resuming… waiting for your pendant"
    else -> "Pausing… waiting for your pendant"
}
