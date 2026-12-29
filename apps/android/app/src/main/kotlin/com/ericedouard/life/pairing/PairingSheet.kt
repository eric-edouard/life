package com.ericedouard.life.pairing

import android.content.ClipboardManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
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
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.onboarding.DayPage
import com.ericedouard.life.onboarding.DayPresence
import com.ericedouard.life.onboarding.DaySwap
import com.ericedouard.life.onboarding.DayWait
import com.ericedouard.life.onboarding.LinkPicture
import com.ericedouard.life.onboarding.LinkPictureState
import com.ericedouard.life.onboarding.LocalDayPresence
import com.ericedouard.life.onboarding.OnboardingAmbientGlow
import com.ericedouard.life.onboarding.OnboardingTimings
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay

private enum class PairingShellPart { Scan, Confirm, Connect }

/**
 * Pairing integrated into the Day onboarding shell (`PairPage.swift`): ambient glow, staggered `DayPage` parts,
 * `DaySwap` between scan / confirm / connect states, and `LinkPicture`, while preserving QR scan, paste link,
 * forget confirmation, error/retry, and privacy policy links.
 */
@Composable
fun PairingSheet(status: PairingStatus, model: PairingModel, scan: () -> Unit, paired: () -> Unit) {
    val reduceMotion = isReducedMotion
    var isVisible by remember { mutableStateOf(reduceMotion) }

    LaunchedEffect(reduceMotion) {
        if (!isVisible) {
            delay(OnboardingTimings.INITIAL_REVEAL_MS)
            isVisible = true
        }
    }

    val offer = model.offer
    val part = when (offer?.phase) {
        null -> PairingShellPart.Scan
        PairOffer.Phase.Confirming -> PairingShellPart.Confirm
        PairOffer.Phase.Pairing, PairOffer.Phase.Done -> PairingShellPart.Connect
    }

    Box(Modifier.fillMaxWidth()) {
        OnboardingAmbientGlow(Modifier.matchParentSize())
        CompositionLocalProvider(LocalDayPresence provides DayPresence(isShown = isVisible, direction = 1)) {
            DaySwap(id = part, value = part to offer) { (shownPart, shownOffer) ->
                when {
                    shownPart == PairingShellPart.Confirm && shownOffer != null ->
                        ConfirmOffer(status, shownOffer, model)
                    shownPart == PairingShellPart.Connect && shownOffer != null ->
                        ConnectOffer(status, shownOffer, model, paired)
                    else ->
                        NoOffer(status, model, scan)
                }
            }
        }
    }
}

@Composable
private fun NoOffer(status: PairingStatus, model: PairingModel, scan: () -> Unit) {
    val brand = Brand.current
    val isPaired = status.life != null
    var forgetting by remember { mutableStateOf<Half?>(null) }

    DaySwap(id = forgetting, value = forgetting) { target ->
        if (target != null) {
            DayPage(
                heading = if (target == Half.Life) "Forget this computer?" else "Forget voice server?",
                lead = if (target == Half.Life) {
                    "Your phone will disconnect from Life until you pair again. ${OutOfReachReason.WAITING_DELETED_LINE}"
                } else {
                    "Your phone will stop uploading audio to this voice server until you pair again. Audio still waiting stays on this phone."
                },
                picture = { LinkPicture(LinkPictureState.Apart) },
                foot = {
                    Pill("Forget", primary = true, Modifier.fillMaxWidth()) {
                        model.forget(target)
                        forgetting = null
                    }
                    Pill("Cancel", primary = false, Modifier.fillMaxWidth()) { forgetting = null }
                },
            )
        } else {
            val context = LocalContext.current
            val uriHandler = LocalUriHandler.current
            DayPage(
                heading = if (isPaired) "Paired with your computer" else "Pair with your computer",
                lead = (if (isPaired) "To pair again, on your computer click" else "On your computer, click") +
                    " Life in your menu bar or taskbar, then Pair an app. Scan the code it shows.",
                picture = {
                    LinkPicture(if (isPaired) LinkPictureState.Together else LinkPictureState.Apart)
                },
                middle = {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Panel {
                            for (half in Half.entries) {
                                Line(half.title, if (status.of(half) != null) brand.ok else brand.muted, status.words(half))
                            }
                        }
                        for (words in status.unread.map(status::unreadWords).distinct()) {
                            BasicText(words, style = body(brand.ink))
                        }
                        model.problem?.let { BasicText(it, style = small(brand.flag)) }
                    }
                },
                foot = {
                    Pill("Scan the code", primary = !isPaired, Modifier.fillMaxWidth(), onClick = scan)
                    Pill("Paste the link", primary = false, Modifier.fillMaxWidth()) {
                        // Read on his tap alone.
                        val clip = context.getSystemService(ClipboardManager::class.java).primaryClip
                        model.offer(clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty())
                    }
                    for (half in Half.entries.filter { status.of(it) != null || it in status.unread }) {
                        Pill(
                            if (half == Half.Life) "Forget this computer" else "Forget voice server",
                            primary = false,
                            Modifier.fillMaxWidth(),
                        ) { forgetting = half }
                    }
                    BasicText(
                        "Privacy policy",
                        Modifier
                            .fillMaxWidth()
                            .clickable { runCatching { uriHandler.openUri(PRIVACY_POLICY_URL) } }
                            .padding(vertical = 12.dp),
                        style = small(brand.muted).copy(textAlign = TextAlign.Center, textDecoration = TextDecoration.Underline),
                    )
                },
            )
        }
    }
}

@Composable
private fun ConfirmOffer(status: PairingStatus, offer: PairOffer, model: PairingModel) {
    val brand = Brand.current
    val before = remember(offer) { status }
    val replaced = offer.halves.mapNotNull { half ->
        before.of(half)?.let { "${half.title} at $it" } ?: half.title.takeIf { half in before.unread }
    }
    DayPage(
        heading = "Pair with your computer",
        lead = if (offer.isEncryptedLink) {
            "End-to-end encrypted. Your memory is kept on your computer."
        } else {
            "Connect only if you opened this link yourself."
        },
        picture = { LinkPicture(LinkPictureState.Apart) },
        middle = {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Panel { offer.halves.forEach { Line(it.title, brand.ai, offer.address(it)) } }
                if (replaced.isNotEmpty()) {
                    val moved = if (offer.isElsewhere) " Pair only if it moved to the address above." else ""
                    val waiting = if (Half.Life in offer.halves && (before.life != null || Half.Life in before.unread)) {
                        " ${OutOfReachReason.WAITING_DELETED_LINE}"
                    } else ""
                    BasicText(
                        "This replaces the pairing this phone has now: ${replaced.joinToString(" and ")}.$moved$waiting",
                        style = body(brand.ink),
                    )
                }
            }
        },
        foot = {
            Pill("Pair this phone", primary = true, Modifier.fillMaxWidth()) { model.start() }
            Pill("Cancel", primary = false, Modifier.fillMaxWidth()) { model.dismiss() }
        },
    )
}

@Composable
private fun ConnectOffer(status: PairingStatus, offer: PairOffer, model: PairingModel, paired: () -> Unit) {
    val brand = Brand.current
    val before = remember(offer) { status }
    val isPairing = offer.phase == PairOffer.Phase.Pairing
    val linkState = when {
        isPairing -> LinkPictureState.Going
        offer.isPaired -> LinkPictureState.Together
        else -> LinkPictureState.Apart
    }
    val headingText = when {
        isPairing -> "Pairing"
        offer.isPaired -> "Paired"
        offer.isKept -> "Paired, but your thread didn’t load"
        else -> "Pairing did not finish"
    }

    if (!isPairing && offer.isPaired) {
        val haptics = LocalHapticFeedback.current
        LaunchedEffect(offer) {
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            delay(PAIRED_MILLIS)
            paired()
        }
    }

    DayPage(
        heading = headingText,
        lead = if (offer.isPaired) "Your computer and this phone now talk to each other, wherever you are." else "",
        picture = { LinkPicture(linkState) },
        middle = {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                for (half in offer.halves) {
                    BasicText(half.title, style = heading(brand.ink))
                    PairLines(offer.lines(half))
                    if (offer.phase == PairOffer.Phase.Done) {
                        offer.reason(half, hadPairing = before.of(half) != null)?.let {
                            BasicText(it, style = body(brand.flag))
                        }
                    }
                }
            }
        },
        foot = {
            when {
                isPairing -> {
                    DayWait("This takes a few seconds")
                    Pill("Cancel", primary = false, Modifier.fillMaxWidth(), onClick = offer::cancel)
                }
                offer.isPaired -> Unit
                else -> {
                    Pill("Try again", primary = true, Modifier.fillMaxWidth()) { model.start() }
                    Pill("Cancel", primary = false, Modifier.fillMaxWidth()) { model.dismiss() }
                }
            }
        },
    )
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
