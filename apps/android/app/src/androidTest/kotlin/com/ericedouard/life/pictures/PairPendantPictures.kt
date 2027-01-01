package com.ericedouard.life.pictures

import androidx.compose.runtime.Composable
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import com.ericedouard.life.App
import com.ericedouard.life.MainActivity
import com.ericedouard.life.pendant.FreePendant
import com.ericedouard.life.pendant.HeardPendant
import com.ericedouard.life.pendant.PairPendantSheet
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantPairing
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import org.junit.Test

/** Pairing a pendant, in the real shell. An emulator hears no pendant: each picture is handed what pairing would know. */
class PairPendantPictures : Pictures() {
    @Test fun looking() = pairing("pair-looking", "Looking for pendants: what the light of each model should show.", "Looking nearby", PendantPairing.Looking)

    @Test fun choosing() = pairing(
        "pair-choosing", "Two pendants heard, an Omi closest: he picks his.", "Which one is yours?",
        PendantPairing.Choosing(
            listOf(HeardPendant(PendantKind.Omi, "C0:00:00:00:00:01", "Omi", -45), HeardPendant(PendantKind.Limitless, "C0:00:00:00:00:02", null, -80)),
        ),
        null, Light, Dark, LargeText,
    )

    @Test fun connecting() = pairing("pair-pairing", "He picked a Limitless Pendant and waits for it.", "Not this one", PendantPairing.Pairing, PendantKind.Limitless)

    @Test fun paired() = pairing("pair-paired", "The pendant answered: it is paired.", "Done", PendantPairing.Paired, PendantKind.Omi)

    @Test fun noneHeard() = pairing(
        "pair-none", "Nothing was heard: what to try.", "Not paired", PendantPairing.Failed(PendantPairing.Reason.NoneHeard), null, Light, LargeText,
    )

    @Test fun freeingSave() = freeing("free-save", "Another phone holds it: its recordings first.", "Save its recordings first")

    @Test fun freeingWarn() = freeing("free-warn", "What freeing it erases, before how.", "Free it with its button", "It’s done")

    @Test fun freeingPress() = freeing("free-press", "How to free it: two presses, purple, blue.", "then press and hold", "It’s done", "Show me how")

    @Test fun freeingStaysRed() = freeing("free-stays-red", "The reset didn’t take: why, and again.", "too far apart", "It’s done", "Show me how", "It stays red")

    /** In large text the button to the next page stands below the fold, where no tap finds it: only the first page is taken so. */
    private fun freeing(name: String, shows: String, says: String, vararg taps: String) = picture(
        name, "Pair a pendant", shows, *listOfNotNull(Light, Dark, LargeText.takeIf { taps.isEmpty() }).toTypedArray(),
    ) {
        see(MadeUpDay.WORKING)
        open(MadeUpFreeing)
        for (each in taps) tap(each)
        see(says)
    }

    private object MadeUpFreeing : Page {
        @Composable override fun Content(app: App) = PageFrame(app, "Pair a pendant") { padding ->
            ScrollingColumn(padding) { FreePendant(kind = null, holder = "your iPhone", canPairAnother = true) {} }
        }
    }

    private fun pairing(
        name: String, shows: String, says: String, phase: PendantPairing, kind: PendantKind? = null, vararg looks: Look = arrayOf(Light),
    ) = picture(name, "Pair a pendant", shows, *looks) {
        see(MadeUpDay.WORKING)
        open(MadeUpPairing(phase, kind))
        see(says)
    }

    private fun open(page: Page) {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val activity = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).single() as MainActivity
            ViewModelProvider(activity)[App::class.java].pages.open(page)
        }
    }

    private class MadeUpPairing(private val phase: PendantPairing, private val kind: PendantKind?) : Page {
        @Composable override fun Content(app: App) = PageFrame(app, "Pair a pendant") { padding ->
            ScrollingColumn(padding) {
                PairPendantSheet(
                    phase, kind, allow = {}, pick = {}, scanAgain = {}, notThisOne = {}, cancel = {}, done = {}, fix = {}, stepsLeft = emptyList(),
                )
            }
        }
    }
}
