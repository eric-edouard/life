package com.ericedouard.life.messaging

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.DictationMicKey
import com.ericedouard.life.dictation.DictationStatusBar
import com.ericedouard.life.dictation.applyLandedText
import com.ericedouard.life.dictation.bindFieldDictation
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LandingTextField
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.dashedOutline
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rememberLandedWords
import com.ericedouard.life.ui.small

/** What a chat's composer does to the draft waiting there: his own words in it (pencil), or Life's change (sparkle). */
internal enum class DraftEditKind(val icon: Int, val keyLabel: String, val placeholder: String) {
    ByHand(R.drawable.ic_tick, "Save draft", ""),
    ByWords(R.drawable.ic_sparkle, "Change draft", "What should Life change?"),
}

/**
 * A chat's composer while he changes a draft: dashed as the draft is, with a tick or a sparkle where Send stands. It has no
 * way to send: its words go to `onGo` alone, which changes the draft's card, and what he says here lands here alone
 * (`isPinnedTarget`).
 */
@Composable
internal fun DraftEditorField(
    kind: DraftEditKind,
    label: String,
    words: String,
    onWordsChange: (String) -> Unit,
    canGo: Boolean,
    onGo: () -> Unit,
    onClose: () -> Unit,
    dictationHost: DictationHost?,
    dictationTarget: String,
    /** Quick changes, one tap each. */
    edits: List<String> = emptyList(),
    onQuickEdit: (String) -> Unit = {},
    note: String? = null,
) {
    val brand = Brand.current
    val focus = remember { FocusRequester() }
    LaunchedEffect(dictationTarget) { runCatching { focus.requestFocus() } }
    val landedWords = rememberLandedWords(words)
    val fadesWords = !isReducedMotion
    val dictation = bindFieldDictation(dictationHost, dictationTarget) { run, landed, target ->
        applyLandedText(
            run, landed, target, words, onApply = onWordsChange,
            onInserted = { range, text -> landedWords.land(range, text, fadesWords) },
        )
    }
    val shape = RoundedCornerShape(24.dp)
    if (edits.isNotEmpty()) Row(
        Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        edits.forEach { chip -> Pill(chip, primary = false) { onQuickEdit(chip) } }
    }
    Column(Modifier.fillMaxWidth().background(brand.card, shape).dashedOutline(brand.muted, shape).padding(6.dp)) {
        Row(Modifier.fillMaxWidth().padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            BasicText(label, Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }, style = small(brand.muted))
            IconButton(onClick = onClose, modifier = Modifier.size(48.dp)) {
                Icon(painterResource(R.drawable.ic_close), "Stop editing", Modifier.size(16.dp), tint = brand.muted)
            }
        }
        if (dictationHost != null && dictation.isOwnerActive) DictationStatusBar(dictationHost.dictation)
        Row(
            Modifier.fillMaxWidth().padding(start = 10.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(Modifier.weight(1f).padding(vertical = 8.dp)) {
                if (words.isEmpty()) BasicText(kind.placeholder, style = body(brand.muted))
                LandingTextField(
                    words,
                    onTextChange = onWordsChange,
                    landedWords,
                    maxLines = 5,
                    keyboardOptions = if (kind == DraftEditKind.ByWords) KeyboardOptions(imeAction = ImeAction.Done) else KeyboardOptions.Default,
                    keyboardActions = KeyboardActions(onDone = { if (canGo) onGo() }),
                    fieldModifier = Modifier.focusRequester(focus).then(dictation.modifier),
                )
            }
            if (dictationHost != null && dictation.isOwnerActive) DictationMicKey(dictationHost.dictation)
            // Send's size and place.
            Icon(
                painterResource(kind.icon), kind.keyLabel,
                Modifier.clip(CircleShape).background(if (canGo) brand.ink else brand.tint)
                    .clickable(enabled = canGo, role = Role.Button, onClick = onGo).padding(10.dp).size(18.dp),
                tint = if (canGo) brand.page else brand.muted,
            )
        }
        note?.let { BasicText(it, Modifier.padding(start = 10.dp, top = 4.dp, bottom = 4.dp), style = small(brand.muted)) }
    }
}

/** "Message Nora": his words go to them, a draft waiting or not. A number or a group is said whole. */
internal fun composerPrompt(name: String?, isGroup: Boolean, isLargeText: Boolean): String {
    val whole = name.orEmpty().trim()
    val short = if (!isGroup && whole.firstOrNull()?.isLetter() == true) whole.substringBefore(' ') else whole
    return if (short.isEmpty() || isLargeText) "Message" else "Message $short"
}
