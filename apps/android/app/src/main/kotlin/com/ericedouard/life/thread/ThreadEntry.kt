package com.ericedouard.life.thread

import com.ericedouard.life.connector.PressWording

import com.ericedouard.life.connector.AskedFrom

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.settings.lives.PeerDirect
import com.ericedouard.life.voice.VoiceTurn
import kotlinx.serialization.Serializable

/** Question of an answer his next composer words answer ("Something else" handoff). */
data class QuestionReplyTarget(
    val entry: ThreadEntry,
    val question: Int,
    val quote: String,
)

/** One exchange as the thread shows it: Life's record of one, or an ask of this phone until the record holds it. */
@Immutable
@Serializable
data class ThreadEntry(
    /** The row's own id, the same before and after Life's record takes the ask over: its place on screen never moves. */
    val id: String,
    val at: WireInstant,
    val phase: Phase,
    val timeZone: String? = null,
    val words: String = "",
    val files: List<ThreadFile> = emptyList(),
    /** The key that makes a repeat of the ask one ask. Empty: read from Life's record. */
    val key: String = "",
    /** Life's number for it. */
    val entry: Int? = null,
    val replyEntry: Int? = null,
    val answer: String? = null,
    /** When Life answered; null on an ask with no answer yet. */
    val answeredAt: WireInstant? = null,
    val why: String? = null,
    val code: String? = null,
    val action: String? = null,
    /** Life refused it for his voice (`WireEntry.isVoiceUnverified`). */
    val isVoiceUnverified: Boolean = false,
    /** A try under its key may have reached Life, which has not said how it ended: true from before a call leaves, and
     * until Life's own result. Asked again it keeps its key, and it can be stopped, never let go. */
    val mayHaveGone: Boolean = false,
    /** Consumed on restore for asks stopped before Stops were saved separately. */
    internal val isStopping: Boolean = false,
    /** His tap on a question another phone of his had answered with other words: Life never took it, and its key is spent. */
    val isSpent: Boolean = false,
    val screen: AskedFrom? = null,
    val matter: String? = null,
    val continues: Int? = null,
    val follows: Int? = null,
    val handed: List<Handed> = emptyList(),
    val progress: WireEntry.Progress? = null,
    val pressId: String? = null,
    val isPendantPaused: Boolean = false,
    val isTimedOutPress: Boolean = false,
    val isSpoken: Boolean = false,
    /** Voice turn ref attached to a voice-refused spoken entry (rows A036 & C68). */
    val spokenTurn: VoiceTurn? = null,
    /** Asked with "Hey Life", which the pendant heard: its words are whole. */
    val isFromWake: Boolean = false,
    val reminder: Reminder? = null,
    val reminders: List<Reminder> = emptyList(),
    /** Confirmed writes for this exchange (`MemoryReceipt`, row A080). */
    val memoryReceipt: MemoryReceipt? = null,
    /** What his words were about: the header over them in his bubble. */
    val about: WireEntry.About? = null,
    /** Structured metadata for a direct peer answer (`peer_direct`). */
    val peerDirect: PeerDirect? = null,
    /** Structured metadata for an exchange the live voice answered without asking Life (`voice_exchange`). */
    val voiceExchange: VoiceExchange? = null,
    /** Structured metadata for a computer update announcement (`host_update:<target>`). */
    val hostUpdate: WireEntry.HostUpdateNotice? = null,
    /** Life's reaction to the owner's bubble (row A079). */
    val lifeReaction: String? = null,
    /** The owner's reaction to Life's answer (row A078). */
    val ownerReaction: String? = null,
    /** Entry number whose `life:question` block this ask answers, if any. */
    val answersQuestionsOf: Int? = null,
    val startsLiveVoice: Boolean = false,
) {
    /** `Sending` from its tap to its end, a cut one included; `Waiting`: it never reached Life and goes once Life is back. */
    enum class Phase { Sending, Waiting, Answered, Failed, Stopped }

    val isUnsettled: Boolean get() = phase == Phase.Sending || phase == Phase.Waiting

    /** Cut while Life worked on it: Continue takes it up. */
    val isInterrupted: Boolean get() = phase == Phase.Failed && code == AskCode.INTERRUPTED && entry != null

    /** Cut by a provider's limit: neither Continue nor the same words yet. */
    val isBlocked: Boolean get() = phase == Phase.Failed && code == AskCode.BLOCKED && entry != null

    val pressStep: String? get() =
        if (pressId != null && !isPendantPaused && !isTimedOutPress && words.isEmpty() && phase == Phase.Sending && replyEntry == null) {
            PressWording.WORKING
        } else null

    /** Said to the pendant with no button: its bubble has "From the pendant" under it. */
    val isFromPendant: Boolean get() = (isSpoken || isFromWake) && pressId == null

    /** He asked it, with words, files or both. */
    val isAsked: Boolean get() = words.isNotEmpty() || files.isNotEmpty()

    /** Whether its words may be asked again as they are. What the pendant heard is his to read first, in the field. */
    val canAskAgain: Boolean get() = phase == Phase.Failed && follows == null && isAsked && !isInterrupted && !isBlocked && !isSpoken

    /** His one way on with a failed ask from here; null when it has none. */
    internal enum class Again { Continue, TryAgain, Edit }

    internal val again: Again? get() = when {
        isInterrupted -> Again.Continue
        canAskAgain -> Again.TryAgain
        // What the pendant heard is his to read before it is asked again.
        phase == Phase.Failed && isSpoken && words.isNotBlank() && !isBlocked -> Again.Edit
        else -> null
    }

    /** Whether `record` is Life's record of this very ask. Two phones may answer one question under its one key: other words
     * are the other phone's answer. */
    internal fun isIn(record: WireEntry): Boolean =
        record.askKey == key && (!AskKey.isQuestion(key) || record.words.isNullOrEmpty() || record.words == words)

    val failure: String
        get() = when (code) {
            AskCode.SERVICE_OFF -> "Automatic work is off, so Life can’t answer."
            AskCode.SERVICE_UNREACHABLE -> "Life’s agents did not answer. Try again in a moment."
            else -> why?.ifEmpty { null } ?: "I couldn’t answer that."
        }

    companion object {
        fun of(w: WireEntry, id: String) = ThreadEntry(
            id = id, at = w.at, timeZone = w.timeZone, words = w.words.orEmpty(), files = w.files,
            phase = if (w.error == LIFE_STOPPED) Phase.Stopped else if (w.error != null) Phase.Failed else if (w.answer == null) Phase.Sending else Phase.Answered,
            entry = w.id, replyEntry = w.replyEntry, answer = w.answer, answeredAt = w.answeredAt, why = w.error,
            code = if (w.canContinue) AskCode.INTERRUPTED else if (w.isBlocked) AskCode.BLOCKED else null,
            action = w.failureAction, isVoiceUnverified = w.isVoiceUnverified, follows = w.follows, handed = w.handed, progress = w.progress, pressId = w.pressId, isPendantPaused = w.isPendantPaused, isSpoken = w.spoken != null || w.pressId != null, spokenTurn = w.spoken?.turn, isFromWake = w.wakeStart != null, reminder = w.reminder, reminders = w.reminders,
            memoryReceipt = w.memoryReceipt, about = w.about, peerDirect = w.peerDirect, voiceExchange = w.voiceExchange, hostUpdate = w.hostUpdate, lifeReaction = w.lifeReaction, ownerReaction = w.ownerReaction,
            answersQuestionsOf = AskKey.parseQuestion(w.askKey)?.entry,
            startsLiveVoice = w.startsLiveVoice,
        )
    }
}

/** An answer as it streams, read by its one row alone. */
@Stable
class LiveAnswer {
    /** Where his ask stands, as Life said it: never Thinking before something thinks. */
    enum class Stage { Sending, Received, Reconnecting, Queued, Thinking }

    val stage: Stage get() = connection ?: progress
    val isCutOff: Boolean get() = connection != null
    val hasStreamedContent: Boolean get() = runs.isNotEmpty() || loadingBlock != null
    val line: String
        get() = when (stage) {
            Stage.Sending -> "Sending…"
            Stage.Received -> "Life has it"
            Stage.Queued -> "Waiting for your last ask"
            Stage.Reconnecting -> "Reconnecting…"
            Stage.Thinking -> step?.let { if (it.what.isEmpty()) it.verb else "${it.verb} ${it.what}" } ?: "Thinking…"
        }
    var step by mutableStateOf<MainSessionLine.Step?>(null)
        private set
    /** Life's reaction streamed before the answer finishes (row A079). */
    var reaction by mutableStateOf<String?>(null)
        private set
    /** Inline biometric check requested mid-answer (row A097); one instance kept per check `ref` across replays. */
    var faceID by mutableStateOf<InlineFaceID?>(null)
        private set
    /** Block type currently being generated, shown as a fixed-height placeholder (row A044). */
    var loadingBlock by mutableStateOf<String?>(null)
        private set
    /** Its words so far; a step or a block between two runs keeps them apart. */
    val runs = mutableStateListOf<String>()

    private var progress by mutableStateOf(Stage.Sending)
    /** What stands between this phone and an ask Life may have; null once its lines come. */
    internal var connection by mutableStateOf<Stage?>(null)
    internal var attempt = 0
    /** How many lines are drawn: Life sends them all again to each try. */
    internal var lineCount = 0
    internal var hasBegun = false
    /** Life said a line about it: it has the ask, and later ones no longer wait for it. */
    internal var isTaken = false
    private var startsRun = false

    internal fun draw(line: MainSessionLine) {
        when (line) {
            is MainSessionLine.Status ->
                if (progress == Stage.Sending || progress == Stage.Received) progress = if (line.isQueued) Stage.Queued else Stage.Received
            is MainSessionLine.Thinking -> { progress = Stage.Thinking; step = null }
            is MainSessionLine.Compacting -> Unit
            is MainSessionLine.Step -> { progress = Stage.Thinking; step = line; startsRun = true; loadingBlock = null }
            is MainSessionLine.BlockLoading -> { loadingBlock = line.type; step = null }
            MainSessionLine.Block -> { startsRun = true; loadingBlock = null }
            is MainSessionLine.Words -> {
                if (line.text.isEmpty()) return
                val isWhitespaceOnly = line.text.trim().isEmpty()
                // Preserve loading slot across whitespace-only chunks; non-whitespace words mean plain fallback.
                if (loadingBlock != null) {
                    if (isWhitespaceOnly) return
                    loadingBlock = null
                }
                step = null
                if (runs.isEmpty() || startsRun) runs += line.text else runs[runs.lastIndex] += line.text
                startsRun = false
            }
            is MainSessionLine.Reaction -> reaction = line.emoji
            is MainSessionLine.FaceID -> {
                if (faceID?.ref != line.ref) faceID = InlineFaceID(line.ref, line.cardVersion)
            }
        }
    }
}
