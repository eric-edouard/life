package com.ericedouard.life.pendant

import android.content.SharedPreferences
import com.ericedouard.life.maclink.Pairing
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
         * 2. Otherwise, another paired phone holds it (`isAskingPhone == false`, or Mac viewer with any report)
         *    and its sighting is strictly newer than the last time the pendant was connected here: [Place.Elsewhere].
         *    An unknown asking phone (`isAskingPhone == null`) on a phone never gives Elsewhere.
         * 3. Otherwise, today's behaviour: [Place.Here] if this phone knows a pendant, else [Place.None].
         */
        fun place(
            viewer: Viewer = Viewer.Android,
            isConnectedHere: Boolean,
            hasKnownPendant: Boolean,
            reported: ReportedPendant?,
            lastConnectedHereAtMillis: Long? = null,
        ): Place {
            if (isConnectedHere) return Place.Here
            if (reported != null && isNewerThanLocalConnection(reported.recordingKnownAtMillis, lastConnectedHereAtMillis)) {
                when (viewer) {
                    Viewer.Mac -> return Place.Elsewhere(reported)
                    Viewer.Iphone, Viewer.Android -> if (reported.isAskingPhone == false) return Place.Elsewhere(reported)
                }
            }
            return if (hasKnownPendant) Place.Here else Place.None
        }

        /** Strict `>`: prefers alerting over silence when clocks tie. */
        fun isNewerThanLocalConnection(sightingAtMillis: Long, lastConnectedHereAtMillis: Long?): Boolean =
            lastConnectedHereAtMillis == null || sightingAtMillis > lastConnectedHereAtMillis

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
            Viewer.Iphone, Viewer.Android -> "Move it here"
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
    val lastConnectedHereAtMillis: Long? = null,
) {
    val isHostAway: Boolean get() = failureCount >= 2

    fun place(isConnectedHere: Boolean, hasKnownPendant: Boolean): ReportedPendant.Place =
        ReportedPendant.place(
            viewer = ReportedPendant.Viewer.Android,
            isConnectedHere = isConnectedHere,
            hasKnownPendant = hasKnownPendant,
            reported = report,
            lastConnectedHereAtMillis = lastConnectedHereAtMillis,
        )
}

/**
 * Holds the latest reported pendant from the paired computer.
 * Makes no reads while a pendant is connected here, and compares each sighting's `recordingKnownAtMillis`
 * against the last moment the pendant was connected here (persisted per pairing).
 */
class ReportedPendantStore(
    private val api: () -> ReportedPendantReader?,
    private val pairingId: () -> String?,
    private val prefs: SharedPreferences? = null,
) {
    private val lock = Any()
    private val _state = MutableStateFlow(ReportedPendantState())
    val state: StateFlow<ReportedPendantState> = _state.asStateFlow()

    private fun readLongIfMatching(pairingKey: String, key: String): Long? {
        val p = prefs ?: return null
        if (p.getString(KEY_PAIRING, null) != pairingKey) return null
        val v = p.getLong(key, Long.MIN_VALUE)
        return if (v == Long.MIN_VALUE) null else v
    }

    private fun writeTimestamp(pairingKey: String, key: String, value: Long?) {
        val p = prefs ?: return
        val editor = p.edit()
        if (p.getString(KEY_PAIRING, null) != pairingKey) {
            editor.remove(KEY_LAST_CONNECTED_MS).remove(KEY_ELSEWHERE_SIGHTING_MS)
            editor.putString(KEY_PAIRING, pairingKey)
        }
        if (value != null) editor.putLong(key, value) else editor.remove(key)
        editor.apply()
    }

    /** Records the latest moment the pendant was connected here (connect, disconnect while known, or launch if connected). */
    fun noteLocalConnection(nowMillis: Long = System.currentTimeMillis()) {
        val currentId = pairingId() ?: return
        synchronized(lock) {
            val existing = readLongIfMatching(currentId, KEY_LAST_CONNECTED_MS)
            val latest = if (existing != null && existing > nowMillis) existing else nowMillis
            writeTimestamp(currentId, KEY_LAST_CONNECTED_MS, latest)
            _state.value = _state.value.copy(pairingId = currentId, lastConnectedHereAtMillis = latest)
        }
    }

    /** Clears the local connection timestamp when the owner forgets the pendant on this phone. */
    fun forgetLocalConnection() {
        val currentId = pairingId() ?: return
        synchronized(lock) {
            writeTimestamp(currentId, KEY_LAST_CONNECTED_MS, null)
            _state.value = _state.value.copy(lastConnectedHereAtMillis = null)
        }
    }

    /** Clears all memory and persisted pendant state on unpair (`Store.left()`). */
    fun clearPairing() {
        synchronized(lock) {
            prefs?.edit()?.remove(KEY_PAIRING)?.remove(KEY_LAST_CONNECTED_MS)?.remove(KEY_ELSEWHERE_SIGHTING_MS)?.apply()
            _state.value = ReportedPendantState()
        }
    }

    fun syncPairing(nextId: String?) {
        synchronized(lock) {
            val prev = _state.value.pairingId
            if (prev != nextId) {
                if (prev != null || nextId == null) {
                    prefs?.edit()?.remove(KEY_PAIRING)?.remove(KEY_LAST_CONNECTED_MS)?.remove(KEY_ELSEWHERE_SIGHTING_MS)?.apply()
                }
                val lastHere = nextId?.let { readLongIfMatching(it, KEY_LAST_CONNECTED_MS) }
                _state.value = ReportedPendantState(pairingId = nextId, lastConnectedHereAtMillis = lastHere)
            }
        }
    }

    /**
     * Pure read — never writes to disk. Uses the same `sightingAt > lastConnectedHereAt` rule.
     */
    fun isHeldElsewhere(isConnectedHere: Boolean, hasKnownPendant: Boolean): Boolean {
        if (isConnectedHere) return false
        val currentId = pairingId() ?: return false
        return synchronized(lock) {
            val current = _state.value
            val lastHere = if (current.pairingId == currentId) {
                current.lastConnectedHereAtMillis ?: readLongIfMatching(currentId, KEY_LAST_CONNECTED_MS)
            } else {
                readLongIfMatching(currentId, KEY_LAST_CONNECTED_MS)
            }
            if (current.pairingId == currentId && current.report != null) {
                ReportedPendant.place(
                    viewer = ReportedPendant.Viewer.Android,
                    isConnectedHere = false,
                    hasKnownPendant = hasKnownPendant,
                    reported = current.report,
                    lastConnectedHereAtMillis = lastHere,
                ) is ReportedPendant.Place.Elsewhere
            } else {
                val sighting = readLongIfMatching(currentId, KEY_ELSEWHERE_SIGHTING_MS) ?: return@synchronized false
                ReportedPendant.isNewerThanLocalConnection(sighting, lastHere)
            }
        }
    }

    suspend fun refreshOnce(isConnectedHere: Boolean) {
        val currentId = pairingId()
        syncPairing(currentId)
        if (isConnectedHere || currentId == null) return
        val client = api() ?: return
        try {
            val next = client.read()
            synchronized(lock) {
                if (pairingId() != currentId) return
                val lastHere = readLongIfMatching(currentId, KEY_LAST_CONNECTED_MS)
                _state.value = ReportedPendantState(
                    report = next,
                    failureCount = 0,
                    outOfReachReason = null,
                    pairingId = currentId,
                    lastConnectedHereAtMillis = lastHere,
                )
                val elsewhere = ReportedPendant.place(
                    viewer = ReportedPendant.Viewer.Android,
                    isConnectedHere = false,
                    hasKnownPendant = false,
                    reported = next,
                ) as? ReportedPendant.Place.Elsewhere
                writeTimestamp(currentId, KEY_ELSEWHERE_SIGHTING_MS, elsewhere?.reported?.recordingKnownAtMillis)
            }
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            synchronized(lock) {
                if (pairingId() != currentId) return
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
    }

    companion object {
        internal const val KEY_PAIRING = "reported_pendant_pairing"
        internal const val KEY_LAST_CONNECTED_MS = "reported_pendant_last_connected_ms"
        internal const val KEY_ELSEWHERE_SIGHTING_MS = "reported_pendant_elsewhere_sighting_ms"
    }
}
