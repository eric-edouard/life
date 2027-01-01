package com.ericedouard.life.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.answers.DraftEdit
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.DictationMicKey
import com.ericedouard.life.dictation.DictationStatusBar
import com.ericedouard.life.dictation.LiveWords
import com.ericedouard.life.dictation.applyLandedText
import com.ericedouard.life.dictation.bindFieldDictation
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LandingTextField
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rememberLandedWords
import com.ericedouard.life.ui.small

/**
 * ONE shared inline hand-edit bar for drafts reused across card, matter, and chat (`DraftView` / `AskField`, A155 & A161).
 * Tap a bubble to switch into it; ✕ undoes only the active bubble; ✓ saves changed bubbles without sending.
 */
@Composable
fun HandEditDraftBar(
    edit: DraftEdit,
    words: String,
    canDone: Boolean,
    isOutOfReach: Boolean,
    onWordsChange: (String) -> Unit,
    onCancelBubble: () -> Unit,
    onDone: () -> Unit,
    modifier: Modifier = Modifier,
    dictationHost: DictationHost? = null,
    dictationTarget: String? = null,
) {
    val brand = Brand.current
    val focus = remember { FocusRequester() }
    LaunchedEffect(edit.ref, edit.bubble) {
        runCatching { focus.requestFocus() }.getOrNull()
    }
    val canSave = canDone && !isOutOfReach
    val landedWords = rememberLandedWords(words)
    val fadesWords = !isReducedMotion
    val fieldDictation = bindFieldDictation(dictationHost, dictationTarget) { dictation, landed, target ->
        applyLandedText(
            dictation, landed, target, words, onApply = onWordsChange,
            onInserted = { range, text -> landedWords.land(range, text, fadesWords && dictation.state.value.heardSoFar == null) },
        )
    }
    val isOwnerActive = fieldDictation.isOwnerActive
    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(brand.card)
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val label = if (edit.bubbleCount > 1) {
            "Editing message ${edit.bubble + 1} of ${edit.bubbleCount}"
        } else {
            "Editing draft"
        }
        BasicText(label, style = small(brand.muted))
        if (dictationHost != null && isOwnerActive) {
            DictationStatusBar(dictationHost.dictation)
        }
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            Box(
                Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(12.dp))
                    .background(brand.tint)
                    .padding(horizontal = 12.dp, vertical = 10.dp),
            ) {
                val live = fieldDictation.liveWords
                LandingTextField(
                    words,
                    onTextChange = onWordsChange,
                    landedWords,
                    modifier = Modifier.alpha(if (live == null) 1f else 0f),
                    fieldModifier = Modifier.focusRequester(focus).then(fieldDictation.modifier),
                )
                if (live != null) LiveWords(words, live, maxLines = 8)
            }
            if (dictationHost != null && isOwnerActive) {
                DictationMicKey(dictationHost.dictation)
            }
            IconButton(
                onClick = onCancelBubble,
                modifier = Modifier.size(40.dp).clip(CircleShape).background(brand.tint),
            ) {
                Icon(
                    painterResource(R.drawable.ic_close),
                    contentDescription = "Undo this message",
                    modifier = Modifier.size(18.dp),
                    tint = brand.ink,
                )
            }
            IconButton(
                onClick = onDone,
                enabled = canSave,
                modifier = Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(brand.ink)
                    .alpha(if (canSave) 1f else 0.4f),
            ) {
                Icon(
                    painterResource(R.drawable.ic_tick),
                    contentDescription = "Save draft",
                    modifier = Modifier.size(18.dp),
                    tint = brand.page,
                )
            }
        }
        if (isOutOfReach) {
            BasicText("Saving needs your computer.", style = small(brand.muted))
        }
    }
}
