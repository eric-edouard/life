package com.ericedouard.life.search

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.dictation.*
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.thread.composerInsets
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rememberLandedWords
import com.ericedouard.life.ui.shows

@Composable
internal fun SearchField(search: SearchStore, host: DictationHost, pages: TabbedPages, tab: Tab) {
    val field = if (tab == Tab.Search) search.field else search.chats
    val isLife = tab == Tab.Search
    val prompt = if (isLife) "Search your life" else "Search your chats"
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val target = if (isLife) "composer:search" else "composer:chats"
    val owner = remember(target) { ComposerOwner.Naming(target) }
    val active = pages.top.tab == tab && pages.top.page == null
    DisposableEffect(active, owner) {
        if (active) host.focus(owner, target, target)
        onDispose { if (active) host.leave(owner) }
    }
    val state by host.dictation.state.collectAsState()
    val landedWords = rememberLandedWords(field.text.toString(), isOneLine = true)
    val fadesWords = !isReducedMotion
    LaunchedEffect(state.landed?.id, active) {
        if (active) state.landed?.let { landed ->
            consumeDictationLanded(
                host.dictation, landed, field, target,
                onInserted = { landedWords.land(it, field.text.toString(), fadesWords) },
            )
        }
    }
    LaunchedEffect(search.wantsFocus, active) {
        if (active && isLife && search.wantsFocus) {
            focus.requestFocus()
            keyboard?.show()
            search.wantsFocus = false
        }
    }
    val brand = Brand.current
    Column(Modifier.composerInsets().background(brand.tint, RoundedCornerShape(Brand.panel))) {
        if (active) DictationStatusBar(host.dictation)
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
            Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                Icon(painterResource(R.drawable.ic_search), null, Modifier.size(20.dp), tint = brand.muted)
            }
            Box(Modifier.weight(1f).padding(vertical = 14.dp)) {
                if (field.text.isEmpty()) BasicText(prompt, style = body(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                BasicTextField(
                    field, Modifier.fillMaxWidth().shows(landedWords).focusRequester(focus).semantics { contentDescription = prompt },
                    onTextLayout = { landedWords.layout = it }, scrollState = landedWords.scroll,
                    lineLimits = TextFieldLineLimits.SingleLine, textStyle = body(brand.ink), cursorBrush = SolidColor(brand.ink),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    onKeyboardAction = {
                        if (isLife) search.note()
                        manager.clearFocus()
                    },
                )
            }
            if (field.text.isNotEmpty()) IconButton({ field.clearText() }) {
                Icon(painterResource(R.drawable.ic_close), "Clear search", tint = brand.muted)
            }
            // A page beside it on a wide screen holds the microphone's words: none starts here for that field.
            if (active) DictationMicKey(host.dictation) else Spacer(Modifier.size(48.dp))
        }
    }
}
