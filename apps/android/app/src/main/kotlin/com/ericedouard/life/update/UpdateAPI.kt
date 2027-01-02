package com.ericedouard.life.update

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.ComputerSystem

/** Android's own newest version comes with the answer, never the iPhone's. */
private const val PATH = "/host-update?phone=android"

/** The newest version of this app his computer knows of; null: none, or it does not check (`host-update-routes.ts`). */
suspend fun LifeAPI.readNewestVersion(): String? {
    val reply = exchange(PATH)
    if (reply.code !in 200..299) throw LifeError.Failed("Life answered ${reply.code}.", reply.code)
    return reply.header("Life-Android-Version")
}

/** Where an update of Life on his computer stands, as its own updater says (`HostUpdate.swift`, `host-update-status.ts`). */
@Serializable
data class HostUpdate(
    val platform: Platform,
    val phase: Phase,
    /** The version it runs. */
    val current: String,
    val target: String? = null,
    val notes: String? = null,
    /** He said Later to this version. */
    @SerialName("deferred") val isDeferred: Boolean = false,
    val attemptId: String? = null,
    val stage: String? = null,
    val startedAt: Long? = null,
    val stageAt: Long? = null,
    val progress: Progress? = null,
    val reason: String? = null,
    val requiredBytes: Long? = null,
    val dataState: String? = null,
    val capabilities: List<String> = emptyList(),
    val lastCheckedAt: Long? = null,
    /** The offered version is on the computer already: installing it downloads nothing. */
    @SerialName("downloaded") val isDownloaded: Boolean = false,
    val satellite: Satellite? = null,
    val lastFailure: LastFailure? = null,
    private val offerId: String? = null,
    private val recoveryOfferId: String? = null,
) {
    @Serializable data class LastFailure(
        val attemptId: String,
        val phase: Phase,
        val target: String? = null,
        val reason: String? = null,
        val dataState: String? = null,
        val at: Long,
    ) {
        /** Stable failure identity: `attemptId` when non-empty, else `phase|target`. */
        val failureIdentityKey: String?
            get() {
                if (phase !in setOf(Phase.Failed, Phase.RolledBack, Phase.Manual)) return null
                val trimmed = attemptId.trim()
                return if (trimmed.isNotEmpty()) trimmed else "${phase.wireName}|${target.orEmpty()}"
            }
    }
    @Serializable data class SatelliteHostComputer(
        val shape: String,
        val hasScreen: Boolean? = null,
    )

    @Serializable data class Satellite(
        val name: String,
        val hostComputer: SatelliteHostComputer? = null,
        val shape: String? = null,
        val state: String? = null,
        val version: String? = null,
        val updateState: String? = null,
        val availableVersion: String? = null,
    )
    @Serializable enum class Platform {
        @SerialName("mac") Mac,
        @SerialName("windows") Windows,
    }

    @Serializable enum class Phase(val wireName: String) {
        @SerialName("current") Current("current"),
        @SerialName("available") Available("available"),
        /** An update only the computer itself can accept. */
        @SerialName("desktop") Desktop("desktop"),
        @SerialName("downloading") Downloading("downloading"),
        @SerialName("waiting") Waiting("waiting"),
        @SerialName("installing") Installing("installing"),
        @SerialName("checking") Checking("checking"),
        @SerialName("updated") Updated("updated"),
        @SerialName("rolledBack") RolledBack("rolledBack"),
        @SerialName("failed") Failed("failed"),
        @SerialName("manual") Manual("manual"),
    }

    @Serializable data class Progress(val completed: Long, val total: Long? = null, val unit: Measure) {
        @Serializable enum class Measure {
            @SerialName("bytes") Bytes,
            @SerialName("steps") Steps,
        }

        /** How far along, only when the computer said out of how much: never an invented measure. */
        val fraction: Float? get() = total?.takeIf { it > 0 }?.let { (completed.toFloat() / it).coerceIn(0f, 1f) }
    }

    enum class Action(val word: String) {
        Update("update"), Later("later"), Skip("skip"), Retry("retry"), Check("check"), Cancel("cancel");

        /** Starts an update, rather than putting one off. */
        val starts get() = this == Update || this == Retry
    }

    val isUnderWay get() = phase in setOf(Phase.Downloading, Phase.Waiting, Phase.Installing, Phase.Checking)
    val hasFailed get() = phase in setOf(Phase.RolledBack, Phase.Failed, Phase.Manual)

    /** Stable failure identity for a terminal failure status: `attemptId` when non-empty, else `phase|target`.
     * Never includes `recoveryOfferId` or `reason`. */
    val failureIdentityKey: String?
        get() {
            if (!hasFailed) return null
            val trimmed = attemptId?.trim().orEmpty()
            return if (trimmed.isNotEmpty()) trimmed else "${phase.wireName}|${target.orEmpty()}"
        }

    /** The version he may accept from here, by the id the computer gave it. */
    val offer: String? get() = offerId?.takeIf { phase == Phase.Available && !target.isNullOrEmpty() && target != current && ID.matches(it) }

    /** What he may answer after a failure. */
    val recoveryOffer: String? get() = recoveryOfferId?.takeIf { hasFailed && ID.matches(it) }

    fun supports(action: Action) = action.word in capabilities

    /** His answer as the computer takes it, bound to the very offer shown; null when it takes none. */
    fun answer(action: Action): String? {
        val (name, id) = when (action) {
            Action.Update, Action.Later -> "offerId" to (offer ?: return null)
            Action.Skip -> {
                if (!supports(action)) return null
                offer?.let { "offerId" to it } ?: ("recoveryOfferId" to (recoveryOffer ?: return null))
            }
            Action.Retry -> if (supports(action)) "recoveryOfferId" to (recoveryOffer ?: return null) else return null
            Action.Check -> return if (supports(action)) buildJsonObject { put("action", action.word) }.toString() else null
            Action.Cancel -> {
                val id = attemptId?.takeIf { supports(action) && phase in setOf(Phase.Waiting, Phase.Downloading) && ID.matches(it) } ?: return null
                "attemptId" to id
            }
        }
        return buildJsonObject { put("action", action.word); put(name, id) }.toString()
    }

    companion object {
        private val ID = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
        private val VERSION = Regex("""[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?""")

        fun of(text: String): HostUpdate? = runCatching { LifeAPI.json.decodeFromString<HostUpdate>(text) }.getOrNull()?.takeIf {
            VERSION.matches(it.current) && it.target?.let(VERSION::matches) != false && it.notes.orEmpty().length <= 2000
        }
    }
}

/** Whether this app and his computer speak the same generation of Life's protocol (`Life-Protocol`, "1-1"): which of the
 * two must be updated first when they do not (`PhoneVersionFit.swift`). */
enum class VersionFit {
    Fits, ComputerTooOld, PhoneTooOld, Unknown;

    companion object {
        private const val SPOKEN = 1
        private val RANGE = Regex("([1-9][0-9]{0,8})-([1-9][0-9]{0,8})")

        fun of(range: String?, spoken: Int = SPOKEN): VersionFit {
            val (first, last) = range?.let(RANGE::matchEntire)?.destructured?.toList()?.map(String::toInt) ?: return Unknown
            return if (first > last) Unknown else if (first > spoken) PhoneTooOld else if (last < spoken) ComputerTooOld else Fits
        }
    }
}

/** What his computer said to a read of its update, or to his answer. */
sealed interface HostUpdateReply {
    data class Status(val update: HostUpdate, val fit: VersionFit = VersionFit.Fits, val hostMovingSince: String? = null) : HostUpdateReply
    /** It answers, and reports no update of its own. */
    data class Inactive(val fit: VersionFit = VersionFit.Fits, val hostMovingSince: String? = null) : HostUpdateReply
    /** It has no such updates for this phone. */
    data object Unavailable : HostUpdateReply
    /** It has his answer: a receipt, never an update done. */
    data object Received : HostUpdateReply
    /** What he answered is no longer offered. */
    data object Stale : HostUpdateReply
    /** His answer never left this phone. */
    data class NotSent(val why: String) : HostUpdateReply
}

/** Reads the update, or gives his answer to it (`HostUpdate.answer`), sent once and never again by itself. */
suspend fun LifeAPI.hostUpdate(answer: String? = null): HostUpdateReply {
    val reply = exchange(PATH, answer)
    val fit = VersionFit.of(reply.header("Life-Protocol"))
    val hostMovingSince = reply.header("Life-Host-Moving")
    return when {
        answer == null && reply.code == 200 -> HostUpdate.of(reply.text)?.let { HostUpdateReply.Status(it, fit, hostMovingSince) }
            // A shape this version of the app cannot read: which of the two is too old still stands.
            ?: if (fit == VersionFit.Unknown) throw LifeError.Failed("Life's answer is not readable.") else HostUpdateReply.Inactive(fit, hostMovingSince)
        answer == null && reply.code == 204 -> HostUpdateReply.Inactive(fit, hostMovingSince)
        answer != null && reply.code == 202 -> HostUpdateReply.Received
        answer != null && reply.code == 409 -> HostUpdateReply.Stale
        reply.code == 403 || reply.code == 404 -> HostUpdateReply.Unavailable
        else -> throw LifeError.Failed("Life answered ${reply.code}.", reply.code)
    }
}

fun computerSystemOf(platform: HostUpdate.Platform?): ComputerSystem = when (platform) {
    HostUpdate.Platform.Mac -> ComputerSystem.Mac
    HostUpdate.Platform.Windows -> ComputerSystem.Windows
    null -> ComputerSystem.Unknown
}

fun ComputerSystem.Companion.of(platform: HostUpdate.Platform?): ComputerSystem = computerSystemOf(platform)
