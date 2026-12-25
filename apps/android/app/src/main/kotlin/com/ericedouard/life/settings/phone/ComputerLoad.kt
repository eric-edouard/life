package com.ericedouard.life.settings.phone

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject

/**
 * Computer processor, memory, and disk readings (`read_system_resource_samples`, `#5409`).
 * Orange/red memory and disk offer explicit Ask Life actions; CPU never does, and nothing cleans up directly.
 */
@Serializable
data class ComputerLoad(
    val cpu: Part? = null,
    val memory: Part? = null,
    val disk: Part? = null,
) {
    @Serializable
    enum class Level {
        @SerialName("fine") Fine,
        @SerialName("orange") Orange,
        @SerialName("red") Red,
        @SerialName("unknown") Unknown,
    }

    @Serializable
    data class Part(
        val level: Level = Level.Unknown,
        /** Percent used, never free. */
        val percent: Int,
        /** Disk alone. */
        val freeGb: Int? = null,
    )

    data class AskAction(
        val id: String,
        val title: String,
        val prompt: String,
    )

    enum class Kind(val label: String) {
        Cpu("CPU"),
        Memory("Memory"),
        Disk("Disk");

        fun words(part: Part?): String = when {
            part == null -> "Unknown"
            this == Cpu -> when (part.level) {
                Level.Red -> "Overloaded"
                Level.Orange -> "Working hard"
                else -> "Fine"
            }
            this == Memory -> when (part.level) {
                Level.Red -> "Almost full"
                Level.Orange -> "Getting full"
                else -> "Fine"
            }
            else -> part.freeGb?.let { "$it GB free" } ?: "Unknown"
        }

        /** Explicit Ask Life actions for orange/red memory and disk only; never CPU, never direct cleanup. */
        fun askActions(part: Part?): List<AskAction> {
            if (part == null || (part.level != Level.Orange && part.level != Level.Red)) return emptyList()
            return when (this) {
                Cpu -> emptyList()
                Memory -> listOf(
                    AskAction(
                        id = "memory.usage",
                        title = "What’s using the most memory?",
                        prompt = "What’s using the most memory on my computer right now?",
                    ),
                    AskAction(
                        id = "memory.free",
                        title = "Help me free up memory",
                        prompt = "Help me free up memory on my computer. Show me options first and don’t close or delete anything without my approval.",
                    ),
                )
                Disk -> listOf(
                    AskAction(
                        id = "disk.usage",
                        title = "What’s using the most disk space?",
                        prompt = "What’s using the most disk space on my computer right now?",
                    ),
                    AskAction(
                        id = "disk.free",
                        title = "Help me free up disk space",
                        prompt = "Help me free up disk space on my computer. Show me options first and don’t delete or move anything without my approval.",
                    ),
                )
            }
        }

        fun spoken(part: Part?): String =
            if (part == null) "$label, unknown" else "$label, ${part.percent}% used, ${words(part).lowercase()}"
    }

    operator fun get(kind: Kind): Part? = when (kind) {
        Kind.Cpu -> cpu
        Kind.Memory -> memory
        Kind.Disk -> disk
    }

    @Serializable
    private data class Envelope(val computer: ComputerLoad)

    companion object {
        fun parse(text: String): ComputerLoad =
            wireJson.decodeFromString<Envelope>(text).computer
    }
}

suspend fun LifeAPI.readComputerLoad(): ComputerLoad {
    val text = call("read_system_resource_samples", buildJsonObject {})
    return failingAsLifeError { ComputerLoad.parse(text) }
}
