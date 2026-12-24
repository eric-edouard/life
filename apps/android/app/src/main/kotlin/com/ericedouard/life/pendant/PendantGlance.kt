package com.ericedouard.life.pendant

/** What the home screen widget says: the Pendant page's own reading, in two lines and a battery. It says a pause a
 * Limitless Pendant confirmed, never that one records: an Omi doesn't say. */
data class PendantGlance(val headline: String, val detail: String, val battery: String?, val tone: Tone) {
    enum class Tone { Fine, NeedsHim, Off }

    /** All of it, for TalkBack. */
    val sentence get() = listOfNotNull("Pendant", headline, detail.trimEnd('.').ifEmpty { null }, battery?.let { "Battery $it" }).joinToString(". ")

    companion object {
        fun of(reading: PendantReading, omi: OmiFacts, now: Long, clock: (Long) -> String): PendantGlance {
            val line = reading.line
            val problem = reading.problems.firstOrNull()
            return PendantGlance(
                headline = if (line is PendantReading.Line.SyncedAt) "Synced" else line.words(clock),
                detail = when {
                    problem != null -> problem.todo
                    line == PendantReading.Line.NoPendant -> "Open Life to pair one."
                    else -> omi.copiedAt?.let { (if (line is PendantReading.Line.SyncedAt) "" else "Last synced ") + clock(it) }.orEmpty()
                },
                battery = omi.battery?.takeIf { line != PendantReading.Line.NoPendant }?.let { batteryWords(omi, null, now, clock) },
                tone = when {
                    problem != null -> Tone.NeedsHim
                    line == PendantReading.Line.NoPendant || line == PendantReading.Line.SyncOff || line == PendantReading.Line.Checking -> Tone.Off
                    // Nothing records: never the colour of a pendant in sync.
                    line == PendantReading.Line.Paused -> Tone.Off
                    else -> Tone.Fine
                },
            )
        }

        /** When what it says turns out of date by the clock alone, or null. */
        fun changesAt(status: PendantStatus, now: Long): Long? = listOfNotNull(
            status.apartSince?.plus(PendantReading.OUT_OF_RANGE_MILLIS), status.omi.batteryAt + BATTERY_FRESH_MILLIS + 1,
        ).filter { it > now }.minOrNull()
    }
}
