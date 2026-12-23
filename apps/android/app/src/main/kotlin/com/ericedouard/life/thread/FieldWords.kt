package com.ericedouard.life.thread

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.wireJson

/** The words he has not sent, in each Ask Life field: kept on disk as he leaves the app, so its end loses none. They
 * belong to the pairing, like `records`. */
class FieldWords(private val records: AnswerRecords) {
    private val fields = mutableMapOf<String, TextFieldState>()
    private var kept = read()

    /** The field that speaks to `subject` (a card's ref; empty: the thread). */
    fun of(subject: String): TextFieldState = fields.getOrPut(subject) { TextFieldState(kept[subject].orEmpty()) }

    fun keep() {
        val words = (kept + fields.mapValues { it.value.text.toString() }).filterValues { it.isNotBlank() }
        if (words == kept) return
        kept = words
        records.write(NAME, wireJson.encodeToString(words))
    }

    fun clear() {
        kept = emptyMap()
        fields.values.forEach { it.clearText() }
        records.write(NAME, "{}")
    }

    private fun read(): Map<String, String> =
        records.read(NAME)?.let { runCatching { wireJson.decodeFromString<Map<String, String>>(it) }.getOrNull() }.orEmpty()

    private companion object { const val NAME = "words" }
}

/** Puts `words` in the field under what he already typed, which stays; there already, they are not doubled. */
internal fun TextFieldState.add(words: String) {
    if (text.toString() == words || text.endsWith("\n\n$words")) return
    setTextAndPlaceCursorAtEnd(if (text.isBlank()) words else "$text\n\n$words")
}
