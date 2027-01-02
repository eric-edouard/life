package com.ericedouard.life.settings.phone

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import com.ericedouard.life.BuildConfig
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** Wire models matching `apps/voice-server/src/shared/device-reports.ts` (`POST /health/heartbeat`). */
@Serializable
enum class HeartbeatReason {
    @SerialName("periodic") Periodic,
    @SerialName("disconnect") Disconnect,
    @SerialName("storage_incident") StorageIncident,
    @SerialName("write_failure") WriteFailure,
    @SerialName("recording") Recording,
}

@Serializable
data class HeartbeatBuild(
    val appVersion: String,
    val appBuild: String,
    val os: String,
    val device: String,
)

@Serializable
data class HeartbeatConnection(
    val state: String,
    val disconnectReason: String? = null,
    val since: String,
    val lastContact: String? = null,
)

@Serializable
data class HeartbeatRecording(
    val state: String,
    val lastKnown: String? = null,
)

@Serializable
data class HeartbeatBacklog(
    val pages: Long,
    val estimatedSeconds: Double? = null,
    val observedAt: String,
)

@Serializable
data class HeartbeatPendant(
    val batteryPercent: Int? = null,
    val charging: String? = null,
    val isLinked: Boolean? = null,
)

@Serializable
data class HeartbeatPhone(
    val batteryLevel: Double? = null,
    val charging: Boolean? = null,
    val freeBytes: Long? = null,
    val lowPowerMode: Boolean,
)

@Serializable
data class HeartbeatWakes(
    val last24h: Int,
    val pagesSaved24h: Int,
    val duplicates24h: Int,
    val bytes24h: Int,
)

@Serializable
data class HeartbeatUploads(
    val unsentSeconds: Double,
    val failing: Boolean,
    val lastErrorStatus: Int? = null,
    val failedJobs: Int,
    val heavyWorkAllowed: Boolean,
)

/**
 * Capture-health heartbeat for `POST /health/heartbeat` (rows C153, C154, C155).
 * States, counts, times, and zone only: never audio, transcripts, names, places, addresses, or error text.
 */
@Serializable
data class HeartbeatUpload(
    val id: String = UUID.randomUUID().toString(),
    val reason: HeartbeatReason,
    val observedAt: String,
    val build: HeartbeatBuild,
    val connection: HeartbeatConnection,
    val recording: HeartbeatRecording,
    val sync: String,
    val backlog: HeartbeatBacklog? = null,
    val pendant: HeartbeatPendant,
    val phone: HeartbeatPhone,
    val incidents: List<String> = emptyList(),
    val wakes: HeartbeatWakes,
    val timeZone: String? = null,
    val focus: Boolean? = null,
    val onCall: Boolean? = null,
    val uploads: HeartbeatUploads? = null,
)

/** Decides when a heartbeat is due: every 6 h, on zone change, or immediately on notable transitions (C155). */
@Serializable
data class HeartbeatSchedule(
    val lastSentMillis: Long? = null,
    val lastZone: String? = null,
    val lastConnected: Boolean? = null,
    val lastRecording: String? = null,
    val activeProblems: Set<String> = emptySet(),
    val lastHasBattery: Boolean? = null,
) {
    data class Decision(val reason: HeartbeatReason, val next: HeartbeatSchedule)

    fun evaluate(
        connected: Boolean,
        recordingState: String?,
        writeFailure: Boolean,
        storageLow: Boolean,
        nowMillis: Long,
        zoneId: String,
        hasBattery: Boolean? = null,
    ): Decision? {
        val problems = buildSet {
            if (writeFailure) add("write_failure")
            if (storageLow) add("storage_incident")
        }
        val newProblems = problems - activeProblems
        val periodic = zoneId != lastZone || lastSentMillis == null || (nowMillis - lastSentMillis) >= PERIOD_MILLIS
        val reason = when {
            "write_failure" in newProblems -> HeartbeatReason.WriteFailure
            "storage_incident" in newProblems -> HeartbeatReason.StorageIncident
            lastConnected != null && lastConnected != connected -> HeartbeatReason.Disconnect
            lastRecording != null && recordingState != null && lastRecording != recordingState -> HeartbeatReason.Recording
            // The level is read after the link comes up, so the connection's own report went without it.
            lastHasBattery == false && hasBattery == true -> HeartbeatReason.Disconnect
            periodic -> HeartbeatReason.Periodic
            else -> null
        } ?: return null
        return Decision(
            reason = reason,
            next = HeartbeatSchedule(
                lastSentMillis = nowMillis,
                lastZone = zoneId,
                lastConnected = connected,
                // Nothing said keeps what was last said; with nothing yet, the first word is still a change.
                lastRecording = recordingState ?: lastRecording ?: "unknown",
                activeProblems = problems,
                lastHasBattery = hasBattery,
            ),
        )
    }

    companion object {
        const val PERIOD_MILLIS: Long = 6L * 3_600L * 1_000L
        const val PHONE_LOW_BYTES: Long = 500L * 1_024L * 1_024L
    }
}

/** Permission-free Android signals for heartbeat Focus (C153), call mode (C154), and phone battery/power (C155). */
object AndroidDeviceSignals {
    private val IANA_ZONE = Regex("""^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$""")

    /** Returns `zoneId` only if it matches an IANA zone shape; omits offset forms like `"GMT+02:00"` that fail server Zod. */
    fun validTimeZone(zoneId: String?): String? =
        zoneId?.takeIf { IANA_ZONE.matches(it) }

    fun currentBuild(): HeartbeatBuild = HeartbeatBuild(
        appVersion = BuildConfig.VERSION_NAME,
        appBuild = BuildConfig.VERSION_CODE.toString(),
        os = "Android ${Build.VERSION.RELEASE}",
        device = "${Build.MANUFACTURER} ${Build.MODEL}".take(200),
    )

    /** Reads Do Not Disturb / interruption filter without extra permissions (C153). */
    fun focusOf(context: Context): Boolean? = runCatching {
        when (context.getSystemService(NotificationManager::class.java)?.currentInterruptionFilter) {
            NotificationManager.INTERRUPTION_FILTER_ALL -> false
            NotificationManager.INTERRUPTION_FILTER_PRIORITY,
            NotificationManager.INTERRUPTION_FILTER_NONE,
            NotificationManager.INTERRUPTION_FILTER_ALARMS,
            -> true
            else -> null
        }
    }.getOrNull()

    /** Reads `AudioManager.getMode()` without `READ_PHONE_STATE` (C154). */
    fun onCallOf(context: Context): Boolean? = runCatching {
        when (context.getSystemService(AudioManager::class.java)?.mode) {
            AudioManager.MODE_IN_CALL,
            AudioManager.MODE_IN_COMMUNICATION,
            AudioManager.MODE_CALL_SCREENING,
            -> true
            AudioManager.MODE_NORMAL, AudioManager.MODE_RINGTONE -> false
            else -> null
        }
    }.getOrNull()

    fun phoneOf(context: Context, freeBytes: Long?): HeartbeatPhone {
        val battery = runCatching {
            context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        }.getOrNull()
        val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        val ratio = if (level >= 0 && scale > 0) (level.toDouble() / scale.toDouble()).coerceIn(0.0, 1.0) else null
        val status = battery?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val charging = when (status) {
            BatteryManager.BATTERY_STATUS_CHARGING, BatteryManager.BATTERY_STATUS_FULL -> true
            BatteryManager.BATTERY_STATUS_DISCHARGING, BatteryManager.BATTERY_STATUS_NOT_CHARGING -> false
            else -> null
        }
        val lowPower = runCatching {
            context.getSystemService(PowerManager::class.java)?.isPowerSaveMode == true
        }.getOrDefault(false)
        return HeartbeatPhone(batteryLevel = ratio, charging = charging, freeBytes = freeBytes, lowPowerMode = lowPower)
    }

    fun buildHeartbeat(
        reason: HeartbeatReason,
        status: PendantStatus,
        phone: HeartbeatPhone,
        focus: Boolean?,
        onCall: Boolean?,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: String = ZoneId.systemDefault().id,
        build: HeartbeatBuild = currentBuild(),
        isLinked: Boolean? = null,
        kind: PendantKind = PendantKind.Omi,
    ): HeartbeatUpload {
        val nowIso = Instant.ofEpochMilli(nowMillis).toString()
        val sinceIso = Instant.ofEpochMilli(status.apartSince ?: status.omi.copiedAt ?: nowMillis).toString()
        val lastContactIso = status.omi.copiedAt?.let { Instant.ofEpochMilli(it).toString() }
        val connState = when (status.link) {
            PendantLink.BluetoothOff -> "bluetooth_off"
            PendantLink.Resting -> "idle"
            PendantLink.Away -> "disconnected"
            PendantLink.Copying, PendantLink.Held -> "ready"
        }
        // Voice server `disconnectReason` only accepts "link_lost" | "connect_failed" | "cancelled".
        // `bluetooth_off` is reported via `connection.state`; `Resting` is a normal Omi between-syncs state.
        val disconnectReason = if (status.link == PendantLink.Away) "link_lost" else null
        val syncPhase = if (status.isUploading) "downloading" else if (status.uploadError != null) "failed" else "idle"
        val unsentSec = if (status.queued > 0L && status.recordMillis > 0L) (status.queued * status.recordMillis) / 1000.0 else 0.0
        return HeartbeatUpload(
            reason = reason,
            observedAt = nowIso,
            build = build,
            connection = HeartbeatConnection(
                state = connState,
                disconnectReason = disconnectReason,
                since = sinceIso,
                lastContact = lastContactIso,
            ),
            recording = HeartbeatRecording(state = status.reportedRecording(kind)),
            sync = syncPhase,
            backlog = if (status.queued > 0L) {
                HeartbeatBacklog(pages = status.queued, estimatedSeconds = unsentSec, observedAt = nowIso)
            } else null,
            pendant = HeartbeatPendant(
                batteryPercent = status.linkBattery,
                charging = if (status.omi.isCharging == true && status.linkBattery != null) "charging" else null,
                isLinked = isLinked,
            ),
            phone = phone,
            incidents = emptyList(),
            wakes = HeartbeatWakes(last24h = 0, pagesSaved24h = 0, duplicates24h = 0, bytes24h = 0),
            timeZone = validTimeZone(zoneId),
            focus = focus,
            onCall = onCall,
            uploads = HeartbeatUploads(
                unsentSeconds = unsentSec,
                failing = status.uploadError != null,
                failedJobs = 0,
                heavyWorkAllowed = !phone.lowPowerMode,
            ),
        )
    }
}

/** Sends health heartbeats, diagnostics, and events to the paired voice server (no content, idempotent by id). */
class VoiceReportAPI(private val pairing: Pairing, http: OkHttpClient) {
    // encodeDefaults keeps required empty arrays (`incidents: []`) while omitting optional nulls for Zod.
    private val json = Json { encodeDefaults = true; explicitNulls = false }
    private val client = http.newBuilder()
        .callTimeout(20, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    suspend fun postHeartbeat(upload: HeartbeatUpload): Int =
        post("/health/heartbeat", json.encodeToString(upload))

    suspend fun postDiagnostic(upload: DiagnosticUpload): Int =
        post("/diagnostics", json.encodeToString(upload))

    suspend fun postEvent(event: AppEventUpload): Int =
        post("/events", json.encodeToString(event))

    suspend fun postRaw(path: String, bodyJson: String): Int = post(path, bodyJson)

    private suspend fun post(path: String, bodyJson: String): Int = withContext(Dispatchers.IO) {
        val url = pairing.server.toHttpUrl().newBuilder()
            .addPathSegments(path.trimStart('/'))
            .build()
        val request = Request.Builder()
            .url(url)
            .post(bodyJson.toRequestBody("application/json".toMediaType()))
            .build()
        try {
            runInterruptible {
                client.newCall(request).execute().use { it.code }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            0
        }
    }
}
