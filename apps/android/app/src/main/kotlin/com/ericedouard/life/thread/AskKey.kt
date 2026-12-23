package com.ericedouard.life.thread

import java.util.UUID
import kotlin.random.Random

/** The key that makes a repeat of an ask one ask. Its start tells Life his words are ones Life wrote and he tapped
 * (`isQuestionAskKey` on the server): what he picked, never his word to send, delete or publish. */
internal object AskKey {
    private const val TAPPED = "00000000-0000-4000-8000-"

    // As the server reads them (`open-questions.ts`): the second group counts a phone's replies, so a changed answer is a tap too.
    private val TAP_KEY = Regex("^00000000-[0-9a-f]{4}-4000-8000-")
    private val QUESTION_KEY = Regex("^00000000-[0-9a-f]{4}-4000-8000-\\d{12}$")

    /** Words he wrote or read in the field. */
    fun written(): String = UUID.randomUUID().toString()

    /** A tap on words Life wrote, a repeat of one included. No question's key. */
    fun tapped(): String = TAPPED + "f" + Random.nextLong(1L shl 44).toString(16).padStart(11, '0')

    /** His tap on the question of Life's entry `entry`, the same on each of his devices: Life takes it once (`questionAskKeyOf`). */
    fun question(entry: Int): String = TAPPED + entry.toString().padStart(12, '0')

    fun isTapped(key: String?): Boolean = key != null && TAP_KEY.containsMatchIn(key)
    fun isQuestion(key: String): Boolean = QUESTION_KEY.containsMatchIn(key)

    /** For asking the same again as a new ask, or going on with it: a tap stays a tap. */
    fun again(key: String?): String = if (isTapped(key)) tapped() else written()
}
