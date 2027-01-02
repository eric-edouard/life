package com.ericedouard.life.messaging

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.signInPINRef
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.PairPage
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.small

/** What holds a Send that only he can lift (the iPhone's `SendBlocker`). */
enum class SendBlocker { UNPAIRED, SIGNED_OUT }

/** Where he lifts it (the iPhone's `SendRecovery`). */
sealed interface SendRecovery {
    data object Pair : SendRecovery
    data class Reconnect(val source: String) : SendRecovery
    /** The sign-in card that holds the PIN. */
    data class ShowPin(val ref: String) : SendRecovery
}

/** A held Send: why, and the way out where this phone has one. */
data class HeldSend(val blocker: SendBlocker, val why: String, val recovery: SendRecovery?)

/**
 * What holds a Send through `channel` until he acts: this phone's pairing, then its network's sign-in. Null for anything
 * not known to be one of the two (Life out of reach, a network down or still connecting, mail, a list not read).
 */
fun heldSend(
    isLifeOutOfReach: Boolean,
    sendsFromHere: Boolean?,
    networks: List<ListedNetwork>?,
    channel: String?,
    integrations: List<Integration>?,
    signInCard: RequestForOwner?,
): HeldSend? {
    if (isLifeOutOfReach || channel == null) return null
    val why = MessagingReach.whyNotSendDraft(false, sendsFromHere, networks.orEmpty(), channel) ?: return null
    if (MessagingReach.isUnpairedToSend(sendsFromHere)) return HeldSend(SendBlocker.UNPAIRED, why, SendRecovery.Pair)
    if (networks?.firstOrNull { it.source == channel }?.state != "signed_out") return null
    val integration = integrations?.firstOrNull { it.id == "network:$channel" }
    val pinRef = signInCard?.signInPINRef(channel)
    val recovery = when {
        integration?.needsFullDiskAccess == true -> null
        pinRef != null -> SendRecovery.ShowPin(pinRef)
        integration?.canReconnectFromPhone == true -> SendRecovery.Reconnect(channel)
        else -> null
    }
    return HeldSend(SendBlocker.SIGNED_OUT, why, recovery)
}

/** `heldSend` from what the app holds now; reads how he signs in again while a sign-in holds it. */
@Composable
internal fun App.heldSendNow(
    channel: String?, networks: List<ListedNetwork>? = chats.list.newest?.networks,
): HeldSend? {
    val held = heldSend(
        isLifeOutOfReach = thread.outOfReachSince != null,
        sendsFromHere = chats.list.newest?.sendsFromHere,
        networks = networks,
        channel = channel,
        integrations = store.settingsModel.integrations,
        signInCard = channel?.let { thread.page?.card("fix:signed-out/$it") }?.takeIf { it.isAnswerable }?.card,
    )
    LaunchedEffect(channel, held?.blocker) {
        if (held?.blocker == SendBlocker.SIGNED_OUT) store.settingsModel.refreshIntegrations()
    }
    return held
}

/** What holds the Send of `card`'s draft; mail has no network here. */
@Composable
internal fun App.heldSendOf(card: RequestForOwner?): HeldSend? = heldSendNow(card?.draft?.takeIf { !it.isMail }?.channel)

/** Opens the page that lifts it. What waits stays as it is, and goes on his next tap on Send. */
internal fun App.openRecovery(recovery: SendRecovery) = when (recovery) {
    SendRecovery.Pair -> pages.open(PairPage)
    is SendRecovery.ShowPin -> pages.open(CardPage(recovery.ref))
    is SendRecovery.Reconnect -> openSettings(
        SettingsOpening(listOf(SettingsPath.ReconnectNetwork(recovery.source, NetworkName.of(recovery.source)))),
    )
}

/** Why Send is held, with its way out. It keeps a button's height from the start, so one read late moves nothing. */
@Composable
internal fun HeldSendLine(
    held: HeldSend, words: String = held.why, isTrouble: Boolean = false, textAlign: TextAlign = TextAlign.Start, onRecover: (SendRecovery) -> Unit,
) = WayOutLine(
    words, isTrouble, textAlign,
    label = when (held.recovery) {
        null -> null
        SendRecovery.Pair -> "Pair again"
        is SendRecovery.Reconnect -> "Reconnect"
        is SendRecovery.ShowPin -> "Show PIN"
    },
) { held.recovery?.let(onRecover) }

/** Why nothing goes or went, and the one button that lifts it (`label`; null: none known). */
@Composable
internal fun WayOutLine(words: String, isTrouble: Boolean, textAlign: TextAlign = TextAlign.Start, label: String?, onTap: () -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET_DP.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BasicText(words, Modifier.weight(1f), style = small(if (isTrouble) brand.flag else brand.muted).copy(textAlign = textAlign))
        label?.let { Pill(it, primary = false, onClick = onTap) }
    }
}
