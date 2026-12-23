package com.ericedouard.life.pendant

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.onboarding.OpenSettings
import com.ericedouard.life.onboarding.OptionCards
import com.ericedouard.life.onboarding.SetupRecord
import com.ericedouard.life.onboarding.SetupStep
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote

/** The pendant: which one he wears, then its pairing. Done once this phone has its Omi: the first sync goes on behind. */
object PendantStep : SetupStep {
    override val id = SetupRecord.PENDANT
    override val title = "Your pendant"
    override val lead = "Pick yours to pair over Bluetooth."
    override val notNow = "Finish later"

    private enum class Pick { Omi, Limitless, None }

    override fun isDone(app: App) = app.store.pendant.recorder != null

    @Composable override fun onLeave(app: App) = LocalSyncSwitch.current::stopLooking

    @Composable override fun Content(app: App, leave: () -> Unit) {
        var pick by rememberSaveable { mutableStateOf(Pick.Omi) }
        val isSyncOn by app.store.pendant.syncOn.collectAsStateWithLifecycle()
        val sync = LocalSyncSwitch.current
        OptionCards(
            listOf(
                Triple(Pick.Omi, "Omi", "The round one"),
                Triple(Pick.Limitless, "Limitless Pendant", "The small square one"),
                Triple(Pick.None, "I don’t have one", "No Bluetooth needed"),
            ),
            pick,
        ) { pick = it }
        when (pick) {
            Pick.None -> Pill("Continue without a pendant", primary = true, Modifier.fillMaxWidth()) {
                app.sayNoPendant(true)
                leave()
            }
            Pick.Limitless -> QuietNote("Life can’t pair a Limitless Pendant with an Android phone yet.")
            Pick.Omi -> {
                QuietNote("Once it’s paired, Life copies your Omi’s recordings to this phone and sends them to your computer.")
                when {
                    sync.access.needsSettings(isSyncOn) -> OpenSettings("nearby devices")
                    isSyncOn -> OmiPicker(sync, picked = app.setup::refresh)
                    else -> Pill("Look for my Omi", primary = true, Modifier.fillMaxWidth()) { sync.set(true) }
                }
            }
        }
    }
}
