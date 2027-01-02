package com.ericedouard.life.screen

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.browserturn.BrowserTurnDialog
import com.ericedouard.life.browserturn.BrowserTurnFlow
import com.ericedouard.life.browserturn.BrowserTurnSelect
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch

/** The page's own list (`<select>`), as the phone draws one: titled, the chosen one ticked, and one tap chooses and shuts
 * it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BrowserTurnList(list: BrowserTurnSelect, act: ((BrowserTurnFlow) -> BrowserTurnFlow) -> Unit) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var query by remember { mutableStateOf("") }
    val rows = rememberLazyListState(initialFirstVisibleItemIndex = (list.options.indexOfFirst { it.isSelected } - 2).coerceAtLeast(0))
    ModalBottomSheet(
        onDismissRequest = { act(BrowserTurnFlow::putInputAway) },
        sheetState = sheet,
        containerColor = brand.page,
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp).padding(bottom = 16.dp), Arrangement.spacedBy(12.dp)) {
            BasicText(list.label.ifEmpty { "Choose" }, Modifier.semantics { heading() }, style = heading(brand.ink))
            if (list.options.size > SEARCH_FROM) {
                BrowserTurnWords(query, { query = it }, "Search")
            }
            val found = list.options.filter { it.label.contains(query.trim(), ignoreCase = true) }
            LazyColumn(state = rows) {
                items(found, key = { it.index }) { option ->
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                            .selectable(option.isSelected, enabled = !option.isDisabled, role = Role.RadioButton) {
                                scope.launch { sheet.hide() }.invokeOnCompletion { act { it.select(option.index) } }
                            },
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        BasicText(
                            option.label,
                            Modifier.weight(1f).padding(vertical = 8.dp),
                            style = body(if (option.isDisabled) brand.muted else brand.ink)
                                .copy(fontWeight = if (option.isSelected) FontWeight.SemiBold else FontWeight.Normal),
                        )
                        if (option.isSelected) {
                            Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(18.dp), tint = brand.ink)
                        }
                    }
                }
            }
        }
    }
}

/** The page asks something before it goes on (`alert`, `confirm`, `prompt`, leaving it): its words, and his answer. */
@Composable
internal fun BrowserTurnDialogPanel(
    dialog: BrowserTurnDialog, site: String, act: ((BrowserTurnFlow) -> BrowserTurnFlow) -> Unit,
) {
    val brand = Brand.current
    val isPrompt = dialog.type == "prompt"
    val isLeaving = dialog.type == "beforeunload"
    var words by remember(dialog) { mutableStateOf(dialog.defaultPrompt.orEmpty()) }
    Box(
        // Nothing under it is his to tap until he answers.
        Modifier.fillMaxSize().background(brand.page.copy(alpha = 0.55f)).pointerInput(Unit) { detectTapGestures { } }.imePadding(),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier
                .padding(16.dp)
                .widthIn(max = WIDEST)
                .fillMaxWidth()
                .clip(RoundedCornerShape(Brand.panel))
                .background(brand.card)
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            BasicText(site, style = small(brand.muted))
            BasicText(
                if (isLeaving) "Leave this page?" else dialog.message,
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                style = body(brand.ink),
            )
            if (isPrompt) BrowserTurnWords(words, { words = it }, "")
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (dialog.type != "alert") {
                    Pill(if (isLeaving) "Stay" else "Cancel", primary = false, Modifier.weight(1f)) { act { it.dialog(false) } }
                }
                Pill(if (isLeaving) "Leave" else "OK", primary = true, Modifier.weight(1f)) {
                    act { it.dialog(true, words.takeIf { isPrompt }) }
                }
            }
        }
    }
}

@Composable
private fun BrowserTurnWords(words: String, onChange: (String) -> Unit, hint: String) {
    val brand = Brand.current
    BasicTextField(
        value = words,
        onValueChange = onChange,
        modifier = Modifier.fillMaxWidth().semantics { if (hint.isNotEmpty()) contentDescription = hint },
        singleLine = true,
        textStyle = body(brand.ink),
        cursorBrush = SolidColor(brand.ink),
        decorationBox = { field ->
            Box(
                Modifier
                    .clip(RoundedCornerShape(Brand.control))
                    .background(brand.tint)
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .padding(horizontal = 14.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (words.isEmpty()) BasicText(hint, style = body(brand.muted))
                field()
            }
        },
    )
}

private const val SEARCH_FROM = 12
