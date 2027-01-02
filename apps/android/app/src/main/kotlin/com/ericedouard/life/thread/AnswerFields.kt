package com.ericedouard.life.thread

import androidx.compose.foundation.text.input.TextFieldState
import com.ericedouard.life.answers.DraftEditStore

/** The field of each card answer, hidden ones too: dictated words land in them while he looks elsewhere. */
class AnswerFields {
    private val fields = mutableMapOf<String, TextFieldState>()

    fun of(target: String, edits: DraftEditStore): TextFieldState =
        edits.currentAnswerTarget(target).let { now -> fields.getOrPut(now) { TextFieldState(edits.answerWords(now)) } }

    fun drop(isGone: (String) -> Boolean) {
        fields.keys.removeAll(isGone)
    }

    /** The field itself moves, as it holds what landed while it was hidden. */
    fun move(from: String, to: String) {
        fields.keys.filter { it.startsWith(from) }.forEach { key ->
            fields.remove(key)?.let { fields[to + key.removePrefix(from)] = it }
        }
    }
}
