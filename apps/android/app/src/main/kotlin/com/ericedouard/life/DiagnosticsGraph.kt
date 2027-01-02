package com.ericedouard.life

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.PhoneProgressReporter
import com.ericedouard.life.connector.PhoneReport
import com.ericedouard.life.dictation.DictationTrace
import com.ericedouard.life.pendant.CopyFailure
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.PendantStore
import com.ericedouard.life.settings.phone.AndroidDeviceSignals
import com.ericedouard.life.settings.phone.CRASH_OUTBOX_DIR
import com.ericedouard.life.settings.phone.CrashAndErrorReporter
import com.ericedouard.life.settings.phone.CrashOutbox
import com.ericedouard.life.settings.phone.DiagnosticConsent
import com.ericedouard.life.settings.phone.HeartbeatReason
import com.ericedouard.life.settings.phone.HeartbeatSchedule
import com.ericedouard.life.settings.phone.HeldReports
import com.ericedouard.life.settings.phone.UiFailureTracker
import com.ericedouard.life.settings.phone.VoiceReportAPI
import java.io.File
import java.time.ZoneId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * Owns diagnostics consent, crash/error outbox, UI/dictation/worker telemetry, held reports, and capture-health heartbeats.
 * Extracted from `Store` + `StoreDiagnostics.kt` into a self-contained collaborating graph.
 */
internal class DiagnosticsGraph(
    private val context: Context,
    private val prefs: SharedPreferences,
    private val scope: CoroutineScope,
    val phoneBuild: String,
    private val api: () -> LifeAPI?,
    private val isPaired: () -> Boolean,
    private val voiceReports: () -> VoiceReportAPI?,
    private val pendant: () -> PendantStore,
) {
    /** Bounded crash/error outbox cleared on unpair/re-pair or when `reporting.diagnostics` turns OFF. */
    val crashOutbox by lazy { CrashOutbox(File(context.noBackupFilesDir, CRASH_OUTBOX_DIR)) }

    /** Live `reporting.diagnostics` / `reporting.analytics` consent boundary for O3 reporting. */
    val consent by lazy { DiagnosticConsent(prefs, crashOutbox) }

    val uiFailures = UiFailureTracker(phoneBuild = phoneBuild)

    val heldReports = HeldReports(
        read = { prefs.getString(HELD_REPORTS_KEY, null) },
        write = { held -> prefs.edit { if (held == null) remove(HELD_REPORTS_KEY) else putString(HELD_REPORTS_KEY, held) } },
    )

    private val reportJson = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    fun reportUiFailure(surface: String, action: String) {
        val period = consent.diagnosticsPeriod ?: return
        val report = uiFailures.record(surface, action) ?: return
        scope.launch {
            PhoneProgressReporter.send(api(), report, isSharingEnabled = period === consent.diagnosticsPeriod)
        }
    }

    /** One failed dictation, or how a later try of it went: held until his computer can be reached. */
    fun reportDictationFailure(trace: DictationTrace, outcome: String) {
        if (!isPaired()) return
        val report = PhoneReport.dictationFailure(
            trace.phone, trace.computer, trace.languages, trace.missing, outcome, phoneBuild,
        )
        heldReports.add(listOf(PhoneProgressReporter.bodyOf(report)))
        sendHeldReports()
    }

    fun reportWorkerRun(worker: String, outcome: String, attempt: Int, durationMs: Long) {
        reportProgress(
            PhoneReport.workerRun(
                worker = worker,
                outcome = outcome,
                attempt = attempt,
                durationMs = durationMs,
                phoneBuild = phoneBuild,
            ),
        )
    }

    fun reportProgress(report: PhoneReport?) {
        val period = consent.usagePeriod ?: return
        val valid = report ?: return
        scope.launch {
            PhoneProgressReporter.send(api(), valid, isSharingEnabled = period === consent.usagePeriod)
        }
    }

    fun sendHeldReports() {
        val period = consent.diagnosticsPeriod ?: return
        val currentApi = api() ?: return
        scope.launch {
            heldReports.send(
                post = { PhoneProgressReporter.post(currentApi, it) },
                isAllowed = { period === consent.diagnosticsPeriod },
            )
        }
    }

    fun clearReports() {
        consent.clear()
        uiFailures.reset()
        heldReports.clear()
        prefs.edit { remove(Store.HEARTBEAT_SCHEDULE_KEY) }
    }

    suspend fun flushReports() = withContext(Dispatchers.IO) {
        val errors = consent.diagnosticsPeriod
        val usage = consent.usagePeriod
        val reportsApi = voiceReports() ?: return@withContext
        val diagOn = errors != null
        val analyticsOn = usage != null
        val sinceMs = errors?.since ?: 0L
        if (errors != null) {
            val newest = CrashAndErrorReporter.collectHistoricalExits(
                context = context,
                consent = consent,
                period = errors,
                lastSeenTimestampMs = consent.lastExitTimestampMs,
            )
            if (errors === consent.diagnosticsPeriod && newest > consent.lastExitTimestampMs) {
                consent.lastExitTimestampMs = newest
            }
        }
        CrashAndErrorReporter.flush(
            outbox = crashOutbox,
            isDiagnosticsAllowed = diagOn,
            isEventsAllowed = analyticsOn,
            diagnosticsConsentSinceMs = sinceMs,
            analyticsConsentSinceMs = usage?.since ?: 0L,
        ) { path, bodyJson ->
            val current = if (path == "/diagnostics") errors === consent.diagnosticsPeriod else usage === consent.usagePeriod
            if (current) reportsApi.postRaw(path, bodyJson) else 0
        }
    }

    suspend fun maybeSendHeartbeat(force: Boolean) = withContext(Dispatchers.IO) {
        val reportsApi = voiceReports() ?: return@withContext
        val nowMs = System.currentTimeMillis()
        val zoneId = ZoneId.systemDefault().id
        val currentPendant = pendant()
        val status = currentPendant.status.value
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
            recordingState = status.recordingSaid(currentPendant.kind),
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
            isLinked = currentPendant.chosen.value != null,
            kind = currentPendant.kind,
        )
        val code = reportsApi.postHeartbeat(upload)
        if (code in 200..299) {
            prefs.edit { putString(Store.HEARTBEAT_SCHEDULE_KEY, reportJson.encodeToString(decision.next)) }
        }
    }

    suspend fun sendForgetHeartbeat() = withContext(Dispatchers.IO) {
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

    private companion object {
        const val HELD_REPORTS_KEY = "heldDictationFailures"
    }
}
