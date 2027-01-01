package com.ericedouard.life.settings.phone

import com.ericedouard.life.connector.LifeAPI
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/**
 * Exact Android port of iOS `PhoneReport` (`POST /reporting/phone`, row B40).
 * Sent best-effort only when `reporting.analytics` ("Feature use") or `reporting.diagnostics` ("Error reports")
 * is explicitly enabled. Fixed categories, numeric versions, and clamped whole seconds/attempts only — never names,
 * device IDs, or free-form text.
 */
@Serializable
data class PhoneReport(
    val event: String,
    val seconds: Int? = null,
    val step: String? = null,
    val kind: String? = null,
    val state: String? = null,
    val reason: String? = null,
    val firmware: String? = null,
    val from: String? = null,
    val to: String? = null,
    val phoneBuild: String? = null,
    val words: String? = null,
    val audioClock: String? = null,
    val platform: String? = "android",
    val surface: String? = null,
    val action: String? = null,
    val attempt: Int? = null,
    val prevSurface: String? = null,
    val startKind: String? = null,
    val durationBucket: String? = null,
    val dwellBucket: String? = null,
    val bucketMs: String? = null,
    val latencyBucket: String? = null,
    val outcome: String? = null,
    val worker: String? = null,
    val attemptBucket: String? = null,
    val permission: String? = null,
    val phone: String? = null,
    val computer: String? = null,
    val languages: String? = null,
    val missing: String? = null,
) {
    // Paired-link metadata only. Date the start, not the later coroutine dispatch.
    @kotlinx.serialization.Transient
    internal var beganMs = System.currentTimeMillis() - (seconds?.let { (it + 1L) * 1000 } ?: 0L)
        private set

    private fun since(durationMs: Long) = apply { beganMs -= durationMs.coerceAtLeast(0) }

    companion object {
        private const val MAX_SECONDS = 2_592_000
        private val FIRMWARE_REGEX = Regex("""\d{1,3}(?:\.\d{1,5}){1,3}""")
        private val PHONE_BUILD_REGEX = Regex("""^(?:[0-9]{8}\.[0-9]{4}|[0-9]{1,10})$""")
        private val ALLOWED_STEPS = setOf(
            "pair", "notifications", "pendant", "location", "microphone", "health", "awake",
            "backup", "past", "answers", "google", "place", "voice", "chats", "all_set",
        )
        private val ALLOWED_OUTCOMES = setOf("shown", "done", "skipped")
        private val VOICE_SETUP_STEPS = setOf("voice", "hey_life")
        private val VOICE_SETUP_STATES = setOf(
            "offered", "profile_saved", "practice_saved", "skipped", "checking", "prompt",
            "starting", "recording", "stopping", "review", "saving", "ready", "enabling",
            "enabled", "enable_failed", "mic_denied", "failed", "busy", "unavailable", "retry",
            "interrupted", "pendant_failed", "save_failed", "cancelled", "check_failed",
        )
        private val PENDANT_SYNC_STATES = setOf(
            "no_queue", "gave_up", "from_pendant", "cooling", "from_phone", "transcribing",
            "words_late", "helper_away", "transcription_off", "computer_away", "not_paired",
            "pendant_away", "waiting_sync", "between_syncs", "upload_failed", "preparing",
            "checking", "read_failed",
        )
        private val PENDANT_AUDIO_CLOCKS = setOf("unknown", "ahead", "not_ahead")
        private val PENDANT_WORDS = setOf("unavailable", "none", "old", "recent", "ahead")
        private val PENDANT_PAIRING_STATES = setOf(
            "idle", "bluetooth_off", "unauthorized", "unsupported", "scanning", "scan_timed_out",
            "several_nearby", "connecting", "discovering", "pairing_pending", "ready",
            "busy_elsewhere", "disconnected",
        )
        private val PENDANT_FAILURE_REASONS = setOf(
            "nothing_answered", "did_not_pair", "busy_elsewhere", "scan_timed_out", "firmware_too_old",
        )
        private val PENDANT_CHOSEN_REASONS = setOf("closest", "not_closest")
        private val FIRMWARE_UPDATE_STATES = setOf("started", "succeeded", "failed")
        private val FIRMWARE_UPDATE_REASONS = setOf(
            "upload_failed", "timed_out", "not_installed", "no_reconnect",
        )
        private val UI_SURFACES = setOf(
            "pairing", "onboarding", "pendant_pair", "pendant_sync", "pendant_update",
            "voice_setup", "hey_life", "ask_life", "chat_list", "chat_send", "card_action",
            "backup", "updates", "sign_in", "computer_screen", "web_address", "whatsapp_import",
            "ai_setup", "settings", "matter", "person", "artifact_preview", "host_start",
            "activity", "other",
        )
        private val UI_ACTIONS = setOf("shown", "retry")
        private val START_KINDS = setOf("cold", "warm", "shortcut", "push", "widget", "siri", "share")
        private val READ_LATENCY_OUTCOMES = setOf("ok", "timeout", "error")
        private val NETWORK_STATES = setOf("online", "offline", "host_unreachable")
        private val WORKERS = setOf("push_token", "news", "upload", "health_sync", "sign_in", "due_alert", "other")
        private val WORKER_OUTCOMES = setOf("ok", "retry", "failed")
        private val PUSH_KINDS = setOf("ask", "reminder", "news", "card", "token", "other")
        private val PUSH_OUTCOMES = setOf("received", "deleted", "token_ok", "token_failed", "timeout")
        private val PERMISSIONS = setOf(
            "notifications", "bluetooth", "location", "microphone", "health", "contacts",
            "fda", "automation", "screen_recording", "exact_alarm", "other",
        )
        private val PERMISSION_STATES = setOf("granted", "denied", "denied_permanently", "revoked")

        fun wholeSeconds(seconds: Double): Int =
            if (seconds.isFinite()) seconds.coerceIn(0.0, MAX_SECONDS.toDouble()).roundToInt() else 0

        /** Matches `developer-reporting.ts` `DurationBucket`. */
        fun durationBucket(seconds: Double): String = when {
            !seconds.isFinite() || seconds < 2.0 -> "<2s"
            seconds < 10.0 -> "2-10s"
            seconds < 60.0 -> "10-60s"
            seconds < 300.0 -> "60-300s"
            else -> "300s+"
        }

        /** Matches `developer-reporting.ts` `LatencyBucket`. */
        fun latencyBucket(ms: Long): String = when {
            ms < 100L -> "<100ms"
            ms < 500L -> "100-500ms"
            ms < 2_000L -> "0.5-2s"
            ms < 10_000L -> "2-10s"
            else -> "10s+"
        }

        /** Matches `developer-reporting.ts` `CountBucket`. */
        fun countBucket(n: Int): String = when {
            n <= 1 -> "1"
            n == 2 -> "2"
            else -> "3+"
        }

        /** Matches `developer-reporting.ts` `PhoneBuild` format (`YYYYMMDD.HHMM` or numeric Android `VERSION_CODE`), else null. */
        fun sanitizeBuild(raw: String?): String? = raw?.trim()?.takeIf { PHONE_BUILD_REGEX.matches(it) }

        fun appSession(
            startKind: String,
            durationSeconds: Double,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (startKind !in START_KINDS) return null
            return PhoneReport(
                event = "app_session",
                startKind = startKind,
                durationBucket = durationBucket(durationSeconds),
                platform = "android",
                phoneBuild = sanitizeBuild(phoneBuild),
            ).since((durationSeconds * 1000).toLong())
        }

        fun screenDwell(
            surface: String,
            dwellSeconds: Double,
            prevSurface: String? = null,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (surface !in UI_SURFACES) return null
            val cleanPrev = prevSurface?.takeIf { it in UI_SURFACES && it != surface }
            return PhoneReport(
                event = "screen_dwell",
                surface = surface,
                prevSurface = cleanPrev,
                dwellBucket = durationBucket(dwellSeconds),
                platform = "android",
                phoneBuild = sanitizeBuild(phoneBuild),
            ).since((dwellSeconds * 1000).toLong())
        }

        fun readLatency(
            surface: String,
            durationMs: Long,
            outcome: String,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (surface !in UI_SURFACES || outcome !in READ_LATENCY_OUTCOMES) return null
            return PhoneReport(
                event = "read_latency",
                surface = surface,
                bucketMs = latencyBucket(durationMs),
                outcome = outcome,
                platform = "android",
                phoneBuild = sanitizeBuild(phoneBuild),
            ).since(durationMs)
        }

        fun networkStateChanged(
            state: String,
            durationSeconds: Double? = null,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (state !in NETWORK_STATES) return null
            return PhoneReport(
                event = "network_state_changed",
                state = state,
                durationBucket = durationSeconds?.let(::durationBucket),
                platform = "android",
                phoneBuild = sanitizeBuild(phoneBuild),
            ).since(((durationSeconds ?: 0.0) * 1000).toLong())
        }

        fun workerRun(
            worker: String,
            outcome: String,
            attempt: Int? = null,
            durationMs: Long? = null,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (worker !in WORKERS || outcome !in WORKER_OUTCOMES) return null
            return PhoneReport(
                event = "worker_run",
                worker = worker,
                outcome = outcome,
                attemptBucket = attempt?.let(::countBucket),
                durationBucket = durationMs?.let(::latencyBucket),
                platform = "android",
                phoneBuild = sanitizeBuild(phoneBuild),
            ).since(durationMs ?: 0L)
        }

        fun pushEvent(
            kind: String,
            outcome: String,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (kind !in PUSH_KINDS || outcome !in PUSH_OUTCOMES) return null
            return PhoneReport(
                event = "push_event",
                kind = kind,
                outcome = outcome,
                platform = "android",
                phoneBuild = sanitizeBuild(phoneBuild),
            )
        }

        fun permissionState(
            permission: String,
            state: String,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (permission !in PERMISSIONS || state !in PERMISSION_STATES) return null
            return PhoneReport(
                event = "permission_state",
                permission = permission,
                state = state,
                platform = "android",
                phoneBuild = sanitizeBuild(phoneBuild),
            )
        }

        fun uiFailure(
            surface: String,
            action: String,
            attempt: Int,
            prevSurface: String? = null,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (surface !in UI_SURFACES || action !in UI_ACTIONS) return null
            val cleanPrev = prevSurface?.takeIf { it in UI_SURFACES && it != surface }
            return PhoneReport(
                event = "ui_failure",
                surface = surface,
                action = action,
                attempt = attempt.coerceIn(1, 20),
                prevSurface = cleanPrev,
                phoneBuild = sanitizeBuild(phoneBuild),
                platform = "android",
            )
        }

        private val LANGUAGE_REGEX = Regex("[a-z]{2,3}")

        /** `dictation_failure`: languages by code alone, never a word or audio (`reporting.diagnostics`). */
        fun dictationFailure(
            phone: String, computer: String, languages: List<String>, missing: List<String>, outcome: String,
            phoneBuild: String? = null,
        ): PhoneReport {
            fun codes(all: List<String>) =
                all.filter(LANGUAGE_REGEX::matches).take(4).joinToString(",").ifEmpty { null }
            return PhoneReport(
                event = "dictation_failure",
                phone = phone,
                computer = computer,
                languages = codes(languages),
                missing = codes(missing),
                outcome = outcome,
                platform = "android",
                phoneBuild = sanitizeBuild(phoneBuild),
            )
        }

        fun voiceSetupState(
            step: String,
            state: String,
            seconds: Double,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (step !in VOICE_SETUP_STEPS || state !in VOICE_SETUP_STATES) return null
            return PhoneReport(
                event = "voice_setup_state",
                seconds = wholeSeconds(seconds),
                step = step,
                state = state,
                phoneBuild = sanitizeBuild(phoneBuild),
                platform = "android",
            )
        }

        fun pendantSyncState(
            state: String,
            words: String,
            audioClock: String,
            seconds: Double,
            phoneBuild: String? = null,
        ): PhoneReport? {
            if (state !in PENDANT_SYNC_STATES || words !in PENDANT_WORDS || audioClock !in PENDANT_AUDIO_CLOCKS) {
                return null
            }
            return PhoneReport(
                event = "pendant_sync_state",
                seconds = wholeSeconds(seconds),
                state = state,
                words = words,
                audioClock = audioClock,
                phoneBuild = sanitizeBuild(phoneBuild),
                platform = "android",
            )
        }

        fun step(outcome: String, step: String, seconds: Double): PhoneReport? {
            if (outcome !in ALLOWED_OUTCOMES || step !in ALLOWED_STEPS) return null
            return PhoneReport(
                event = "onboarding_step_$outcome",
                seconds = wholeSeconds(seconds),
                step = step,
                platform = "android",
            )
        }

        /** Matches `developer-reporting.ts` `.strict()` Zod enums for pendant events. */
        fun pendant(event: String, kind: String, seconds: Double, state: String? = null, reason: String? = null): PhoneReport? {
            if (kind != "omi" && kind != "limitless") return null
            val valid = when (event) {
                "pendant_pairing_state" -> state in PENDANT_PAIRING_STATES && reason == null
                "pendant_pairing_failed" -> state == null && reason in PENDANT_FAILURE_REASONS
                "pendant_chosen" -> state == null && reason in PENDANT_CHOSEN_REASONS
                "pendant_paired", "pendant_first_sync_done" -> state == null && reason == null
                else -> false
            }
            if (!valid) return null
            return PhoneReport(
                event = event,
                seconds = wholeSeconds(seconds),
                kind = kind,
                state = state,
                reason = reason,
                platform = "android",
            )
        }

        /** Extracts numeric firmware version only (e.g. `"3.0.24"`); returns null if none present. */
        fun pendantFirmware(kind: String, revision: String, seconds: Double): PhoneReport? {
            if (kind != "omi" && kind != "limitless") return null
            val match = FIRMWARE_REGEX.find(revision)?.value ?: return null
            return PhoneReport(
                event = "pendant_firmware_read",
                seconds = wholeSeconds(seconds),
                kind = kind,
                firmware = match,
                platform = "android",
            )
        }

        fun firmwareUpdate(state: String, from: String, to: String, seconds: Double, reason: String? = null): PhoneReport? {
            if (state !in FIRMWARE_UPDATE_STATES) return null
            if (reason != null && reason !in FIRMWARE_UPDATE_REASONS) return null
            val cleanFrom = FIRMWARE_REGEX.find(from)?.value ?: return null
            val cleanTo = FIRMWARE_REGEX.find(to)?.value ?: return null
            return PhoneReport(
                event = "pendant_firmware_update",
                seconds = wholeSeconds(seconds),
                kind = "omi",
                state = state,
                reason = reason,
                from = cleanFrom,
                to = cleanTo,
                platform = "android",
            )
        }
    }
}

/** Tracks post-setup UI failure states and repeated "Try again" taps in memory (capped at 20 per surface). */
class UiFailureTracker(private val phoneBuild: String? = null) {
    private val attempts = mutableMapOf<String, Int>()
    private var lastSurface: String? = null

    @Synchronized
    fun record(surface: String, action: String): PhoneReport? {
        val prev = lastSurface?.takeIf { it != surface }
        lastSurface = surface
        val current = attempts[surface] ?: 0
        val next = if (action == "retry") (current + 1).coerceAtMost(20) else current.coerceAtLeast(1)
        if (action == "retry") attempts[surface] = next
        return PhoneReport.uiFailure(
            surface = surface,
            action = action,
            attempt = next,
            prevSurface = prev,
            phoneBuild = phoneBuild,
        )
    }

    @Synchronized
    fun reset() {
        attempts.clear()
        lastSurface = null
    }

    @Synchronized
    fun clear(surface: String) {
        attempts.remove(surface)
    }
}

/** Best-effort reporter for `POST /reporting/phone` (row B40): sends nothing when sharing is off or unknown. */
object PhoneProgressReporter {
    @Serializable
    private data class Submission(val at: Long, val report: PhoneReport)

    private val json = Json { encodeDefaults = true; explicitNulls = false }

    suspend fun send(
        api: LifeAPI?,
        report: PhoneReport,
        isSharingEnabled: Boolean,
    ): Boolean {
        if (!isSharingEnabled || api == null) return false
        return post(api, bodyOf(report)) in 200..299
    }

    internal fun bodyOf(report: PhoneReport): String = json.encodeToString(Submission(report.beganMs, report))

    /** The computer's status, null when it was never reached. */
    internal suspend fun post(api: LifeAPI, body: String): Int? = try {
        api.exchange("/reporting/phone", body = body, isSecret = false).code
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
}

/**
 * Reports of failed dictations until the computer answers: they fail most when it is out of reach. Closed categories only,
 * the newest 20, deleted when sharing is off or the pairing ends. Nothing here grants permission: they go once a live
 * answer says Error reports is on, and the computer drops those from before he turned it on.
 */
class HeldReports(
    private val read: () -> String?,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val write: (String?) -> Unit,
) {
    @Volatile private var notBeforeMs = 0L

    @Synchronized
    fun add(bodies: List<String>) = write(Json.encodeToString((all() + bodies).takeLast(MOST)))

    @Synchronized
    fun clear() {
        notBeforeMs = 0L
        write(null)
    }

    /** Hands each to `post` in order. The first that never got there or that the computer failed on (5xx), and the rest, wait.
     * One an older computer refuses (400) waits for its update: nothing is offered again for an hour, for 7 days at most. */
    suspend fun send(post: suspend (String) -> Int?, isAllowed: () -> Boolean) {
        if (nowMs() < notBeforeMs) return
        val bodies = synchronized(this) { all().also { clear() } }
        for ((sent, body) in bodies.withIndex()) {
            if (!isAllowed()) return
            val status = post(body)
            if (status == 400 && isAllowed() && !isOld(body)) {
                add(listOf(body))
                notBeforeMs = nowMs() + REFUSED_FOR_MS
            }
            if (status == null || status >= 500) {
                if (isAllowed()) add(bodies.drop(sent))
                return
            }
        }
    }

    private fun all(): List<String> =
        read()?.let { runCatching { Json.decodeFromString<List<String>>(it) }.getOrNull() }.orEmpty()

    private fun isOld(body: String): Boolean {
        val at = runCatching { Json.parseToJsonElement(body).jsonObject["at"]?.jsonPrimitive?.longOrNull }.getOrNull()
        return at == null || nowMs() - at > KEPT_FOR_MS
    }

    private companion object {
        const val MOST = 20
        const val REFUSED_FOR_MS = 3_600_000L
        const val KEPT_FOR_MS = 7 * 86_400_000L
    }
}
