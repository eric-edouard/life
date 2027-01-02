package com.ericedouard.life.pendant

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.pendant.PendantPairing.Reason
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.title

/**
 * Freeing a pendant that another phone holds, a page at a time, before it is paired here: the iPhone's `PendantFreeing`, same words.
 * A Limitless answers only the phone it was paired with until its button resets it, which erases what it hasn't sent: so its
 * recordings are saved first, and the cost is said before the gesture. An Omi keeps no such tie: letting go of it is enough.
 */
enum class PendantFreeing(val title: String, val button: String, val light: PendantLight.Colour?) {
    Save("Save its recordings first", "It’s done", PendantLight.Colour.White),
    Warn("Free it with its button", "Show me how", null),
    Press("Press once, then press and hold", "It’s blue", PendantLight.Colour.Purple),
    StaysRed("It stays red", "Try again", PendantLight.Colour.Red);

    /** The page its main button opens; null: it is free, so pairing starts. */
    fun next(kind: PendantKind): PendantFreeing? = when (this) {
        Save -> if (kind == PendantKind.Omi) null else Warn
        Warn, StaysRed -> Press
        Press -> null
    }

    /** `holder`: how the phone that holds it is named here. */
    fun lead(holder: String): String = when (this) {
        Save -> "On $holder, open Life’s Pendant page. Keep the pendant close until nothing is waiting. Then turn off Bluetooth there."
        Warn -> "It answers only the phone it was paired with. This erases what it hasn’t sent, and Life can’t tell how much that is."
        Press -> "Unplug it. Already steady red? First hold until it goes dark. Then be quick: keep holding through red and purple, and let go once the purple goes out. Blue means it’s free."
        StaysRed -> "The two presses were too far apart. Hold for 10 seconds, until the red goes. Then try again, faster."
    }

    companion object {
        /** What opens it, where pairing failed or found nothing. */
        const val OFFER = "It’s paired with another phone"
        const val LOST_PHONE = "I no longer have that phone"
        const val ANOTHER_PENDANT = "Pair another pendant"

        /** Forgetting it in Android drops the phone's bond, not the pendant's: nothing else can copy it from then on. */
        const val FORGET_WARNING =
            "On a Limitless Pendant, don’t tap Forget in Bluetooth settings. It doesn’t free the pendant, only cuts the phone off. Then only its button can, and that erases unsent recordings."

        /** Where pairing failed or found nothing: the way out of both traps, without the guide. */
        const val STUCK_HELP = "Steady red off the charger? Hold its button for 10 seconds, until it goes off.\n\n$FORGET_WARNING"

        /** Whether a pendant that failed this way may need freeing first. */
        fun mayHelp(reason: Reason?, kind: PendantKind?): Boolean = kind != PendantKind.Omi && when (reason) {
            Reason.NoneHeard, Reason.NothingAnswered, Reason.DidNotPair, Reason.NotBonded -> true
            Reason.NotAllowed, Reason.BluetoothOff, is Reason.TooOld, null -> false
        }
    }
}

/** The guide, in the pairing page and in setup alike. Nothing is sent to the pendant: he frees it himself. */
@Composable
fun FreePendant(
    /** Its model; null: he picks it. */
    kind: PendantKind?,
    holder: String,
    /** Where he came to move it here: he may have another one. */
    canPairAnother: Boolean,
    /** Out of the guide, where the page around it has no Cancel. */
    cancel: (() -> Unit)? = null,
    /** It is free: pairing starts, for that model. */
    done: (PendantKind) -> Unit,
) {
    val brand = Brand.current
    var page by rememberSaveable { mutableStateOf(PendantFreeing.Save) }
    var picked by rememberSaveable { mutableStateOf(PendantKind.Limitless) }
    val model = kind ?: picked
    val next = { page.next(model)?.let { page = it } ?: done(model) }
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
        PendantPicture(light = 0f, isSquare = model == PendantKind.Limitless, led = page.light?.shown)
        BasicText(
            page.title, Modifier.fillMaxWidth().semantics { heading(); liveRegion = LiveRegionMode.Polite },
            style = title(brand.ink).copy(textAlign = TextAlign.Center),
        )
        // The cost is in it: read out as the page changes, as the title is.
        BasicText(
            page.lead(holder), Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
            style = body(brand.muted).copy(textAlign = TextAlign.Center),
        )
        if (page == PendantFreeing.Save && model == PendantKind.Limitless) Said(PendantFreeing.FORGET_WARNING)
        if (page == PendantFreeing.Save && kind == null) {
            Said("Which pendant?")
            Column { for (each in PendantKind.entries) PendantChoiceRow(each.label, isPicked = picked == each) { picked = each } }
        }
        Wide(page.button, primary = true) { next() }
        when (page) {
            PendantFreeing.Save -> {
                Wide(PendantFreeing.LOST_PHONE, primary = false) { next() }
                if (canPairAnother) Wide(PendantFreeing.ANOTHER_PENDANT, primary = false) { done(model) }
            }
            PendantFreeing.Warn -> Wide("I still have that phone", primary = false) { page = PendantFreeing.Save }
            PendantFreeing.Press -> Wide(PendantFreeing.StaysRed.title, primary = false) { page = PendantFreeing.StaysRed }
            PendantFreeing.StaysRed -> {}
        }
        cancel?.let { Wide("Cancel", primary = false, it) }
    }
}

/** How the phone that holds the pendant is named, whether or not his computer knows which it is. */
internal fun holderOf(place: ReportedPendant.Place): String =
    (place as? ReportedPendant.Place.Elsewhere)?.let { ReportedPendant.holderName(ReportedPendant.Viewer.Android, it.reported.linkedPlatform) }
        ?: "your other phone"
