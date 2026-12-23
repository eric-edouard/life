package com.ericedouard.life.thread

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small

/** Ask Life, the one field under the thread, Inbox and a card: his words, sent with the button or not at all. On a card
 * it says what it speaks about; `sent` runs as his words leave. Its words are kept while he looks elsewhere, and until Life is free to take them. */
@Composable
fun AskField(app: App, from: AskedFrom, prompt: String = "Ask Life", sent: () -> Unit = {}) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val subject = from.open.orEmpty()
    val draft = app.draft(subject)
    val words = draft.text
    val isFree = app.thread.asking.let { it == null || it.failure != null }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)) {
        from.title?.let { BasicText("About $it", Modifier.padding(start = 18.dp, bottom = 6.dp), style = small(brand.muted), maxLines = 1) }
        Row(
            Modifier.fillMaxWidth().background(brand.tint, RoundedCornerShape(Brand.panel)).padding(start = 18.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.weight(1f).padding(vertical = 14.dp)) {
                if (words.isEmpty()) BasicText(prompt, style = body(brand.muted))
                BasicTextField(
                    draft, Modifier.fillMaxWidth().semantics { contentDescription = prompt },
                    textStyle = body(brand.ink), lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 6), cursorBrush = SolidColor(brand.ink),
                )
            }
            if (words.isNotBlank() && isFree) {
                Pill("Send", primary = true) {
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    app.thread.ask(words.trim().toString(), from)
                    draft.clearText()
                    sent()
                }
            }
        }
    }
}
