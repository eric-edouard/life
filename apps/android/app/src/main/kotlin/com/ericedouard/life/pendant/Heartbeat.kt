package com.ericedouard.life.pendant

import android.app.NotificationManager
import android.media.AudioManager
import java.time.Instant
import java.util.UUID
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** Whether he can be interrupted now, for Life to hold what can wait: yes or no only, never which mode, who with or in
 * which app. `focus` null: Android does not say. */
data class Moment(val focus: Boolean?, val onCall: Boolean) {
    val isBusy get() = focus == true || onCall

    companion object {
        /** `filter`: `NotificationManager.currentInterruptionFilter`. `mode`: `AudioManager.mode`. A phone that only rings is no call yet. */
        fun of(filter: Int, mode: Int) = Moment(
            focus = if (filter == NotificationManager.INTERRUPTION_FILTER_UNKNOWN) null else filter != NotificationManager.INTERRUPTION_FILTER_ALL,
            onCall = mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION,
        )
    }
}

/** This phone and app, as a heartbeat names them. `battery`: 0 to 1. */
data class PhoneFacts(
    val version: String, val model: String, val os: String,
    val battery: Double?, val isCharging: Boolean, val isSavingPower: Boolean, val freeBytes: Long,
)

/** What of a heartbeat is worth one at once as it changes; everything else waits for the next. */
data class HeartbeatNews(val isConnected: Boolean, val problem: String?, val moment: Moment, val zone: String) {
    companion object {
        /** A link that only comes and goes is no news (`PendantReading.OUT_OF_RANGE_MILLIS`). */
        fun of(status: PendantStatus, hasPendant: Boolean, moment: Moment, zone: String, now: Long) = HeartbeatNews(
            isConnected = hasPendant && status.link != PendantLink.BluetoothOff &&
                status.apartSince?.let { now - it >= PendantReading.OUT_OF_RANGE_MILLIS } != true,
            problem = when (status.failure) {
                CopyFailure.CantSave -> "write_failure"
                CopyFailure.PhoneFull -> "storage_incident"
                else -> null
            },
            moment = moment, zone = zone,
        )
    }
}

/** The phone's capture health at a moment (`HeartbeatUpload`, the iPhone's `Heartbeat`), so Life can explain missing speech:
 * states, times and counts only, never audio, words, places or a Bluetooth address. */
object Heartbeat {
    private const val EVERY_MILLIS = 6 * 3_600_000L

    /** Life takes a phone's word on the moment for 20 minutes, and Android gets no push that would ask again. */
    private const val BUSY_EVERY_MILLIS = 15 * 60_000L

    /** Why one is due, in the server's words, or null. `last` is what the server got at `lastAt`; null: nothing since the service began. */
    fun reason(last: HeartbeatNews?, lastAt: Long, next: HeartbeatNews, now: Long): String? = when {
        last == null -> "periodic"
        next.problem != null && next.problem != last.problem -> next.problem
        next.isConnected != last.isConnected -> "disconnect"
        next != last || now - lastAt !in 0 until (if (next.moment.isBusy) BUSY_EVERY_MILLIS else EVERY_MILLIS) -> "periodic"
        else -> null
    }

    /** `since`: when the pendant's link came to be as it is. */
    fun body(reason: String, status: PendantStatus, news: HeartbeatNews, phone: PhoneFacts, since: Long, now: Long): JsonObject = buildJsonObject {
        put("id", UUID.randomUUID().toString())
        put("reason", reason)
        put("observedAt", instant(now))
        put("timeZone", news.zone)
        news.moment.focus?.let { put("focus", it) }
        put("onCall", news.moment.onCall)
        putJsonObject("build") {
            put("appVersion", phone.version)
            put("appBuild", phone.version)
            put("os", phone.os)
            put("device", phone.model)
        }
        putJsonObject("connection") {
            put("state", connection(status, news))
            put("since", instant(since))
            status.omi.copiedAt?.let { put("lastContact", instant(it)) }
        }
        // An Omi never says whether it records.
        putJsonObject("recording") { put("state", "unknown") }
        put(
            "sync",
            when {
                status.link == PendantLink.Copying -> "downloading"
                status.failure != null -> "failed"
                status.link == PendantLink.Held || status.link == PendantLink.Resting -> "caught_up"
                else -> "idle"
            },
        )
        status.catchUp?.let {
            putJsonObject("backlog") {
                put("pages", it.left)
                put("estimatedSeconds", seconds(it.left))
                put("observedAt", instant(now))
            }
        }
        putJsonObject("pendant") {
            status.omi.battery?.let { put("batteryPercent", it) }
            if (status.omi.isCharging == true && now - status.omi.batteryAt <= CHARGING_FRESH_MILLIS) put("charging", "charging")
        }
        putJsonObject("phone") {
            phone.battery?.let { put("batteryLevel", it) }
            put("charging", phone.isCharging)
            put("freeBytes", phone.freeBytes)
            put("lowPowerMode", phone.isSavingPower)
        }
        put("incidents", JsonArray(if (news.problem == null) emptyList() else listOf(JsonPrimitive("storage_write_failed"))))
        // All that waits, silence too: the server finds the speech in it, not this phone.
        putJsonObject("uploads") {
            put("unsentSeconds", seconds(status.queued))
            put("failing", status.isUploadRefused)
            put("failedJobs", 0)
            put("heavyWorkAllowed", true)
        }
        // The iPhone's: nothing wakes this app but its own service.
        putJsonObject("wakes") { for (count in listOf("last24h", "pagesSaved24h", "duplicates24h", "bytes24h")) put(count, 0) }
    }

    private fun connection(status: PendantStatus, news: HeartbeatNews) = when {
        status.link == PendantLink.BluetoothOff -> "bluetooth_off"
        status.link == PendantLink.Copying || status.link == PendantLink.Held -> "ready"
        // Let go of between two copies so that it records, or gone for a moment.
        news.isConnected -> "idle"
        else -> "disconnected"
    }

    private const val CHARGING_FRESH_MILLIS = 15 * 60_000L

    private fun seconds(records: Long) = records * OmiRecord.MILLIS / 1000.0
    private fun instant(at: Long) = Instant.ofEpochMilli(at).toString()
}
