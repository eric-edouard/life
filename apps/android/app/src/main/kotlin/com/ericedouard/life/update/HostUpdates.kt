package com.ericedouard.life.update

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import com.ericedouard.life.update.HostUpdate.Action
import com.ericedouard.life.update.HostUpdate.Phase
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * The update of Life on his computer, followed from this phone (the iPhone's `HostUpdates`): what the computer last said,
 * and the update he started from here, on disk so that a restart in the middle, the computer's or the app's, still reads as
 * the update it is. What is kept is what he expects, never a command to send again. Used from the main thread.
 */
class HostUpdates(
    private val prefs: SharedPreferences,
    /** The pairing held now. */
    private val pairing: () -> String?,
    /** The later version of this app, when there is one (`LaterVersion`). */
    private val phoneOffer: () -> String?,
    private val now: () -> Long = System::currentTimeMillis,
    private val pause: suspend (Long) -> Unit = { delay(it) },
    /** Notified whenever the paired computer responds with its `Life-Host-Moving` header (non-null while parked, null when active). */
    private val onHostMovingStatus: (String, String?) -> Unit = { _, _ -> },
    /** Notified when an offered update starts, finishes, or is dismissed so local `hostUpdate.available` notifications can be cancelled. */
    private val onOfferCleared: () -> Unit = {},
    /** One exchange with the computer of that pairing: a read, or his answer. */
    private val exchange: suspend (String, String?) -> HostUpdateReply,
) {
    data class ActiveFailure(
        val key: String,
        val phase: Phase,
        val platform: HostUpdate.Platform,
        val current: String,
        val target: String?,
        val reason: String?,
        val requiredBytes: Long?,
        val dataState: String?,
        val isLive: Boolean,
    )

    @Serializable
    private data class Attempt(
        val version: String, val current: String, val began: Long, val attemptId: String? = null,
        /** The failure he answered with Try again, by the id the computer gave it: said once more, it is no new failure. */
        val recoveryOffer: String? = null,
        /** Stable failure identity of the failure he answered with Try again (takes precedence over `recoveryOffer`). */
        val answeredFailureId: String? = null,
        /** Pre-existing `lastFailure.attemptId` already present when a fresh Update started, so it isn't mistaken for the new attempt failing. */
        val priorLastFailureId: String? = null,
    )

    @Serializable
    private data class PersistedSilence(val pairing: String, val since: Long)

    @Serializable
    private data class PersistedAcknowledgement(val pairing: String, val failureKey: String)

    /** Which of the two is updated next. The computer goes first, unless it already needs a newer phone, or its own update
     * failed or was put off: the phone he holds is never cut off, and nothing but this app shows him its new file. */
    enum class Next { Nothing, Computer, Phone, ComputerFirst, PhoneFirst }

    /** The steps of an update, in order. */
    enum class Step(val words: String) {
        Download("Download"), Install("Install and restart"), Data("Backup and data update"), Check("Final check"),
    }

    /** An update he started ended well, and he has not opened its page since. */
    var isNews by mutableStateOf(false)
        private set

    /** Version just finished updating to, held briefly for the "Life is updated" capsule. */
    var completedCapsuleVersion by mutableStateOf<String?>(null)
        private set

    /** Clears the one-shot "Life is updated" capsule flag once shown. */
    fun consumeCompletedCapsule() { completedCapsuleVersion = null }

    /** He sees how it ended. */
    fun seen() { isNews = false }

    /** The phone may be updated now. */
    val isPhonesTurn: Boolean get() = !isUnderWay && (next == Next.Phone || next == Next.PhoneFirst)

    private val isOffered: Boolean
        get() = status?.let { it.phase in setOf(Phase.Available, Phase.Desktop) && !it.isDeferred && !isPuttingOff } == true

    /** It has a row in Settings: one put off with Later has none. */
    val hasRow: Boolean get() = isUnderWay || hasFailed || isNews || isOffered || phoneNeedsUpdate || isComputerTooOld

    /** How long the computer has been silent, as it matters: a restart in the middle of an update is no outage. */
    enum class Silence { Restarting, Reconnecting, Long, Endless }

    var status by mutableStateOf<HostUpdate?>(null)
        private set
    private var fit by mutableStateOf<VersionFit?>(null)
    private var attempt by mutableStateOf<Attempt?>(null)
    /** His answer on its way. */
    var sending by mutableStateOf<Action?>(null)
        private set
    /** The computer takes no updates from this phone. */
    var isRefused by mutableStateOf(false)
        private set
    var isLooking by mutableStateOf(false)
        private set
    /** He asked for a check, and the computer did not say it finished one. */
    var isUnconfirmed by mutableStateOf(false)
        private set
    /** What came of his last tap, while the computer does not show it yet. */
    var notice by mutableStateOf<String?>(null)
        private set
    /** For how long the computer has not answered (milliseconds), as of the last try; null while it does. */
    var silentFor by mutableStateOf<Long?>(null)
        private set
    private var silentSince: Long? = null
    private var acknowledgedFailureKey by mutableStateOf<String?>(null)
    /** The offer he just put off, or the failure he skipped, until the computer shows it knows. */
    private var putOff by mutableStateOf<Pair<String, Long>?>(null)
    private var readFrom: String? = null
    /** Moved on by each of his answers and each new pairing: a read begun before says nothing any more. */
    private var turn = 0
    /** Monotonic read sequence so an older concurrent `refresh()` can never overwrite a newer one. */
    private var readSeq = 0
    private var appliedSeq = 0

    /** The pairing ended. What was on disk went with it (`PairingStore.OF_PAIRING`). */
    fun forget() {
        turn++
        readSeq++
        appliedSeq = readSeq
        status = null; fit = null; attempt = null; sending = null; isRefused = false; isLooking = false; isUnconfirmed = false; notice = null
        silentFor = null; silentSince = null; acknowledgedFailureKey = null; putOff = null; readFrom = null; isNews = false; completedCapsuleVersion = null
        synchronized(prefs) {
            prefs.edit(commit = true) {
                remove(SILENT_SINCE_KEY)
                remove(ACK_FAILURE_KEY)
            }
        }
    }

    val version: String? get() = status?.current ?: attempt?.current
    val device: String get() = "computer"

    val isUnderWay: Boolean get() = attempt != null || sending?.starts == true || status?.isUnderWay == true

    /** Shared app-wide signal: true while a computer update is actively running and has not crossed the 10-minute silence timeout. */
    val isUpdatingComputer: Boolean get() = isUnderWay && (silentFor == null || silentFor!! < GIVEN_UP_MILLIS)

    /** When the running update began (or when contact dropped), for the "since HH:MM" capsule. */
    val updatingSinceMillis: Long? get() = silentSince ?: status?.startedAt?.takeIf { it > 0L } ?: attempt?.began

    /** When the current waiting stage began (`stageAt`), for the 5-minute `Not now` cancel pill. */
    val waitingSinceMillis: Long? get() = status?.takeIf { it.phase == Phase.Waiting }?.stageAt?.takeIf { it > 0L }

    /** True when the host supports canceling the active wait/download (`Not now`). */
    val canCancel: Boolean get() = sending == null && status?.answer(Action.Cancel) != null

    /** Silent for at least 3 minutes (180s) but under 10 minutes (600s) during an active update. */
    val isSilentThreeMinutes: Boolean get() = isUnderWay && silentFor?.let { it in 180_000L until GIVEN_UP_MILLIS } == true

    /** Silent for 10+ minutes (600s) during an active update. */
    val isSilentTenMinutes: Boolean get() = isUnderWay && silentFor?.let { it >= GIVEN_UP_MILLIS } == true

    /** Render state for an in-chat `host_update:<target>` row, kept identical to iPhone's `HostUpdates.ThreadRowState`. */
    sealed interface ThreadRowState {
        data object Hidden : ThreadRowState
        data object Settled : ThreadRowState
        data object Running : ThreadRowState
        data class Ready(val canStart: Boolean) : ThreadRowState
        data class Failed(val canRetry: Boolean) : ThreadRowState
    }

    fun threadRowState(target: String): ThreadRowState {
        val current = status
        if (hasFailed && current?.target == target) {
            return ThreadRowState.Failed(canRetry = allows(Action.Retry, current))
        }
        if (isUnderWay && (expectedVersion == target || current?.target == target)) return ThreadRowState.Running
        if (current?.current == target && !isUnderWay && !hasFailed &&
            current.phase !in setOf(Phase.Checking, Phase.Manual, Phase.Failed, Phase.RolledBack)
        ) {
            return ThreadRowState.Settled
        }
        if (hasAnswered && current?.target == target && !isPuttingOff && !current.isDeferred &&
            (current.phase == Phase.Available || current.phase == Phase.Desktop)
        ) {
            return ThreadRowState.Ready(canStart = canAccept)
        }
        return ThreadRowState.Hidden
    }

    /** The failure to surface to the user: prefers live failed `status`, else non-nil `status.lastFailure` when not updating. */
    val activeFailure: ActiveFailure?
        get() {
            val current = status ?: return null
            if (hasFailed) {
                val key = current.failureIdentityKey ?: return null
                return ActiveFailure(
                    key = key, phase = current.phase, platform = current.platform, current = current.current,
                    target = current.target, reason = current.reason, requiredBytes = current.requiredBytes,
                    dataState = current.dataState, isLive = true,
                )
            }
            if (!isUnderWay && !isPuttingOff) {
                val last = current.lastFailure ?: return null
                val key = last.failureIdentityKey ?: return null
                return ActiveFailure(
                    key = key, phase = last.phase, platform = current.platform, current = current.current,
                    target = last.target, reason = last.reason, requiredBytes = null,
                    dataState = last.dataState, isLive = false,
                )
            }
            return null
        }

    /** Stable identity key of the currently active failure if the user has not acknowledged it yet. */
    val unseenFailureKey: String?
        get() = activeFailure?.takeIf { it.key != acknowledgedFailureKey }?.key

    /** Calm headline for the currently unseen failure, shared with `UpdatesPage` and `HostUpdateThreadRow`. */
    val unseenFailureTitle: String?
        get() = activeFailure?.takeIf { it.key != acknowledgedFailureKey }?.let(::failureWords)?.headline

    /** Marks ONLY the exact `key` as seen (never acknowledging a newer failure that replaced it). */
    fun markFailureSeen(key: String) {
        val trimmed = key.trim()
        if (trimmed.isEmpty()) return
        val currentKey = activeFailure?.key
        if (currentKey != null && currentKey != trimmed) return
        acknowledgedFailureKey = trimmed
        val activePairing = readFrom ?: pairing() ?: return
        synchronized(prefs) {
            if (pairing() == activePairing) {
                prefs.edit(commit = true) {
                    putString(ACK_FAILURE_KEY, Json.encodeToString(PersistedAcknowledgement(activePairing, trimmed)))
                }
            }
        }
    }

    val expectedVersion: String? get() = attempt?.version
    val hasFailed: Boolean get() = !isUnderWay && !isPuttingOff && status?.hasFailed == true

    val phoneNeedsUpdate: Boolean get() = fit == VersionFit.PhoneTooOld || phoneOffer() != null
    val isComputerTooOld: Boolean get() = fit == VersionFit.ComputerTooOld
    val isPhoneTooOld: Boolean get() = fit == VersionFit.PhoneTooOld

    /** An update he may accept from here. */
    val canAccept: Boolean get() = status?.offer != null && !isPuttingOff && !isUnderWay && silentFor == null
    val isPuttingOff: Boolean get() = putOff != null || sending == Action.Later || sending == Action.Skip

    /** Whether it said anything about its version yet. */
    val hasAnswered: Boolean get() = status != null || fit != null || isRefused

    /** One only the computer itself can accept. */
    val isAcceptedThere: Boolean get() = !isUnderWay && status?.let { it.phase == Phase.Desktop && it.target != null } == true

    val computerHasUpdate: Boolean
        get() = canAccept || isOffered

    val next: Next
        get() = when {
            fit == VersionFit.ComputerTooOld -> Next.Computer
            fit == VersionFit.PhoneTooOld -> if (computerHasUpdate) Next.PhoneFirst else Next.Phone
            computerHasUpdate -> if (!phoneNeedsUpdate) Next.Computer else if (status?.isDeferred == true) Next.Phone else Next.ComputerFirst
            phoneNeedsUpdate -> Next.Phone
            else -> Next.Nothing
        }

    /** Said only on the computer's own word, never for want of an answer. */
    val isUpToDate: Boolean
        get() = !isUnderWay && !hasFailed && !isUnconfirmed && silentFor == null && next == Next.Nothing &&
            status?.phase in setOf(Phase.Current, Phase.Updated)

    /** Accepted on the Mac itself, it is downloaded and waits there for a click. One accepted here restarts by itself. */
    val waitsForClick: Boolean
        get() = attempt == null && status?.let { it.phase == Phase.Waiting && it.platform == HostUpdate.Platform.Mac && it.attemptId == null && it.stage != "preparing" } == true

    /** The step under way, only as the computer said; null when that says nothing sure. */
    val step: Step?
        get() = status?.takeIf { isUnderWay }?.let {
            when (it.phase) {
                Phase.Downloading -> Step.Download
                // Before the download the computer readies its recovery; after it, it waits to restart.
                Phase.Waiting -> if (it.stage == "preparing") Step.Download else Step.Install
                Phase.Installing -> Step.Install
                Phase.Checking -> when (it.stage) {
                    "preparing", "backingUp", "migrating" -> Step.Data
                    "restarting", "recovering" -> null
                    else -> Step.Check
                }
                else -> null
            }
        }

    val silence: Silence?
        get() = silentFor?.let {
            when {
                it < 15_000 -> Silence.Restarting
                it < 90_000 -> Silence.Reconnecting
                it < GIVEN_UP_MILLIS -> Silence.Long
                else -> Silence.Endless
            }
        }

    /** Asks the computer where it stands. Changes nothing there. */
    suspend fun refresh() {
        if (sending != null) return
        val pairing = pairing() ?: return
        if (pairing != readFrom) {
            if (readFrom != null) forget()
            readFrom = pairing
            attempt = kept()
            silentSince = keptSilentSince(pairing)
            acknowledgedFailureKey = keptAcknowledgedFailure(pairing)
        }
        val began = turn
        val seq = ++readSeq
        val reply = ask(pairing, null)
        if (began != turn || this.pairing() != pairing || seq <= appliedSeq) return
        appliedSeq = seq
        fit = when (reply) {
            is HostUpdateReply.Status -> {
                onHostMovingStatus(pairing, reply.hostMovingSince)
                reply.fit
            }
            is HostUpdateReply.Inactive -> {
                onHostMovingStatus(pairing, reply.hostMovingSince)
                reply.fit
            }
            else -> null
        }
        isRefused = reply is HostUpdateReply.Unavailable
        when {
            reply is HostUpdateReply.Status -> heard(reply.update)
            // Early in an update, a computer with nothing to say is one still starting.
            reply == null || attempt?.isLost == false -> silent()
            else -> {
                answered()
                keep(null)
                status = null
            }
        }
    }

    /** Refreshed for as long as it is watched. A tap of his is followed at once, whatever it was waiting for. */
    suspend fun follow(): Nothing {
        while (true) {
            refresh()
            var waited = 0L
            do {
                pause(SOON_MILLIS)
                waited += SOON_MILLIS
            } while (waited < pace)
        }
    }

    /** Updated and working, while the computer still watches it and could put the old version back. */
    val isSettling: Boolean get() = status?.run { phase == Phase.Updated && !supports(Action.Check) } == true

    /** Often while something moves or the computer is back any moment, seldom while nothing does. */
    private val pace: Long
        get() = when {
            isUnderWay || isPuttingOff || isSettling -> SOON_MILLIS
            silentFor != null -> if (silence == Silence.Endless) IDLE_MILLIS else SOON_MILLIS
            !hasAnswered -> SOON_MILLIS
            isAcceptedThere -> 15_000
            else -> IDLE_MILLIS
        }

    /** The computer had time enough, or this phone's clock was moved back: from then on what the computer says of itself
     * stands, whatever became of his tap. */
    private val Attempt.isLost get() = now() - began !in 0 until GIVEN_UP_MILLIS

    private fun answered() {
        silentSince = null
        silentFor = null
        notice = null
        persistSilentSince(null)
    }

    private fun silent() {
        // From now on when this phone's clock was moved back.
        val since = silentSince?.takeIf { it <= now() } ?: now().also {
            silentSince = it
            persistSilentSince(it)
        }
        silentFor = now() - since
        notice = null
    }

    private fun heard(fresh: HostUpdate) {
        answered()
        val before = status
        status = fresh
        if (fresh.phase == Phase.Updated || fresh.isDeferred || fresh.isUnderWay) onOfferCleared()
        if (fresh.lastCheckedAt != null && fresh.lastCheckedAt != before?.lastCheckedAt || fresh.offer != before?.offer) isUnconfirmed = false
        putOff?.let { (offer, until) ->
            if (fresh.isDeferred || fresh.answerable != offer || until - now() !in 1..PUT_OFF_MILLIS) putOff = null
        }
        val asked = attempt
        if (asked != null) {
            val isIt = fresh.target == asked.version || fresh.attemptId != null && fresh.attemptId == asked.attemptId
            val withinConfirmationWindow = now() - asked.began in 0 until 30_000L
            // Retry confirmation uses exact attemptId when both sides know it, falling back to
            // recoveryOffer only for legacy hosts without attemptId, and ONLY during the 30s window.
            val freshAttemptId = fresh.attemptId?.trim()?.takeIf { it.isNotEmpty() }
            val matchesAnsweredFailure = if (asked.answeredFailureId != null && freshAttemptId != null) {
                freshAttemptId == asked.answeredFailureId
            } else {
                asked.recoveryOffer != null && fresh.recoveryOffer == asked.recoveryOffer
            }
            val isAnswered = matchesAnsweredFailure && withinConfirmationWindow
            val lastFailureEndedAttempt = run {
                if (fresh.isUnderWay) return@run false
                val last = fresh.lastFailure ?: return@run false
                val lastId = last.attemptId.trim()
                if (asked.priorLastFailureId != null && lastId.isNotEmpty() && lastId == asked.priorLastFailureId) {
                    return@run false
                }
                if (asked.answeredFailureId != null && lastId.isNotEmpty() && lastId == asked.answeredFailureId) {
                    return@run !withinConfirmationWindow && last.target == asked.version
                }
                val trackedId = asked.attemptId?.trim()?.takeIf { it.isNotEmpty() }
                if (trackedId != null) lastId == trackedId else last.target == asked.version
            }
            val hasEnded = lastFailureEndedAttempt || (!isAnswered && when (fresh.phase) {
                Phase.Updated -> fresh.current == asked.version && (fresh.target == null || isIt)
                Phase.RolledBack -> isIt && fresh.current == asked.current
                Phase.Failed, Phase.Manual -> isIt
                else -> false
            })
            // A receipt lost for good must not hide a later offer: he may answer that one.
            if (hasEnded || !fresh.isUnderWay && asked.isLost) {
                isNews = hasEnded && fresh.phase == Phase.Updated
                if (isNews) completedCapsuleVersion = fresh.current
                keep(null)
            } else {
                if (isIt && !isAnswered && fresh.attemptId != null && fresh.attemptId != asked.attemptId) {
                    keep(asked.copy(attemptId = fresh.attemptId))
                }
                notice = when {
                    isIt && fresh.isUnderWay -> null
                    isIt && (isAnswered || fresh.phase == Phase.Available) && withinConfirmationWindow -> "Waiting for confirmation…"
                    else -> UNCONFIRMED
                }
            }
        }
        if (unseenFailureKey != null) {
            completedCapsuleVersion = null
            isNews = false
        }
    }

    /** The id his answer is bound to: an offer's, or a failure's. */
    private val HostUpdate.answerable get() = offer ?: recoveryOffer

    /** Whether he may answer `shown`, on screen now, so. */
    fun allows(action: Action, shown: HostUpdate): Boolean = when (action) {
        Action.Cancel -> sending == null && shown.answer(action) != null
        else -> !isUnderWay && sending == null && silentFor == null && shown.answer(action) != null && !isPuttingOff
    }

    /** His answer to the update he sees: sent once. Until the computer says what came of it, nothing is claimed. */
    suspend fun choose(action: Action, shown: HostUpdate) {
        val pairing = readFrom ?: return
        val answer = shown.answer(action)
        if (this.pairing() != pairing || status != shown || !allows(action, shown) || answer == null) return
        sending = action
        val began = ++turn
        readSeq++
        appliedSeq = readSeq
        if (action.starts) {
            shown.target?.let {
                val answeredAttemptId = if (action == Action.Retry) shown.attemptId?.trim()?.takeIf { id -> id.isNotEmpty() } else null
                val priorFailureId = if (action == Action.Update) shown.lastFailure?.attemptId?.trim()?.takeIf { id -> id.isNotEmpty() } else null
                keep(
                    Attempt(
                        version = it,
                        current = shown.current,
                        began = now(),
                        attemptId = if (action == Action.Retry) null else shown.attemptId,
                        recoveryOffer = if (action == Action.Retry) shown.recoveryOffer else null,
                        answeredFailureId = answeredAttemptId,
                        priorLastFailureId = priorFailureId,
                    ),
                )
            }
        }
        val reply = ask(pairing, answer)
        if (began != turn) return
        sending = null
        turn++
        readSeq++
        appliedSeq = readSeq
        when (reply) {
            HostUpdateReply.Received -> {
                if (action == Action.Cancel) {
                    keep(null)
                    notice = "Stopping the update…"
                } else {
                    onOfferCleared()
                    if (!action.starts) shown.answerable?.let { putOff = it to now() + PUT_OFF_MILLIS }
                }
            }
            // Nothing left this phone, so nothing started: he may tap again.
            is HostUpdateReply.NotSent -> {
                keep(null)
                notice = reply.why
            }
            HostUpdateReply.Stale, HostUpdateReply.Unavailable -> {
                keep(null)
                status = null
                fit = null
                notice = "This update is no longer available. Checking again…"
            }
            // It may have it: the next reads say.
            else -> silent()
        }
    }

    /** His tap on Check for updates: asks the computer to look, and waits for it to say it did. */
    suspend fun check() {
        if (sending != null || isLooking) return
        isLooking = true
        try {
            if (status == null) refresh()
            val pairing = readFrom ?: return
            val before = status
            isUnconfirmed = true
            val answer = before?.answer(Action.Check)
            if (answer == null || ask(pairing, answer) != HostUpdateReply.Received) return refresh()
            repeat(CHECK_TRIES) {
                refresh()
                if (!isUnconfirmed) return
                pause(1_000)
            }
        } finally {
            isLooking = false
        }
    }

    private suspend fun ask(pairing: String, answer: String?): HostUpdateReply? = try {
        exchange(pairing, answer)
    } catch (e: LifeError) {
        // Stopped here, as he left the page: that says nothing of the computer.
        currentCoroutineContext().ensureActive()
        val hasStayed = e == LifeError.KeyUnusable || e == LifeError.UnknownPhone || e == LifeError.NotPaired || e is LifeError.Failed && !e.hasGone
        if (answer != null && hasStayed) HostUpdateReply.NotSent(e.reason) else null
    }

    private fun kept(): Attempt? = prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<Attempt>(it) }.getOrNull() }

    private fun keptSilentSince(forPairing: String): Long? =
        prefs.getString(SILENT_SINCE_KEY, null)
            ?.let { runCatching { Json.decodeFromString<PersistedSilence>(it) }.getOrNull() }
            ?.takeIf { it.pairing == forPairing }
            ?.since

    private fun persistSilentSince(since: Long?) {
        val activePairing = readFrom ?: return
        synchronized(prefs) {
            if (pairing() == activePairing) {
                prefs.edit(commit = true) {
                    if (since == null) remove(SILENT_SINCE_KEY)
                    else putString(SILENT_SINCE_KEY, Json.encodeToString(PersistedSilence(activePairing, since)))
                }
            }
        }
    }

    private fun keptAcknowledgedFailure(forPairing: String): String? =
        prefs.getString(ACK_FAILURE_KEY, null)
            ?.let { runCatching { Json.decodeFromString<PersistedAcknowledgement>(it) }.getOrNull() }
            ?.takeIf { it.pairing == forPairing }
            ?.failureKey

    /** Under the pairing's lock: what one computer does is never written as the next one's. */
    private fun keep(next: Attempt?) {
        if (next == attempt) return
        attempt = next
        synchronized(prefs) {
            if (pairing() == readFrom) prefs.edit(commit = true) { if (next == null) remove(NAME) else putString(NAME, Json.encodeToString(next)) }
        }
    }

    companion object {
        const val NAME = "hostUpdate"
        private const val SILENT_SINCE_KEY = "$NAME.silentSince"
        private const val ACK_FAILURE_KEY = "$NAME.acknowledgedFailure"
        private const val UNCONFIRMED = "The update isn’t confirmed yet. Life keeps checking."
        private const val GIVEN_UP_MILLIS = 600_000L
        private const val PUT_OFF_MILLIS = 30_000L
        private const val SOON_MILLIS = 5_000L
        private const val IDLE_MILLIS = 60_000L
        /** The computer's own look takes up to a dozen seconds. */
        private const val CHECK_TRIES = 13
    }
}
