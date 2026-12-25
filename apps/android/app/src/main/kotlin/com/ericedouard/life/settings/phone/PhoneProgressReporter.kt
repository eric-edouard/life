package com.ericedouard.life.settings.phone

import com.ericedouard.life.connector.LifeAPI
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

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
) {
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

        fun wholeSeconds(seconds: Double): Int =
            if (seconds.isFinite()) seconds.coerceIn(0.0, MAX_SECONDS.toDouble()).roundToInt() else 0

        /** Matches `developer-reporting.ts` `PhoneBuild` format (`YYYYMMDD.HHMM` or numeric Android `VERSION_CODE`), else null. */
        fun sanitizeBuild(raw: String?): String? = raw?.trim()?.takeIf { PHONE_BUILD_REGEX.matches(it) }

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
    fun clear(surface: String) {
        attempts.remove(surface)
    }
}

/** Best-effort reporter for `POST /reporting/phone` (row B40): sends nothing when sharing is off or unknown. */
object PhoneProgressReporter {
    private val json = Json { encodeDefaults = true; explicitNulls = false }

    suspend fun send(
        api: LifeAPI?,
        report: PhoneReport,
        isSharingEnabled: Boolean,
    ): Boolean {
        if (!isSharingEnabled || api == null) return false
        return try {
            val reply = api.exchange("/reporting/phone", body = json.encodeToString(report), isSecret = false)
            reply.code in 200..299
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
    }
}
