package com.ericedouard.life.pendant

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import com.ericedouard.life.pendant.OmiUpdate.Offer
import com.ericedouard.life.pendant.OmiUpdate.Refusal
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading

/** What the update's card says, and the one thing he can do. Never more than the Omi said or the phone saw. */
data class OmiUpdateWords(val title: String, val lines: List<String>, val action: Action? = null, val isFlagged: Boolean = false) {
    enum class Action(val label: String) {
        Update("Update now"),
        TryAgain("Try again"),

        /** Nothing is sent again: its version is read. */
        LookAgain("Check again"),
    }

    companion object {
        private const val STAY = "Keep it close and don’t turn it off."
        private val image = OmiImage.VERSION.run { "$major.$minor.$patch" }

        /** Null: nothing to say. `isBehind`: a backlog is still being copied. */
        fun of(step: OmiUpdateStep, offer: Offer?, firmware: String?, isBehind: Boolean): OmiUpdateWords? = when (step) {
            OmiUpdateStep.None -> offered(offer, firmware, isBehind)
            OmiUpdateStep.Checking -> OmiUpdateWords("Checking your Omi", listOf("Life copies what’s new on it and reads its battery first. Keep it close."))
            is OmiUpdateStep.Refused -> offered(offer, firmware, isBehind)?.let { offered ->
                offered.copy(lines = listOf(whyNot(step)), action = Action.TryAgain.takeIf { offered.action != null }, isFlagged = true)
            }
            is OmiUpdateStep.Run -> ran(step.state, offer)
        }

        private fun offered(offer: Offer?, firmware: String?, isBehind: Boolean) = when (offer) {
            null -> null
            Offer.Unsupported -> OmiUpdateWords("Life can’t use this Omi", listOf("It runs firmware $firmware. Life can’t read its recordings or update it."))
            Offer.UpdateLosingRecordings -> OmiUpdateWords(
                "Update your Omi",
                listOf("Life can’t read recordings from firmware $firmware. With $image it can.", "Everything this Omi has recorded so far is lost with the update."),
                Action.Update,
            )
            Offer.Update -> OmiUpdateWords(
                "Update your Omi",
                listOf(
                    if (isBehind) "Firmware $firmware to $image. You can update it once this sync ends."
                    else "Firmware $firmware to $image, in about two minutes. What it recorded is copied first. It may not record during the update.",
                ),
                Action.Update.takeIf { !isBehind },
            )
        }

        private fun whyNot(step: OmiUpdateStep.Refused) = when (step.why) {
            Refusal.BatteryLow -> "Its battery is at ${step.battery}%. Charge it to ${OmiUpdate.MINIMUM_BATTERY}% or put it on its charger, then try again."
            Refusal.BatteryUnread -> "Life couldn’t read its battery. Keep it close, then try again."
            Refusal.ModelUnread -> "It didn’t say which Omi it is. Keep it close, then try again."
            Refusal.NotOffered -> "This Omi can’t take the update."
            Refusal.LossNotAccepted -> "The update loses what this Omi has recorded so far. Try again to choose."
            Refusal.NotReached, Refusal.NotCopied -> "It didn’t answer in time. Keep it close, then try again."
            Refusal.ImageDamaged -> "Life’s copy of the update is damaged. Install Life again on this phone."
        }

        private fun ran(state: OmiUpdateState, offer: Offer?) = when (state) {
            is OmiUpdateState.Uploading -> OmiUpdateWords("Updating your Omi", listOf(STAY))
            OmiUpdateState.Restarting -> OmiUpdateWords("Updating your Omi", listOf("It has the update. Life waits for it to install it and come back. $STAY"))
            OmiUpdateState.Installed -> OmiUpdateWords("Updated to $image", emptyList())
            is OmiUpdateState.NotInstalled -> {
                val firmware = OmiFirmware.words(state.revision)
                val next = when (offer) {
                    Offer.Update, Offer.UpdateLosingRecordings -> "You can try once more."
                    Offer.Unsupported -> "Life can’t read its recordings on that version."
                    null -> "It still syncs with Life on that version."
                }
                OmiUpdateWords("The update didn’t install", listOf("Your Omi says it runs firmware $firmware. $next"), again(offer), isFlagged = true)
            }
            is OmiUpdateState.UploadFailed -> {
                val why = if (state.timedOut) "It stopped answering." else "The connection to it broke off."
                // Its version was read again since, and needs no update.
                if (offer == null) null else OmiUpdateWords("The update stopped", listOf("$why Keep it close, then try again."), again(offer), isFlagged = true)
            }
            OmiUpdateState.Unreachable -> OmiUpdateWords(
                "Your Omi hasn’t come back yet", listOf("It may still be installing the update. $STAY Then check again."), Action.LookAgain, isFlagged = true,
            )
        }

        private fun again(offer: Offer?) = Action.TryAgain.takeIf { offer == Offer.Update || offer == Offer.UpdateLosingRecordings }
    }
}

/** What this Omi, as last read, may be offered. */
internal fun PendantStore.updateOffer(omi: OmiFacts) =
    if (kind == PendantKind.Omi) OmiUpdate.offerOf(omi.model, omi.firmware, updatesNotInstalled) else null

/** The Omi's firmware update, wherever it is offered; draws nothing with nothing to say. `update` is his yes, `lookAgain` a new try to reach it. */
@Composable
fun OmiUpdateCard(step: OmiUpdateStep, offer: Offer?, omi: OmiFacts, isBehind: Boolean, update: (acceptsLoss: Boolean) -> Unit, lookAgain: () -> Unit) {
    val words = remember(step, offer, omi.firmware, isBehind) { OmiUpdateWords.of(step, offer, OmiFirmware.words(omi.firmware), isBehind) } ?: return
    val brand = Brand.current
    var isAsking by rememberSaveable { mutableStateOf(false) }
    Panel {
        BasicText(words.title, Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite }, style = heading(if (words.isFlagged) brand.flag else brand.ink))
        val state = (step as? OmiUpdateStep.Run)?.state
        if (state is OmiUpdateState.Uploading) LinearProgressIndicator(
            { if (state.total > 0) (state.sent.toFloat() / state.total).coerceIn(0f, 1f) else 0f },
            Modifier.fillMaxWidth(), color = brand.ink, trackColor = brand.tint,
        ) else if (step.isRunning || step == OmiUpdateStep.Checking) Busy()
        for (line in words.lines) BasicText(line, style = body(brand.muted))
        // Never the way forward the page pushes: it is his to want.
        words.action?.let { action ->
            Pill(action.label, primary = false, Modifier.fillMaxWidth()) {
                if (action == OmiUpdateWords.Action.LookAgain) lookAgain()
                else if (offer == Offer.UpdateLosingRecordings) isAsking = true
                else update(false)
            }
        }
    }
    if (isAsking) LossQuestion { isYes ->
        isAsking = false
        if (isYes) update(true)
    }
}

/** Keeping them is the button that stands out. */
@Composable
private fun LossQuestion(answer: (isYes: Boolean) -> Unit) = AlertDialog(
    onDismissRequest = { answer(false) },
    title = { Text("Lose its recordings?") },
    text = { Text("Everything this Omi has recorded so far is lost with the update. Life can’t copy it first, and nothing brings it back.") },
    confirmButton = { Pill("Keep them", primary = true) { answer(false) } },
    dismissButton = { TextButton({ answer(true) }) { Text("Update anyway", color = Brand.current.flag) } },
)
