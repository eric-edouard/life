package com.ericedouard.life.thread

import androidx.compose.foundation.text.input.TextFieldState
import com.ericedouard.life.answers.DraftEditStore

/** The field of each card answer, hidden ones too: dictated words land in them while he looks elsewhere. */
class AnswerFields {
    private val fields = mutableMapOf<String, TextFieldState>()

    fun of(target: String, edits: DraftEditStore): TextFieldState =
        fields.getOrPut(target) { TextFieldState(edits.answerWords(target)) }

    fun drop(isGone: (String) -> Boolean) {
        fields.keys.removeAll(isGone)
    }
}
