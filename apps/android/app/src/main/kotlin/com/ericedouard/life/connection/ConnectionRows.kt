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
import com.ericedouard.life.Pairing
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairLines
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.ui.Pill
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** One half of the pairing: whether it works, asked as the page opens and on Check now, where it leads, and what waits
 * on this phone for it. */
@Composable
fun ConnectionRows(
    half: Half,
    pairingStore: PairingStore,
    thread: ThreadModel,
    network: PhoneNetwork,
    answers: Answers,
    settingsModel: SettingsModel,
    pendantQueued: Long,
    isPendantSyncing: Boolean,
    pendantUploadError: String?,
    onCheckConnection: suspend (Half) -> ConnectionCheck?,
    onRefreshSettings: () -> Unit,
) {
    val pairing by pairingStore.status.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val checks = remember(pairing.of(half)) { ConnectionChecks { onCheckConnection(half) } }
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
            changesOfReach(thread, network.network).collect { launch { checks.ask() } }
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
    remember(address) { pairingStore.fingerprint(half) }?.let { PlainRow("Encrypted link", it) }
    if (half == Half.Life) {
        AnswersWaiting(answers)
        RefusedEdits(settingsModel)
    } else RecordingsWaiting(pendantQueued, isPendantSyncing, pendantUploadError)
    Pill(if (isChecking) "Checking…" else "Check now", primary = found?.reason != null, Modifier.inset.padding(vertical = 4.dp)) {
        isAsked = true
        if (isChecking) return@Pill
        scope.launch {
            checks.ask()
            // Life answers again: the rest of the app needn't wait for its own next read.
            if (half == Half.Life && checks.last?.found == ConnectionCheck.Found.Works) onRefreshSettings()
        }
    }
}

@Composable
private fun AnswersWaiting(answers: Answers) {
    val queued by answers.queued.collectAsStateWithLifecycle()
    if (queued.isNotEmpty()) PlainRow("Your answers to send", "${queued.size}")
}

@Composable
private fun RefusedEdits(model: SettingsModel) {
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
private fun RecordingsWaiting(queued: Long, isSyncing: Boolean, uploadError: String?) {
    PlainRow("Recordings to upload", waitingWords(queued, isSyncOn = isSyncing))
    // It tries again by itself: he sees why they have not gone.
    uploadError?.let { PlainRow("Upload failing", it, isFlagged = true) }
}

internal fun waitingWords(records: Long, isSyncOn: Boolean, hasPendant: Boolean = true) = when {
    records == 0L -> "None"
    isSyncOn || !hasPendant -> if (records == 1L) "1 record" else "$records records"
    else -> "${if (records == 1L) "1 record" else "$records records"}. Sync is off, so they stay on this phone."
}

/** Null: no longer paired with that half. */
suspend fun checkConnection(
    half: Half,
    api: () -> LifeAPI?,
    voicePairing: () -> Pairing?,
    voiceHttp: (Pairing) -> okhttp3.OkHttpClient,
    isOnline: () -> Boolean,
): ConnectionCheck? = when (half) {
    Half.Life -> api()?.let { ConnectionCheck.ofLife(it, isOnline, System::currentTimeMillis) }
    Half.Voice -> voicePairing()?.let {
        ConnectionCheck.ofVoice(it, voiceHttp(it), isOnline, System::currentTimeMillis)
    }
}

/** The start of the computer's key: the same one each time is the same computer. Null without the encrypted link. */
private fun PairingStore.fingerprint(half: Half): String? =
    (if (half == Half.Life) load()?.endpoint?.macLink else pairing?.macLink)?.mac?.take(8)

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
