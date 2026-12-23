package com.ericedouard.life.location

import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Where the phone was at one moment, as the voice server's `POST /location-history` takes it. The place has no name: asking for
 * one would send it to Google. */
@Serializable
data class PlaceFix(val accuracyM: Double, val latitude: Double, val longitude: Double, val observedAt: String) {
    companion object {
        /** The iPhone's limit: a vaguer one would name the wrong place. */
        private const val MAX_ACCURACY_M = 100f

        /** `accuracyM` null: Android gave none. */
        fun of(accuracyM: Float?, latitude: Double, longitude: Double, at: Long): PlaceFix? =
            if (accuracyM == null || accuracyM !in 0f..MAX_ACCURACY_M) null
            else PlaceFix(accuracyM.toDouble(), latitude, longitude, Instant.ofEpochMilli(at).toString())
    }
}

/** The fixes his computer does not have yet, a line each. One goes once the computer answered that it has it (sent twice, it is
 * stored once there), and all of them as location ends for this phone: sync off, the pendant forgotten, location no longer
 * allowed, or another computer paired. */
class FixStore(private val file: File) {
    /** On a line of its own, after whatever a write cut short left. `isWanted` is asked under `clear`'s lock: what ends location
     * is written before its `clear`, so a fix taken meanwhile is never kept. */
    @Synchronized fun add(fix: PlaceFix, isWanted: () -> Boolean = { true }) {
        if (isWanted()) file.appendText("\n" + Json.encodeToString(fix))
    }

    @Synchronized fun clear() {
        file.delete()
        next.delete()
    }

    /** `sent`'s rewrite, before it takes the file's place: a killed app may leave it. */
    private val next = File("${file.path}.next")

    @Synchronized fun waiting(): List<PlaceFix> =
        if (!file.exists()) emptyList() else file.readLines().mapNotNull { runCatching { Json.decodeFromString<PlaceFix>(it) }.getOrNull() }

    @Synchronized fun sent(fixes: List<PlaceFix>) {
        next.writeText((waiting() - fixes.toSet()).joinToString("") { "\n" + Json.encodeToString(it) })
        Files.move(next.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }
}
