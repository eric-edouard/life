package com.ericedouard.life.settings.phone

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import com.ericedouard.life.settings.CrashOutbox
import com.ericedouard.life.settings.DiagnosticConsent
import java.time.Instant
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
data class DiagnosticErrorDetail(
    val type: String,
    val message: String,
    val count: Int = 1,
    val file: String? = null,
    val line: Int? = null,
    val stack: String? = null,
    val httpStatus: Int? = null,
)

@Serializable
data class DiagnosticCrashDetail(
    val terminationCategory: String,
    val terminationReason: String? = null,
)

/** Matches `apps/voice-server/src/store/diagnostics.ts` (`POST /diagnostics`, row C156). Zero content/PII. */
@Serializable
data class DiagnosticUpload(
    val id: String = UUID.randomUUID().toString(),
    val kind: String,
    val begin: String,
    val end: String,
    val build: HeartbeatBuild,
    val binaries: List<DiagnosticBinary> = emptyList(),
    val callStacks: List<DiagnosticStack> = emptyList(),
    val crash: DiagnosticCrashDetail? = null,
    val error: DiagnosticErrorDetail? = null,
    val truncated: Boolean = false,
)

@Serializable
data class DiagnosticBinary(val name: String, val uuid: String)

@Serializable
data class DiagnosticStack(val threadAttributed: Boolean, val frames: List<DiagnosticFrame> = emptyList())

@Serializable
data class DiagnosticFrame(val depth: Int, val binaryName: String? = null)

/** Matches `apps/voice-server/src/store/events.ts` (`POST /events`, row C156). Ids/states/counts only. */
@Serializable
data class AppEventUpload(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val at: String,
    val fields: Map<String, String> = emptyMap(),
)

/** Privacy-hardened message and stack sanitizers for crash/error reports (C156). */
object DiagnosticSanitizer {
    const val MAX_MESSAGE = 1_000
    const val MAX_STACK = 8_000
    const val MAX_FIELDS = 16
    const val MAX_FIELD_VALUE = 200
    private val EVENT_NAME = Regex("^[a-z][a-z0-9_.]{0,63}$")
    private val FIELD_KEY = Regex("^[a-zA-Z]\\w{0,31}$")

    fun message(raw: String?, maxLen: Int = MAX_MESSAGE): String =
        DiagnosticsReport.redact(raw.orEmpty().replace('\n', ' ').trim()).take(maxLen)

    /** Top app frame for voice-server `signatureOf` (avoids `"undefined undefined"`), falling back to frame 0. */
    fun topFrame(throwable: Throwable): StackTraceElement? {
        val trace = throwable.stackTrace
        return trace.firstOrNull { it.className.startsWith("com.ericedouard.life.") } ?: trace.firstOrNull()
    }

    /** Exception class + optional top frame + sanitized summary without raw unredacted message dumping. */
    fun crashSummary(throwable: Throwable): String {
        val kind = throwable::class.java.simpleName.ifBlank { "Throwable" }.take(200)
        val where = topFrame(throwable)?.let { frame ->
            val file = frame.fileName?.take(120) ?: return@let null
            if (frame.lineNumber >= 0) "$file:${frame.lineNumber}" else file
        }
        val base = if (where != null) "$kind at $where" else kind
        val detail = message(throwable.message, maxLen = 200)
        return (if (detail.isNotBlank()) "$base ($detail)" else base).take(MAX_MESSAGE)
    }

    fun stack(throwable: Throwable): String =
        DiagnosticsReport.redact(throwable.stackTraceToString()).take(MAX_STACK)

    fun exitReasonCode(reason: Int): String = when (reason) {
        ApplicationExitInfo.REASON_CRASH -> "crash"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "crash_native"
        ApplicationExitInfo.REASON_ANR -> "anr"
        ApplicationExitInfo.REASON_LOW_MEMORY -> "low_memory"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "excessive_resource"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "init_failure"
        ApplicationExitInfo.REASON_EXIT_SELF -> "exit_self"
        else -> "other_$reason"
    }

    fun isReportableExit(reason: Int): Boolean =
        reason == ApplicationExitInfo.REASON_CRASH ||
            reason == ApplicationExitInfo.REASON_CRASH_NATIVE ||
            reason == ApplicationExitInfo.REASON_ANR ||
            reason == ApplicationExitInfo.REASON_LOW_MEMORY ||
            reason == ApplicationExitInfo.REASON_INITIALIZATION_FAILURE

    fun event(name: String, fields: Map<String, String>, atMillis: Long): AppEventUpload? {
        if (!EVENT_NAME.matches(name)) return null
        val safeFields = fields.entries
            .filter { FIELD_KEY.matches(it.key) }
            .take(MAX_FIELDS)
            .associate { it.key to DiagnosticsReport.redact(it.value).take(MAX_FIELD_VALUE) }
        return AppEventUpload(name = name, at = Instant.ofEpochMilli(atMillis).toString(), fields = safeFields)
    }
}

/**
 * Privacy-gated crash & error collector (row C156):
 * - Captures uncaught exceptions and `ApplicationExitInfo` crash/ANR records ONLY when `reporting.diagnostics` is ON
 *   and the event occurred at or after consent was granted (matches `developer-reporting.ts:358`).
 * - Sends ONLY when the matching reporting switch is explicitly enabled by the owner.
 */
object CrashAndErrorReporter {
    private val json = Json { encodeDefaults = true; explicitNulls = false }
    private val installed = AtomicBoolean(false)

    fun installUncaughtHandler(
        consent: DiagnosticConsent,
        build: HeartbeatBuild,
        nowMillis: () -> Long = System::currentTimeMillis,
    ) {
        if (!installed.compareAndSet(false, true)) return
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            consent.diagnosticsPeriod?.let { period ->
                runCatching {
                    val occurredAt = nowMillis()
                    val at = Instant.ofEpochMilli(occurredAt).toString()
                    val frame = DiagnosticSanitizer.topFrame(throwable)
                    val category = throwable::class.java.simpleName.ifBlank { "Throwable" }.take(200)
                    val upload = DiagnosticUpload(
                        kind = "crash",
                        begin = at,
                        end = at,
                        build = build,
                        crash = DiagnosticCrashDetail(
                            terminationCategory = category,
                            terminationReason = DiagnosticSanitizer.crashSummary(throwable).take(500),
                        ),
                        error = DiagnosticErrorDetail(
                            type = throwable::class.java.name.take(200),
                            message = DiagnosticSanitizer.crashSummary(throwable),
                            file = frame?.fileName?.take(200),
                            line = frame?.lineNumber?.takeIf { it >= 0 },
                            stack = DiagnosticSanitizer.stack(throwable),
                        ),
                    )
                    consent.enqueue(period, upload.id, json.encodeToString(upload), occurredAt)
                }
            }
            previous?.uncaughtException(thread, throwable)
        }
    }

    /** Records new historical crash/ANR/low-memory exits strictly newer than `lastSeenTimestampMs` and within this consent period. */
    fun collectHistoricalExits(
        context: Context,
        consent: DiagnosticConsent,
        period: DiagnosticConsent.Period,
        lastSeenTimestampMs: Long,
        build: HeartbeatBuild = AndroidDeviceSignals.currentBuild(),
    ): Long {
        if (period !== consent.diagnosticsPeriod) return lastSeenTimestampMs
        val manager = context.getSystemService(ActivityManager::class.java) ?: return lastSeenTimestampMs
        val exits = runCatching { manager.getHistoricalProcessExitReasons(context.packageName, 0, 10) }
            .getOrDefault(emptyList())
        var newest = lastSeenTimestampMs
        for (exit in exits) {
            if (exit.timestamp <= lastSeenTimestampMs) continue
            if (exit.timestamp > newest) newest = exit.timestamp
            if (exit.timestamp < period.since) continue
            if (!DiagnosticSanitizer.isReportableExit(exit.reason)) continue
            val at = Instant.ofEpochMilli(exit.timestamp).toString()
            val code = DiagnosticSanitizer.exitReasonCode(exit.reason)
            val detail = DiagnosticSanitizer.message(exit.description, maxLen = 200)
            val upload = DiagnosticUpload(
                id = UUID.nameUUIDFromBytes("exit:${exit.timestamp}:${exit.reason}".toByteArray()).toString(),
                kind = "crash",
                begin = at,
                end = at,
                build = build,
                crash = DiagnosticCrashDetail(
                    terminationCategory = code,
                    terminationReason = if (detail.isNotBlank()) "$code ($detail)".take(500) else code,
                ),
            )
            consent.enqueue(period, upload.id, json.encodeToString(upload), exit.timestamp)
        }
        return newest
    }

    /**
     * Flushes pending reports ONLY when the matching reporting switch is explicitly enabled.
     * Any `/diagnostics` entry predating `diagnosticsConsentSinceMs` is discarded (matches `at >= consent[1]`).
     */
    suspend fun flush(
        outbox: CrashOutbox,
        isDiagnosticsAllowed: Boolean,
        isEventsAllowed: Boolean,
        diagnosticsConsentSinceMs: Long = 0L,
        analyticsConsentSinceMs: Long = 0L,
        send: suspend (path: String, bodyJson: String) -> Int,
    ) {
        for (entry in outbox.list()) {
            if ((entry.path == "/diagnostics" && isDiagnosticsAllowed && entry.occurredAtMillis < diagnosticsConsentSinceMs) ||
                (entry.path == "/events" && isEventsAllowed && entry.occurredAtMillis < analyticsConsentSinceMs)
            ) {
                outbox.remove(entry.id)
                continue
            }
            val allowed = when (entry.path) {
                "/diagnostics" -> isDiagnosticsAllowed
                "/events" -> isEventsAllowed
                else -> false
            }
            if (!allowed) continue
            val status = send(entry.path, entry.bodyJson)
            if (status in 200..299 || status in setOf(400, 403, 413, 422)) {
                outbox.remove(entry.id)
            }
        }
    }
}
