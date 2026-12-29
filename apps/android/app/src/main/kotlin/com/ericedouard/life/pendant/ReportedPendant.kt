package com.ericedouard.life.pendant

import android.content.SharedPreferences
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.OutOfReachReason
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * Pendant state reported by the paired computer (`GET /status/live`).
 * Pure twin of `apps/ios/Kit/Sources/ServerAPI/ReportedPendant.swift`:
 * holds the here/elsewhere/none choice, the names and the words.
 */
data class ReportedPendant(
    val batteryPercent: Int? = null,
    val charging: String? = null,
    val connection: String,
    val isAskingPhone: Boolean? = null,
    val knownAtMillis: Long,
    val linkedPlatform: Platform = Platform.Unknown,
    val recording: String,
    val recordingKnownAtMillis: Long,
) {
    enum class Platform {
        Ios,
        Android,
        Unknown;

        companion object {
            fun of(raw: String?): Platform = when (raw) {
                "ios" -> Ios
                "android" -> Android
                else -> Unknown
            }
        }
    }

    enum class Viewer {
        Iphone,
        Android,
        Mac,
    }

    sealed interface Place {
        data object Here : Place
        data class Elsewhere(val reported: ReportedPendant) : Place
        data object None : Place
    }

    data class Facts(
        val isRecording: Boolean?,
        val lastRecording: Boolean?,
        val atMillis: Long,
        val battery: Int?,
        val batteryAtMillis: Long,
        val isBatteryCurrent: Boolean,
        val isCharging: Boolean,
        val isLow: Boolean,
    )

    fun facts(nowMillis: Long, isHostAway: Boolean = false): Facts {
        val connected = connection == "ready"
        val ageMillis = nowMillis - knownAtMillis
        val current = connected && ageMillis <= BATTERY_CURRENT_MILLIS
        val last: Boolean? = when (recording) {
            "recording" -> true
            "not_recording", "paused" -> false
            else -> null
        }
        val live = connected && !isHostAway && ageMillis <= OVERDUE_AFTER_MILLIS
        val chargingNow = current && charging == "charging"
        val battery = if (connected) batteryPercent else null
        val isLow = current && !chargingNow && battery != null && battery <= LOW_BATTERY_PERCENT
        return Facts(
            isRecording = if (live) last else null,
            lastRecording = last,
            atMillis = recordingKnownAtMillis,
            battery = battery,
            batteryAtMillis = knownAtMillis,
            isBatteryCurrent = current,
            isCharging = chargingNow,
            isLow = isLow,
        )
    }

    fun linkedLine(viewer: Viewer = Viewer.Android): String =
        "Linked to ${holderName(viewer, linkedPlatform)}"

    fun stillLinkedLine(viewer: Viewer = Viewer.Android): String =
        "Still linked to ${holderName(viewer, linkedPlatform)}. If you no longer have that phone, remove it in Connected apps."

    companion object {
        /** 6 hours heartbeat period + 5 minutes delivery allowance. */
        const val OVERDUE_AFTER_MILLIS = 6 * 3_600_000L + 5 * 60_000L
        const val BATTERY_CURRENT_MILLIS = 6 * 60_000L
        private const val LOW_BATTERY_PERCENT = 20

        /**
         * One pure choice for every surface (button, page, Settings tile, setup, local alerts):
         * 1. Connected here (including an Omi resting between syncs): [Place.Here].
         * 2. Otherwise, another paired phone holds it (`isAskingPhone == false`, or Mac viewer with any report):
         *    [Place.Elsewhere]. An unknown asking phone (`isAskingPhone == null`) on a phone never gives Elsewhere.
         * 3. Otherwise, today's behaviour: [Place.Here] if this phone knows a pendant, else [Place.None].
         */
        fun place(
            viewer: Viewer = Viewer.Android,
            isConnectedHere: Boolean,
            hasKnownPendant: Boolean,
            reported: ReportedPendant?,
        ): Place {
            if (isConnectedHere) return Place.Here
            if (reported != null) {
                when (viewer) {
                    Viewer.Mac -> return Place.Elsewhere(reported)
                    Viewer.Iphone, Viewer.Android -> if (reported.isAskingPhone == false) return Place.Elsewhere(reported)
                }
            }
            return if (hasKnownPendant) Place.Here else Place.None
        }

        fun holderName(viewer: Viewer, platform: Platform): String = when (viewer) {
            Viewer.Iphone -> when (platform) {
                Platform.Ios -> "your other iPhone"
                Platform.Android -> "your Android phone"
                Platform.Unknown -> "your other phone"
            }
            Viewer.Android -> when (platform) {
                Platform.Ios -> "your iPhone"
                Platform.Android, Platform.Unknown -> "your other phone"
            }
            Viewer.Mac -> when (platform) {
                Platform.Ios -> "your iPhone"
                Platform.Android -> "your Android phone"
                Platform.Unknown -> "your phone"
            }
        }

        /**
         * One rule for visibility of pendant controls: "I don't use one" only hides them
         * when no pendant is held here or elsewhere.
         */
        fun isEffectiveNoPendant(hasNoPendant: Boolean, place: Place): Boolean =
            hasNoPendant && place is Place.None

        fun pairHereTitle(viewer: Viewer = Viewer.Android): String? = when (viewer) {
            Viewer.Iphone, Viewer.Android -> "Pair a pendant here"
            Viewer.Mac -> null
        }

        /**
         * "at 19:10" / "at 7:10 PM" for today; "on 28 Dec at 19:10" / "on Dec 28 at 7:10 PM" for another day.
         * Never repeats "at".
         */
        fun whenPhrase(
            atMillis: Long,
            nowMillis: Long,
            zone: ZoneId = ZoneId.systemDefault(),
            locale: Locale = Locale.getDefault(),
            is24Hour: Boolean? = null,
        ): String {
            val instant = Instant.ofEpochMilli(atMillis).atZone(zone)
            val now = Instant.ofEpochMilli(nowMillis).atZone(zone)
            val timeFmt = when (is24Hour) {
                true -> DateTimeFormatter.ofPattern("HH:mm", locale)
                false -> DateTimeFormatter.ofPattern("h:mm a", locale)
                null -> DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale)
            }
            val time = instant.format(timeFmt)
            if (instant.toLocalDate() == now.toLocalDate()) return "at $time"
            val dayPattern = if (locale.country.equals("US", ignoreCase = true)) "MMM d" else "d MMM"
            val day = instant.format(DateTimeFormatter.ofPattern(dayPattern, locale))
            return "on $day at $time"
        }

        /** State line for a reported pendant. Never shows a start time. */
        fun stateLine(
            facts: Facts?,
            nowMillis: Long,
            zone: ZoneId = ZoneId.systemDefault(),
            locale: Locale = Locale.getDefault(),
            is24Hour: Boolean? = null,
        ): String {
            val recorded = facts?.lastRecording ?: return "Recording status unknown"
            if (facts.isRecording != null) return if (recorded) "Recording" else "Paused"
            val whenText = whenPhrase(facts.atMillis, nowMillis, zone, locale, is24Hour)
            return if (recorded) "Was recording $whenText" else "Wasn’t recording $whenText"
        }

        @Serializable
        private data class WireEnvelope(val pendant: WirePendant? = null)

        @Serializable
        private data class WirePendant(
            val batteryPercent: Int? = null,
            val charging: String? = null,
            val connection: String,
            val isAskingPhone: Boolean? = null,
            val knownAt: String,
            val linkedPlatform: String? = null,
            val recording: String,
            val recordingKnownAt: String,
        )

        private val json = Json { ignoreUnknownKeys = true }

        fun decodeEnvelope(body: String): ReportedPendant? {
            val envelope = json.decodeFromString<WireEnvelope>(body)
            val p = envelope.pendant ?: return null
            return ReportedPendant(
                batteryPercent = p.batteryPercent,
                charging = p.charging,
                connection = p.connection,
                isAskingPhone = p.isAskingPhone,
                knownAtMillis = Instant.parse(p.knownAt).toEpochMilli(),
                linkedPlatform = Platform.of(p.linkedPlatform),
                recording = p.recording,
                recordingKnownAtMillis = Instant.parse(p.recordingKnownAt).toEpochMilli(),
            )
        }
    }
}

interface ReportedPendantReader {
    suspend fun read(): ReportedPendant?
}

/** Reads `GET /status/live` from the paired computer's voice server. */
class ReportedPendantAPI(private val pairing: Pairing, http: OkHttpClient) : ReportedPendantReader {
    private val client = http.newBuilder()
        .callTimeout(8, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .build()

    override suspend fun read(): ReportedPendant? = withContext(Dispatchers.IO) {
        val url = pairing.server.toHttpUrl().newBuilder()
            .addPathSegment("status")
            .addPathSegment("live")
            .build()
        val request = Request.Builder()
            .url(url)
            .header("cache-control", "no-store")
            .get()
            .build()
        try {
            runInterruptible {
                client.newCall(request).execute().use { response ->
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) {
                        throw LifeError.Failed("Your computer answered ${response.code}.", status = response.code)
                    }
                    ReportedPendant.decodeEnvelope(response.body.string())
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw LifeError.of(e)
        }
    }
}

data class ReportedPendantState(
    val report: ReportedPendant? = null,
    val failureCount: Int = 0,
    val outOfReachReason: OutOfReachReason? = null,
    val pairingId: String? = null,
) {
    val isHostAway: Boolean get() = failureCount >= 2

    fun place(isConnectedHere: Boolean, hasKnownPendant: Boolean): ReportedPendant.Place =
        ReportedPendant.place(
            viewer = ReportedPendant.Viewer.Android,
            isConnectedHere = isConnectedHere,
            hasKnownPendant = hasKnownPendant,
            reported = report,
        )
}

/**
 * Holds the latest reported pendant from the paired computer.
 * Makes no reads while a pendant is connected here, and persists the last "held elsewhere"
 * answer per pairing so background relaunches never fire false "not answering" alerts while
 * never silencing the phone that actually holds the pendant.
 */
class ReportedPendantStore(
    private val api: () -> ReportedPendantReader?,
    private val pairingId: () -> String?,
    private val prefs: SharedPreferences? = null,
) {
    private val _state = MutableStateFlow(ReportedPendantState())
    val state: StateFlow<ReportedPendantState> = _state.asStateFlow()
    private val localConnectEpoch = java.util.concurrent.atomic.AtomicLong(0L)

    private fun readPersistedPairing(): String? = prefs?.getString(KEY_ELSEWHERE_PAIRING, null)

    private fun writePersistedPairing(id: String?) {
        val editor = prefs?.edit() ?: return
        if (id != null) editor.putString(KEY_ELSEWHERE_PAIRING, id) else editor.remove(KEY_ELSEWHERE_PAIRING)
        editor.apply()
    }

    /**
     * Called once when the pendant transitions to connected here: forgets any in-memory report,
     * invalidates any in-flight read, and clears the persisted disk note.
     */
    fun noteConnectedHere() {
        localConnectEpoch.incrementAndGet()
        writePersistedPairing(null)
        _state.value = ReportedPendantState(pairingId = _state.value.pairingId)
    }

    fun syncPairing(nextId: String?) {
        val prev = _state.value.pairingId
        if (prev != nextId) {
            if (prev != null) writePersistedPairing(null)
            _state.value = ReportedPendantState(pairingId = nextId)
        }
    }

    /**
     * Pure read — never writes to disk.
     * True when the pendant is held by another phone, including after a background relaunch before
     * the first live read (persisted per pairing). Always false when connected here.
     */
    fun isHeldElsewhere(isConnectedHere: Boolean, hasKnownPendant: Boolean): Boolean {
        if (isConnectedHere) return false
        val currentId = pairingId() ?: return false
        val current = _state.value
        if (current.pairingId == currentId && current.report != null) {
            return current.place(isConnectedHere = false, hasKnownPendant = hasKnownPendant) is ReportedPendant.Place.Elsewhere
        }
        return readPersistedPairing() == currentId
    }

    suspend fun refreshOnce(isConnectedHere: Boolean) {
        val currentId = pairingId()
        syncPairing(currentId)
        if (isConnectedHere || currentId == null) return
        val client = api() ?: return
        val startEpoch = localConnectEpoch.get()
        try {
            val next = client.read()
            if (pairingId() != currentId || localConnectEpoch.get() != startEpoch) return
            val nextState = ReportedPendantState(
                report = next,
                failureCount = 0,
                outOfReachReason = null,
                pairingId = currentId,
            )
            _state.value = nextState
            val elsewhere = nextState.place(isConnectedHere = false, hasKnownPendant = false) is ReportedPendant.Place.Elsewhere
            writePersistedPairing(if (elsewhere) currentId else null)
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            if (pairingId() != currentId || localConnectEpoch.get() != startEpoch) return
            val prev = _state.value
            val reason = when (e) {
                is LifeError.UnknownPhone -> OutOfReachReason.UnknownPhone
                else -> OutOfReachReason.NotAnswering
            }
            _state.value = prev.copy(
                failureCount = prev.failureCount + 1,
                outOfReachReason = reason,
            )
        }
    }

    companion object {
        internal const val KEY_ELSEWHERE_PAIRING = "reported_pendant_elsewhere_pairing"
    }
}
