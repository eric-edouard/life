package com.ericedouard.life.pendant

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.delay

/**
 * Replacing the pendant, his choice at each step: how much is not on his computer yet, then upload it first or replace now.
 * It forgets the pendant on this phone only: never its audio, nor anything on it.
 */
data object ReplacePendantPage : Page {
    @Composable override fun Content(app: App) {
        val store = app.store.pendant
        val status by store.status.collectAsStateWithLifecycle()
        val isSyncOn by store.syncOn.collectAsStateWithLifecycle()
        val context = LocalContext.current
        val now = tickingNow()
        val held = NotOnComputer.of(status, now)
        val reading = pendantReading(app, now)
        // When he asked to upload first; 0 while he hasn't.
        var asked by rememberSaveable { mutableLongStateOf(0) }
        var progress by remember { mutableStateOf<CatchUp?>(null) }
        val replace = {
            forgetPendant(context, app.store)
            app.pages.back()
            app.pages.open(PairPendantPage)
        }
        val isUploaded = asked > 0 && held.isUploadedSince(asked, status)
        LaunchedEffect(isUploaded) { if (isUploaded) replace() }
        LaunchedEffect(asked, held) {
            // The first amount known is where it started.
            if (asked == 0L) progress = null
            else if (held.pendant != null) progress = progress?.after(held.total, now) ?: CatchUp.of(held.total, now)
        }
        LaunchedEffect(asked) {
            while (asked > 0) {
                SyncService.start(context)
                if ((store.status.value.omi.copiedAt ?: 0) < asked) store.nextCopy.ask()
                UploadWorker.start(context, now = true)
                delay(ASKS_EVERY_MILLIS)
            }
        }
        KeepScreenOn(asked > 0)
        PageFrame(app, "Replace pendant") { padding ->
            ScrollingColumn(padding) {
                if (asked == 0L) Asking(held, isSyncOn, uploadFirst = { asked = System.currentTimeMillis() }, replace, app.pages::back)
                else Uploading(held, stopsCopies(reading), progress?.done, status.awaitsNextPage, status.uploadError, replace, cancel = { asked = 0 })
            }
        }
    }

    private const val ASKS_EVERY_MILLIS = 10_000L
}

@Composable
private fun Asking(held: NotOnComputer, isSyncOn: Boolean, uploadFirst: () -> Unit, replace: () -> Unit, cancel: () -> Unit) {
    Heading("Replace pendant")
    Said(askingWords(held))
    if (held.phone > 0 && isSyncOn) Said("What is on this phone still uploads after you replace it.")
    // With sync off nothing moves: there is nothing to wait for.
    val mayUpload = !held.isNothing && isSyncOn
    if (mayUpload) Wide("Upload first", primary = true, uploadFirst)
    Wide(if (held.isNothing) "Replace" else "Replace now", primary = !mayUpload, replace)
    Wide("Cancel", primary = false, cancel)
}

@Composable
private fun Uploading(held: NotOnComputer, stops: PendantProblem?, done: Float?, awaitsNextPage: Boolean, error: String?, replace: () -> Unit, cancel: () -> Unit) {
    val brand = Brand.current
    Heading("Uploading")
    if (done == null) Busy()
    else LinearProgressIndicator({ done }, Modifier.fillMaxWidth(), color = brand.ink, trackColor = brand.tint)
    Said(uploadingWords(held, stops))
    if (awaitsNextPage) Said(AWAITS_NEXT_PAGE)
    if (error != null) BasicText(error, style = small(brand.flag))
    Said("Then it is replaced by itself.")
    Wide("Replace now", primary = true, replace)
    Wide("Cancel", primary = false, cancel)
}

@Composable
private fun Heading(words: String) =
    BasicText(words, Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite }, style = title(Brand.current.ink))

internal fun askingWords(held: NotOnComputer): String {
    if (held.isNothing) return "All it had at its last sync is on your computer. What it recorded since reaches your computer only if you pair it again. This phone forgets it and looks for another."
    val amount = when {
        held.pendant != null -> "${held.words(held.total)} not on your computer yet."
        held.phone > 0 -> "${held.words(held.phone)} on this phone is not on your computer yet. Life can’t tell what is still on the pendant."
        else -> "Life can’t tell yet what is still on it."
    }
    return "$amount Replacing it erases nothing on it, but what is left there reaches your computer only if you pair it again."
}

/** What keeps the pendant's side from coming, beyond being out of reach. */
internal fun stopsCopies(reading: PendantReading): PendantProblem? =
    reading.problems.firstOrNull { it == PendantProblem.NotAllowed || it == PendantProblem.BluetoothOff || it is PendantProblem.Copy }

internal fun uploadingWords(held: NotOnComputer, stops: PendantProblem?): String {
    val pendant = stops?.let { "${it.means} ${it.todo}" } ?: "Reaching the pendant. Keep it close.".takeIf { held.pendant == null }
    return when {
        pendant != null && held.phone > 0 -> "$pendant ${held.words(held.phone)} left on this phone."
        pendant != null -> pendant
        held.total > 0 -> "${held.words(held.total)} left."
        else -> "Checking what is left."
    }
}

private fun NotOnComputer.words(records: Long) = audioWords(records, recordMillis)
