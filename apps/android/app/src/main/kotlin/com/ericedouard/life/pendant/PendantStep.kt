package com.ericedouard.life.pendant

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.ericedouard.life.App
import com.ericedouard.life.onboarding.OptionCards
import com.ericedouard.life.onboarding.SetupRecord
import com.ericedouard.life.onboarding.SetupStep
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote

/** The pendant: which one he wears, then its pairing. Done once his pendant answered: the first sync goes on behind. */
object PendantStep : SetupStep {
    override val id = SetupRecord.PENDANT
    override val title = "Your pendant"
    override val lead = "Pick yours to pair over Bluetooth."
    override val notNow = "Finish later"

    /** Picked alone isn't paired: he would never see that it didn't answer. */
    override fun isDone(app: App) = app.store.pendant.run { recorder != null && status.value.hasAnswered }

    @Composable override fun onLeave(app: App) = LocalSyncSwitch.current::stopLooking

    @Composable override fun Content(app: App, leave: () -> Unit) {
        // Null: he has none.
        var worn by rememberSaveable { mutableStateOf<PendantKind?>(PendantKind.Omi) }
        var isPairing by rememberSaveable { mutableStateOf(false) }
        val sync = LocalSyncSwitch.current
        if (isPairing) {
            PairPendant(app, worn) {
                isPairing = false
                app.setup.refresh()
            }
            return
        }
        OptionCards(
            listOf(
                Triple(PendantKind.Omi, "Omi", "The round one"),
                Triple(PendantKind.Limitless, "Limitless Pendant", "The small square one"),
                Triple(null, "I don’t have one", "No Bluetooth needed"),
            ),
            worn,
        ) { worn = it }
        if (worn == null) {
            Pill("Continue without a pendant", primary = true, Modifier.fillMaxWidth()) {
                app.sayNoPendant(true)
                leave()
            }
        } else {
            QuietNote("Once it’s paired, Life copies its recordings to this phone and sends them to your computer.")
            Pill("Pair a pendant", primary = true, Modifier.fillMaxWidth()) {
                sync.askToLook()
                isPairing = true
            }
        }
    }
}
