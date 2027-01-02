package com.ericedouard.life

import androidx.core.content.edit
import com.ericedouard.life.pendant.CopyFailure
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.settings.phone.AndroidDeviceSignals
import com.ericedouard.life.settings.phone.CrashAndErrorReporter
import com.ericedouard.life.settings.phone.HeartbeatReason
import com.ericedouard.life.settings.phone.HeartbeatSchedule
import com.ericedouard.life.settings.phone.PhoneProgressReporter
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString

/** Diagnostics flushing, held dictation-failure reporting, and capture-health heartbeats for `Store`. */
internal fun Store.sendHeldReports() {
    val period = diagnosticConsent.diagnosticsPeriod ?: return
    val api = api() ?: return
    scope.launch {
        heldReports.send(
            post = { PhoneProgressReporter.post(api, it) },
            isAllowed = { period === diagnosticConsent.diagnosticsPeriod },
        )
    }
}

internal fun Store.clearReports() {
    diagnosticConsent.clear()
    uiFailures.reset()
    heldReports.clear()
    prefs.edit { remove(Store.HEARTBEAT_SCHEDULE_KEY) }
}

internal suspend fun Store.doFlushReports() = withContext(Dispatchers.IO) {
    val errors = diagnosticConsent.diagnosticsPeriod
    val usage = diagnosticConsent.usagePeriod
    val reportsApi = voiceReports() ?: return@withContext
    val diagOn = errors != null
    val analyticsOn = usage != null
    val sinceMs = errors?.since ?: 0L
    if (errors != null) {
        val newest = CrashAndErrorReporter.collectHistoricalExits(
            context = context,
            consent = diagnosticConsent,
            period = errors,
            lastSeenTimestampMs = diagnosticConsent.lastExitTimestampMs,
        )
        if (errors === diagnosticConsent.diagnosticsPeriod && newest > diagnosticConsent.lastExitTimestampMs) {
            diagnosticConsent.lastExitTimestampMs = newest
        }
    }
    CrashAndErrorReporter.flush(
        outbox = crashOutbox,
        isDiagnosticsAllowed = diagOn,
        isEventsAllowed = analyticsOn,
        diagnosticsConsentSinceMs = sinceMs,
        analyticsConsentSinceMs = usage?.since ?: 0L,
    ) { path, bodyJson ->
        val current = if (path == "/diagnostics") errors === diagnosticConsent.diagnosticsPeriod else usage === diagnosticConsent.usagePeriod
        if (current) reportsApi.postRaw(path, bodyJson) else 0
    }
}

internal suspend fun Store.doMaybeSendHeartbeat(force: Boolean) = withContext(Dispatchers.IO) {
    val reportsApi = voiceReports() ?: return@withContext
    val nowMs = System.currentTimeMillis()
    val zoneId = ZoneId.systemDefault().id
    val status = pendant.status.value
    val freeBytes = runCatching { context.filesDir.usableSpace }.getOrNull()
    val current = if (force) {
        HeartbeatSchedule()
    } else {
        prefs.getString(Store.HEARTBEAT_SCHEDULE_KEY, null)
            ?.let { runCatching { reportJson.decodeFromString<HeartbeatSchedule>(it) }.getOrNull() }
            ?: HeartbeatSchedule()
    }
    val decision = current.evaluate(
        connected = status.link.isUp || status.link == PendantLink.Resting,
        recordingState = status.recordingSaid(pendant.kind),
        writeFailure = status.failure == CopyFailure.CantSave,
        storageLow = (freeBytes ?: Long.MAX_VALUE) < HeartbeatSchedule.PHONE_LOW_BYTES,
        nowMillis = nowMs,
        zoneId = zoneId,
        hasBattery = status.hasLinkBattery,
    ) ?: return@withContext
    val upload = AndroidDeviceSignals.buildHeartbeat(
        reason = decision.reason,
        status = status,
        phone = AndroidDeviceSignals.phoneOf(context, freeBytes),
        focus = AndroidDeviceSignals.focusOf(context),
        onCall = AndroidDeviceSignals.onCallOf(context),
        nowMillis = nowMs,
        zoneId = zoneId,
        isLinked = pendant.chosen.value != null,
        kind = pendant.kind,
    )
    val code = reportsApi.postHeartbeat(upload)
    if (code in 200..299) {
        prefs.edit { putString(Store.HEARTBEAT_SCHEDULE_KEY, reportJson.encodeToString(decision.next)) }
    }
}

internal suspend fun Store.doSendForgetHeartbeat() = withContext(Dispatchers.IO) {
    val reportsApi = voiceReports() ?: return@withContext
    val nowMs = System.currentTimeMillis()
    val zoneId = ZoneId.systemDefault().id
    val freeBytes = runCatching { context.filesDir.usableSpace }.getOrNull()
    val upload = AndroidDeviceSignals.buildHeartbeat(
        reason = HeartbeatReason.Disconnect,
        status = PendantStatus(),
        phone = AndroidDeviceSignals.phoneOf(context, freeBytes),
        focus = AndroidDeviceSignals.focusOf(context),
        onCall = AndroidDeviceSignals.onCallOf(context),
        nowMillis = nowMs,
        zoneId = zoneId,
        isLinked = false,
    )
    val code = reportsApi.postHeartbeat(upload)
    if (code in 200..299) {
        prefs.edit {
            putString(
                Store.HEARTBEAT_SCHEDULE_KEY,
                reportJson.encodeToString(
                    HeartbeatSchedule(
                        lastSentMillis = nowMs,
                        lastZone = zoneId,
                        lastConnected = false,
                        lastRecording = "unknown",
                    ),
                ),
            )
        }
    }
}
