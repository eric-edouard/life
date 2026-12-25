package com.ericedouard.life.pairing

import android.content.ClipboardManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.delay

/** Pairing: with no link, where each half stands and the ways to bring one; with one, his yes, then how far it got. */
@Composable
fun PairingSheet(status: PairingStatus, model: PairingModel, scan: () -> Unit, paired: () -> Unit) {
    model.offer?.let { Offer(status, it, model, paired) } ?: NoOffer(status, model, scan)
}

@Composable
private fun NoOffer(status: PairingStatus, model: PairingModel, scan: () -> Unit) {
    val brand = Brand.current
    val isPaired = status.life != null
    BasicText(if (isPaired) "Paired with your computer" else "Pair with your computer", style = title(brand.ink))
    var forgetting by remember { mutableStateOf<Half?>(null) }
    forgetting?.let { half ->
        BasicText(if (half == Half.Life) "Forget this computer?" else "Forget voice server?", style = heading(brand.ink))
        BasicText(
            if (half == Half.Life) "Your phone will disconnect from Life until you pair again."
            else "Your phone will stop uploading audio to this voice server until you pair again. Audio still waiting stays on this phone.",
            style = body(brand.muted),
        )
        Pill("Forget", primary = true, Modifier.fillMaxWidth()) { model.forget(half); forgetting = null }
        Pill("Cancel", primary = false, Modifier.fillMaxWidth()) { forgetting = null }
        return
    }
    Panel {
        for (half in Half.entries) {
            Line(half.title, if (status.of(half) != null) brand.ok else brand.muted, status.words(half))
        }
    }
    for (words in status.unread.map(status::unreadWords).distinct()) BasicText(words, style = body(brand.ink))
    BasicText(
        (if (isPaired) "To pair again, on your computer click" else "On your computer, click") +
            " Life in your menu bar or taskbar, then Pair an app. Scan the code it shows.",
        style = body(brand.muted),
    )
    model.problem?.let { BasicText(it, style = small(brand.flag)) }
    Pill("Scan the code", primary = !isPaired, Modifier.fillMaxWidth(), onClick = scan)
    val context = LocalContext.current
    Pill("Paste the link", primary = false, Modifier.fillMaxWidth()) {
        // Read on his tap alone.
        val clip = context.getSystemService(ClipboardManager::class.java).primaryClip
        model.offer(clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty())
    }
    for (half in Half.entries.filter { status.of(it) != null || it in status.unread }) {
        Pill(if (half == Half.Life) "Forget this computer" else "Forget voice server", primary = false, Modifier.fillMaxWidth()) { forgetting = half }
    }
    val uriHandler = LocalUriHandler.current
    BasicText(
        "Privacy policy",
        Modifier
            .fillMaxWidth()
            .clickable { runCatching { uriHandler.openUri(PRIVACY_POLICY_URL) } }
            .padding(vertical = 12.dp),
        style = small(brand.muted).copy(textAlign = TextAlign.Center, textDecoration = TextDecoration.Underline),
    )
}

@Composable
private fun Offer(status: PairingStatus, offer: PairOffer, model: PairingModel, paired: () -> Unit) {
    val brand = Brand.current
    // What was paired before this offer: its own success is no pairing replaced.
    val before = remember(offer) { status }
    BasicText(
        when {
            offer.phase == PairOffer.Phase.Confirming -> "Pair with your computer"
            offer.phase == PairOffer.Phase.Pairing -> "Pairing"
            offer.isPaired -> "Paired"
            offer.isKept -> "Paired, but your thread didn’t load"
            else -> "Pairing did not finish"
        },
        style = title(brand.ink),
    )
    if (offer.phase == PairOffer.Phase.Confirming) {
        Panel { offer.halves.forEach { Line(it.title, brand.ai, offer.address(it)) } }
        if (offer.isEncryptedLink) BasicText("End-to-end encrypted. Your memory is kept on your computer.", style = small(brand.muted))
        val replaced = offer.halves.mapNotNull { half -> before.of(half)?.let { "${half.title} at $it" } ?: half.title.takeIf { half in before.unread } }
        if (replaced.isNotEmpty()) {
            val moved = if (offer.isElsewhere) " Pair only if it moved to the address above." else ""
            BasicText("This replaces the pairing this phone has now: ${replaced.joinToString(" and ")}.$moved", style = body(brand.ink))
        }
        Pill("Pair this phone", primary = true, Modifier.fillMaxWidth()) { model.start() }
        Pill("Cancel", primary = false, Modifier.fillMaxWidth()) { model.dismiss() }
        return
    }
    for (half in offer.halves) {
        BasicText(half.title, style = heading(brand.ink))
        PairLines(offer.lines(half))
        if (offer.phase == PairOffer.Phase.Done) {
            offer.reason(half, hadPairing = before.of(half) != null)?.let { BasicText(it, style = body(brand.flag)) }
        }
    }
    when {
        offer.phase == PairOffer.Phase.Pairing -> Pill("Cancel", primary = false, Modifier.fillMaxWidth(), onClick = offer::cancel)
        offer.isPaired -> {
            val haptics = LocalHapticFeedback.current
            LaunchedEffect(offer) {
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                delay(PAIRED_MILLIS)
                paired()
            }
        }
        else -> {
            Pill("Try again", primary = true, Modifier.fillMaxWidth()) { model.start() }
            Pill("Cancel", primary = false, Modifier.fillMaxWidth()) { model.dismiss() }
        }
    }
}

/** How far one half got, line by line, with a dot for each. */
@Composable
fun PairLines(lines: List<PairOffer.Line>) = Panel {
    val brand = Brand.current
    for (line in lines) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            val tone = if (line.isFailed) brand.flag else if (line.isPassed == true) brand.ok else brand.muted
            Box(Modifier.size(8.dp).background(tone, CircleShape))
            BasicText(if (line.isPassed == null) "${line.words}…" else line.words, Modifier.padding(start = 12.dp), style = body(brand.ink))
        }
    }
}

/** How long "Paired" stays before the thread. */
private const val PAIRED_MILLIS = 1_200L

/** Life's published privacy policy, matching the iOS pairing and Settings screens. */
private const val PRIVACY_POLICY_URL = "https://hostedbyme.app/privacy"
