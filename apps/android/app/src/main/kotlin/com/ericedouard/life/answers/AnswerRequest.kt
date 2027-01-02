package com.ericedouard.life.answers

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.Transient
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject

/** His mark on how Life did (`MARKS`, `memory/owner-requests/submitted-request-events.ts`). */
@Serializable(with = RatingMark.Reader::class)
enum class RatingMark(override val wire: String) : WireWord {
    BAD("bad"), OKAY("okay"), GOOD("good"), UNKNOWN("unknown");

    object Reader : WireWordReader<RatingMark>("RatingMark", entries, UNKNOWN)
}

/** His answer to one card: `answer_request_for_owner`'s arguments, `arguments` as they go. */
@Serializable data class AnswerRequest(
    val ref: String,
    val options: List<String>,
    /** The version he saw, on every answer that acts, edits or asks for a change; null on Later, Undo and a rating. */
    val cardVersion: String? = null,
    val note: String? = null,
    val person: String? = null,
    val name: String? = null,
    val undo: Boolean? = null,
    val rate: RatingMark? = null,
    val edit: Edit? = null,
    /** His Later's own time. */
    val until: String? = null,
    /** What to change in the card's draft: its agent redoes it. */
    val revise: String? = null,
    val stopRevise: Boolean? = null,
    /** His Send now on a card he scheduled: it goes at once instead. */
    val sendAtOnce: Boolean? = null,
    /** His Cancel of a card he scheduled: nothing goes, and it is a draft again. */
    val unschedule: Boolean? = null,
    /** Only a check of his that passed on this phone makes one (`OwnerProof`). */
    val ownerVerified: OwnerProof? = null,
    val approvedEdit: String? = null,
    /** Voice keys from `clips[].voiceKey` (`<jobId> <speakerLabel>`) taken out as a different voice on a mixed voice card. */
    val excludeVoices: List<String>? = null,
    /** His Send on a chat page's own draft: the chat is on screen, so Life doesn't check who wrote since.
     * No argument: it travels beside the tap's key (`life/fromChat`), and an answer kept for later loses it. */
    @Transient val isFromChat: Boolean = false,
) {
    /** His hand edit: every bubble he changed, by its index (a one-text draft's is 0). */
    @Serializable data class Edit(val bubbles: List<Bubble>) {
        @Serializable data class Bubble(val i: Int, val text: String, val translation: String? = null)
    }

    /** The same answer for the voices he kept: `voices` (their keys) stay unnamed, asked again on their own. */
    fun leavingOut(voices: List<String>): AnswerRequest = copy(excludeVoices = voices.ifEmpty { null })

    val arguments: JsonObject
        get() = wireJson.encodeToJsonElement(
            if (excludeVoices?.isEmpty() == true) copy(excludeVoices = null) else this,
        ).jsonObject

    val isUndo: Boolean get() = undo == true
    private val revises: Boolean get() = revise != null || stopRevise == true

    /** The card stays as it was, or open, after it. */
    val leavesOpen: Boolean get() = isUndo || options == listOf(LATER) || edit != null || rate != null || revises || unschedule == true

    /** Of the words he sees now, so never kept to land on others later. */
    val changesDraft: Boolean get() = edit != null || revises || unschedule == true

    companion object {
        const val LATER = "later"

        /** The tap a surface records for his Cancel of a scheduled card, which picks no option. */
        const val UNSCHEDULE_TAP = "unschedule"

        /** Names no time: Life brings it back at the one it chose. */
        fun later(ref: String) = AnswerRequest(ref, listOf(LATER))
        fun undoing(ref: String) = AnswerRequest(ref, emptyList(), undo = true)
        fun rating(ref: String, mark: RatingMark) = AnswerRequest(ref, emptyList(), rate = mark)
        fun editing(ref: String, bubbles: List<Edit.Bubble>, cardVersion: String? = null) =
            AnswerRequest(ref, emptyList(), cardVersion, edit = Edit(bubbles))
        fun revising(ref: String, words: String, cardVersion: String? = null) =
            AnswerRequest(ref, emptyList(), cardVersion, revise = words)
        fun unscheduling(ref: String) = AnswerRequest(ref, emptyList(), unschedule = true)
        fun stoppingRevision(ref: String) = AnswerRequest(ref, emptyList(), stopRevise = true)
    }
}

/**
 * Proof that he was here: made of a check that passed (`OwnerCheck.Outcome.Passed`), or of his unlock of his computer from this
 * phone (`HostUnlock.Outcome.Unlocked`), and by nothing else. It goes as `ownerVerified: true` and is never read back
 * from storage or the wire, so an answer kept for later can never carry one.
 */
@Serializable(with = OwnerProof.Writer::class)
class OwnerProof private constructor() {
    /** One proof is as good as another: the same answer checked twice is the same answer, under the same key. */
    override fun equals(other: Any?) = other is OwnerProof
    override fun hashCode() = 1
    override fun toString() = "OwnerProof"

    companion object {
        /** The system's prompt said it is him. */
        fun from(@Suppress("UNUSED_PARAMETER") passed: OwnerCheck.Outcome.Passed): OwnerProof = OwnerProof()

        /** His computer unlocked: signing Life's challenge with this phone's key was itself his check. */
        fun from(@Suppress("UNUSED_PARAMETER") unlocked: HostUnlock.Outcome.Unlocked): OwnerProof = OwnerProof()
    }

    object Writer : KSerializer<OwnerProof> {
        override val descriptor = PrimitiveSerialDescriptor("life.OwnerProof", PrimitiveKind.BOOLEAN)
        override fun serialize(encoder: Encoder, value: OwnerProof) = encoder.encodeBoolean(true)
        override fun deserialize(decoder: Decoder): OwnerProof = throw SerializationException("A proof is never read back.")
    }
}

/** Only what the system itself told may say it is him: making a pass is an error anywhere that does not opt in, which the
 * check alone does (`SystemOwnerPrompt`). */
@RequiresOptIn("Only the check that it is him makes this.", RequiresOptIn.Level.ERROR)
@Target(AnnotationTarget.CONSTRUCTOR)
annotation class SaysItIsHim

/** What this phone must have before it can tell it is him, and Android said it has not. Never read into a cancel, a lockout or
 * an error. */
enum class PhoneProtection { ScreenLock, Biometrics }

/** His face, finger or the phone's own screen lock, checked by the system's prompt, `reason` its title (`OwnerPrompt`). */
fun interface OwnerCheck {
    suspend fun check(reason: String): Outcome

    sealed interface Outcome {
        class Passed @SaysItIsHim constructor() : Outcome
        /** A cancel, a lockout, a phone with no screen lock (`missing`) or an error: `why` in words for him. */
        data class NotPassed(val why: String, val isLockout: Boolean = false, val missing: PhoneProtection? = null) : Outcome {
            companion object {
                val cancelled = NotPassed("You cancelled. Nothing was sent from this phone.")
            }
        }
    }
}

/** His computer unlocked from this phone by a key only a strong biometric opens. */
fun interface HostUnlock {
    suspend fun unlock(): Outcome

    /** This phone doesn't keep the computer's password yet: the tap asks for it, then goes on. */
    val needsSetUp: Boolean get() = false

    sealed interface Outcome {
        class Unlocked @SaysItIsHim constructor() : Outcome
        /** It was open before anything was typed: the host already withdrew open unlock cards on `not-locked`. */
        data class AlreadyOpen(val why: String) : Outcome
        data object Cancelled : Outcome
        data class Failed(val why: String, val missing: PhoneProtection? = null) : Outcome
    }
}
