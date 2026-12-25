package com.ericedouard.life.connection

import android.text.format.DateUtils
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairLines
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Pill
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** One half of the pairing: whether it works, asked as the page opens and on Check now, where it leads, and what waits
 * on this phone for it. */
@Composable
fun ConnectionRows(app: App, half: Half) {
    val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val checks = remember(pairing.of(half)) { ConnectionChecks { app.checkConnection(half) } }
    var isAsked by remember { mutableStateOf(false) }

    SettingsHeading(half.title)
    val address = pairing.of(half)
    if (address == null) {
        PlainRow(
            pairing.words(half),
            if (half in pairing.unread) pairing.unreadWords(half)
            else if (half == Half.Life) "Everything but recording needs Life on your computer." else "Recording goes on; nothing is sent.",
        )
        return
    }
    WhileInFront {
        coroutineScope {
            launch { checks.ask() }
            // What the rest of the app learns meanwhile, the computer gone or back, is asked here again at once.
            changesOfReach(app.thread, app.store.network.network).collect { launch { checks.ask() } }
        }
    }
    val found = checks.last
    val isChecking = checks.isUnderWay
    // A check under way changes nothing said until it ends.
    PlainRow(
        found?.found?.word ?: "Checking…",
        found?.let { it.reason ?: "Checked ${ago(it.at)}" }, isFlagged = found?.reason != null,
    )
    if (isAsked && isChecking || found != null && (isAsked || found.reason != null)) {
        val lines = ConnectionCheck.lines(half, found.takeIf { !isChecking })
        if (lines.isNotEmpty()) Box(Modifier.inset) { PairLines(lines) }
    }
    PlainRow("Address", address)
    remember(address) { app.fingerprint(half) }?.let { PlainRow("Encrypted link", it) }
    if (half == Half.Life) {
        AnswersWaiting(app)
        RefusedEdits(app)
    } else RecordingsWaiting(app)
    Pill(if (isChecking) "Checking…" else "Check now", primary = found?.reason != null, Modifier.inset.padding(vertical = 4.dp)) {
        isAsked = true
        if (isChecking) return@Pill
        scope.launch {
            checks.ask()
            // Life answers again: the rest of the app needn't wait for its own next read.
            if (half == Half.Life && checks.last?.found == ConnectionCheck.Found.Works) app.refreshSettings()
        }
    }
}

@Composable
private fun AnswersWaiting(app: App) {
    val queued by app.store.answers.queued.collectAsStateWithLifecycle()
    if (queued.isNotEmpty()) PlainRow("Your answers to send", "${queued.size}")
}

@Composable
private fun RefusedEdits(app: App) {
    val model = app.store.settingsModel
    val view = model.view
    for ((key, why) in model.refusedEdits) {
        val label = view?.setting(key)?.label ?: key
        PlainRow("Edit refused: $label", why, isFlagged = true)
        Pill("Dismiss", primary = false, Modifier.inset.padding(bottom = 4.dp)) {
            model.dismissRefusal(key)
        }
    }
}

/** What the pendant recorded and his computer doesn't have yet, and why. */
@Composable
private fun RecordingsWaiting(app: App) {
    val pendant by app.store.pendant.status.collectAsStateWithLifecycle()
    PlainRow("Recordings to upload", waitingWords(pendant.queued, isSyncOn = pendant.syncing))
    // It tries again by itself: he sees why they have not gone.
    pendant.uploadError?.let { PlainRow("Upload failing", it, isFlagged = true) }
}

internal fun waitingWords(records: Long, isSyncOn: Boolean) = when {
    records == 0L -> "None"
    isSyncOn -> if (records == 1L) "1 record" else "$records records"
    else -> "${if (records == 1L) "1 record" else "$records records"}. Sync is off, so they stay on this phone."
}

/** Null: no longer paired with that half. */
private suspend fun App.checkConnection(half: Half): ConnectionCheck? = when (half) {
    Half.Life -> store.api()?.let { ConnectionCheck.ofLife(it, { store.network.isThere }, System::currentTimeMillis) }
    Half.Voice -> store.pairing.pairing?.let {
        ConnectionCheck.ofVoice(it, AppMacLink.of(getApplication()).client(it.macLink), { store.network.isThere }, System::currentTimeMillis)
    }
}

/** The start of the computer's key: the same one each time is the same computer. Null without the encrypted link. */
private fun App.fingerprint(half: Half): String? =
    (if (half == Half.Life) store.pairing.load()?.endpoint?.macLink else store.pairing.pairing?.macLink)?.mac?.take(8)

@Composable
private fun ago(at: Long): String {
    var now by remember(at) { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(at) {
        while (true) {
            delay(DateUtils.MINUTE_IN_MILLIS)
            now = System.currentTimeMillis()
        }
    }
    return if (now - at < DateUtils.MINUTE_IN_MILLIS) "just now" else DateUtils.getRelativeTimeSpanString(at, now, DateUtils.MINUTE_IN_MILLIS).toString()
}
