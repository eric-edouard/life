package com.ericedouard.life.pendant

/**
 * One light the pendant shows: its colours over time, what it means, what to do. The iPhone's `PendantLight` and its
 * tables (the Omi's from firmware 3.0.26's source, not yet checked on a device). The one source of the light guide and every hint.
 */
data class PendantLight(
    val steps: List<Step>, val looks: String, val means: String, val todo: String? = null, val isProblem: Boolean = false,
) {
    enum class Colour { Red, Green, Blue, Purple, White, Orange }

    /** `colour` null: dark. */
    data class Step(val colour: Colour?, val millis: Long)

    /** What is lit `at` this many milliseconds in; null `at`: a still frame, its first colour. */
    fun lit(at: Long?): Colour? {
        if (at == null) return steps.firstNotNullOfOrNull { it.colour }
        var left = at % steps.sumOf { it.millis }
        for (step in steps) {
            if (left < step.millis) return step.colour
            left -= step.millis
        }
        return null
    }

    /** Where the light decides the next step, so one line of it shows. Never on a healthy pendant. */
    enum class Moment(private val omi: String?, private val limitless: String) {
        Looking(
            "Steady red or flashing green on its dock means Omi is ready. Blinking red slowly? Keep it close. " +
                "Life sets its clock when it connects. No light? Press its button or set it on its dock.",
            "Its light should be steady blue: ready to pair. Steady red off the charger? Hold its button until it goes off.",
        ),
        Choosing(
            "They all show red until one connects. Pick one: if it’s yours, its light turns blue.",
            "Only one showing steady blue is ready to pair.",
        ),
        Found(
            "Blue means Omi has a connection. If this phone is still waiting, turn off Bluetooth on your other phone. " +
                "Red is normal between syncs.",
            "Steady blue means it’s waiting to pair. It turns white once it records.",
        ),
        NotConnected(
            "Red on it: on, not connected. Blue: another phone holds it. No light: it’s off or flat.",
            "White on it means it records. Steady red off the charger? Hold its button until it goes off.",
        ),
        NotAnswering(
            "A short red flash each second means safe mode: hold its button 3 seconds, then turn it on.",
            "Paired with another phone? It answers only that one. Steady red off the charger? Hold its button until it goes off. Breathing red or very fast red on it? To restart it, ${PendantKind.Limitless.restart}",
        ),
        StorageFull(null, "10 red blinks, repeating: its storage is full and it stopped recording."),
        ;

        fun hint(kind: PendantKind) = if (kind == PendantKind.Omi) omi else limitless
    }

    companion object {
        private const val SECOND = 1_000L

        private fun steady(colour: Colour?) = listOf(Step(colour, SECOND))

        /** The usual ones first. The firmware ticks once a second: a blink is one second on, one off. */
        val omi = listOf(
            PendantLight(
                listOf(Step(Colour.Red, SECOND), Step(null, SECOND)),
                "Red for a second, then dark or blue for a second", "Waiting for its clock to be set",
                "Keep it near your phone. Life sets the clock when it connects.",
            ),
            PendantLight(steady(Colour.Blue), "Steady blue", "Connected to a phone"),
            PendantLight(
                steady(Colour.Red), "Steady red", "On and disconnected",
                "Normal between syncs. Steady red on its dock with no green means it isn’t detecting power; check the dock or restart it.",
            ),
            PendantLight(
                listOf(Step(Colour.Green, SECOND), Step(Colour.Red, SECOND)),
                "Green, then red or blue, each second", "Charging (blue while connected)",
            ),
            PendantLight(steady(Colour.Green), "Steady green", "On its charger, nearly full"),
            PendantLight(steady(null), "No light", "Off, or its battery is empty", "Charge it, then press its button."),
            PendantLight(
                listOf(Step(Colour.Red, 50), Step(null, 950)),
                "A short red flash each second", "Safe mode, after a crash: it only takes an update",
                "Hold its button 3 seconds to switch it off, then turn it on.", isProblem = true,
            ),
            PendantLight(
                listOf(
                    Step(Colour.Red, 300), Step(null, 500), Step(Colour.Purple, 300), Step(null, 200), Step(Colour.Purple, 300), Step(null, 1_200),
                ),
                "As it starts, a red flash, then blinks in another colour, like purple", "A part of it failed to start",
                "Contact Omi support.", isProblem = true,
            ),
        )

        /** `count` red blinks within each `cycle`, one every `every`. */
        private fun blinks(count: Int, on: Long, every: Long, cycle: Long) =
            List(count) { listOf(Step(Colour.Red, on), Step(null, every - on)) }.flatten().let { if (cycle > every * count) it + Step(null, cycle - every * count) else it }

        val limitless = listOf(
            PendantLight(steady(Colour.White), "Steady white", "Recording"),
            PendantLight(listOf(Step(Colour.White, 1_200), Step(Colour.Orange, 1_200)), "White, then orange", "Recording while charging"),
            PendantLight(listOf(Step(Colour.White, 1_200), Step(Colour.Green, 1_200)), "White, then green", "Recording, fully charged"),
            PendantLight(steady(Colour.Blue), "Steady blue", "Ready to pair"),
            PendantLight(
                blinks(3, on = 250, every = 500, cycle = 3_200), "3 red blinks, repeating", "Its clock needs setting before it records again",
                "Connect it to this phone: Life sets it.", isProblem = true,
            ),
            PendantLight(
                blinks(10, on = 150, every = 300, cycle = 4_600), "10 red blinks, repeating", "Storage full: it stopped recording",
                "Keep it near this phone until it syncs fully.", isProblem = true,
            ),
            PendantLight(
                blinks(4, on = 180, every = 360, cycle = 5_000), "4 red blinks every 5 seconds", "Too hot or too cold",
                "Bring it back to room temperature.", isProblem = true,
            ),
            PendantLight(
                blinks(1, on = 1_500, every = 3_000, cycle = 3_000), "Breathing red", "Its microphone didn’t start", "To restart it, ${PendantKind.Limitless.restart}", isProblem = true,
            ),
            PendantLight(
                blinks(1, on = 60, every = 120, cycle = 120), "Very fast red", "It failed to start",
                "To restart it, ${PendantKind.Limitless.restart}", isProblem = true,
            ),
            PendantLight(
                steady(Colour.Red), "Steady red off the charger", "Recovery mode",
                "Hold its button 10 seconds or more, until the light goes off. Then press it once.", isProblem = true,
            ),
            PendantLight(steady(Colour.Purple), "Steady purple", "Factory reset: it erases audio not synced yet", isProblem = true),
        )

        fun all(kind: PendantKind) = if (kind == PendantKind.Omi) omi else limitless

        fun hint(problem: PendantProblem, kind: PendantKind): String? = when (problem) {
            PendantProblem.OutOfRange -> Moment.NotConnected.hint(kind)
            PendantProblem.Copy(CopyFailure.NotAnswering) -> Moment.NotAnswering.hint(kind)
            PendantProblem.Copy(CopyFailure.Interrupted) -> "To restart it, ${kind.restart}"
            PendantProblem.PendantFull -> Moment.StorageFull.hint(kind)
            else -> null
        }
    }
}
