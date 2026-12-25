package com.ericedouard.life.thread

import com.ericedouard.life.blocks.LifeBlock
import java.util.UUID
import kotlin.random.Random

/** The key that makes a repeat of an ask one ask. Its start tells Life his words are ones Life wrote and he tapped
 * (`isQuestionAskKey` on the server): what he picked, never his word to send, delete or publish. */
internal object AskKey {
    private const val TAPPED = "00000000-0000-4000-8000-"

    // As the server reads them (`open-questions.ts`): the second group counts a phone's replies, so a changed answer is a tap too.
    private val TAP_KEY = Regex("^00000000-[0-9a-f]{4}-4000-8000-")
    private val QUESTION_KEY = Regex("^00000000-[0-9a-f]{4}-4000-8000-\\d{12}$")

    data class ParsedQuestionKey(val entry: Int, val reply: Int)

    /** Words he wrote or read in the field. */
    fun written(): String = UUID.randomUUID().toString()

    /** A tap on words Life wrote, a repeat of one included. No question's key. */
    fun tapped(): String = TAPPED + "f" + Random.nextLong(1L shl 44).toString(16).padStart(11, '0')

    /** His reply number `reply` (0 first, more when he answers another or changes one) to entry `entry`'s questions:
     * the same on each of his devices, so Life takes it once (`questionAskKeyOf`). */
    fun question(entry: Int, reply: Int = 0): String =
        "00000000-${reply.toString(16).padStart(4, '0')}-4000-8000-${entry.toString().padStart(12, '0')}"

    fun parseQuestion(key: String?): ParsedQuestionKey? {
        val parts = key?.split("-") ?: return null
        if (parts.size != 5 || parts[0] != "00000000" || parts[1].length != 4 || parts[2] != "4000" || parts[3] != "8000" || parts[4].length != 12) return null
        val reply = parts[1].toIntOrNull(16) ?: return null
        val entry = parts[4].toIntOrNull() ?: return null
        return ParsedQuestionKey(entry = entry, reply = reply)
    }

    /** `picks` by question index, as he reads them: the answer alone, or `<name>: <answer>` lines when several were asked. */
    fun questionWords(picks: Map<Int, String>, asked: List<LifeBlock.Question.Asked>): String =
        asked.indices.mapNotNull { at ->
            picks[at]?.let { pick -> if (asked.size == 1) pick else "${asked[at].name.orEmpty()}: $pick" }
        }.joinToString("\n")

    /** Which of `asked` a reply's `words` answer, and with what. */
    fun questionAnswers(words: String, asked: List<LifeBlock.Question.Asked>): Map<Int, String> {
        if (asked.size == 1) return if (words.isEmpty()) emptyMap() else mapOf(0 to words)
        val result = mutableMapOf<Int, String>()
        for (line in words.split("\n")) {
            for ((at, question) in asked.withIndex()) {
                val start = "${question.name.orEmpty()}: "
                if (line.startsWith(start)) result[at] = line.removePrefix(start)
            }
        }
        return result
    }

    fun isTapped(key: String?): Boolean = key != null && TAP_KEY.containsMatchIn(key)
    fun isQuestion(key: String): Boolean = QUESTION_KEY.containsMatchIn(key)

    /** For asking the same again as a new ask, or going on with it: a tap stays a tap. */
    fun again(key: String?): String = if (isTapped(key)) tapped() else written()
}
