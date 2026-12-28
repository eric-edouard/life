package com.ericedouard.life.thread

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch

/**
 * Builds a pairing-locked `SavedLineRemoval` (row A260): every preview and confirm call checks that the active
 * pairing still matches `originPairingId`, preventing cross-pairing deletions after re-pairing.
 */
internal fun createSavedLineRemoval(
    apiProvider: () -> LifeAPI?,
    originPairingId: String?,
    lineRef: String,
    said: String,
    call: suspend (LifeAPI, String, String, String?) -> SavedLineAnswer = { api, ref, words, confirm ->
        api.removeSavedLine(ref, said = words, confirm = confirm)
    },
): SavedLineRemoval = SavedLineRemoval { confirm ->
    val active = apiProvider()?.takeIf { originPairingId != null && it.pairingId == originPairingId }
        ?: throw LifeError.NotPaired
    val answer = call(active, lineRef, said, confirm)
    if (apiProvider()?.pairingId != originPairingId) throw LifeError.NotPaired
    answer
}

/**
 * Words the owner asked Life to remember, opened from the reply receipt that saved them (`SavedWordsSheet.swift`,
 * row A260). When `ref` is a `msg:told-life|…` ref, offers Remove via `delete_from_memory` (preview digest first,
 * then confirmation, then removal).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SavedWordsSheet(
    words: String,
    ref: String?,
    api: () -> LifeAPI?,
    isOutOfReach: Boolean,
    onDismiss: () -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var stateTick by remember { mutableIntStateOf(0) }
    var confirmPreview by remember { mutableStateOf<SavedLinePreview?>(null) }

    val originPairingId = remember(ref) { api()?.pairingId }
    val removal = remember(ref, originPairingId) {
        ref?.let { lineRef ->
            createSavedLineRemoval(api, originPairingId, lineRef, "Remove")
        }
    }

    LaunchedEffect(removal) {
        removal?.read()
        stateTick += 1
    }

    // Touch stateTick so Compose recomposes when the plain Kotlin state machine advances.
    val tick = stateTick

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = brand.page) {
        Column(
            Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            BasicText("Saved to memory", style = heading(brand.ink))
            if (tick >= 0 && removal?.phase == SavedLineRemoval.Phase.AlreadyRemoved) {
                BasicText(LifeError.ALREADY_REMOVED, style = body(brand.ink))
            } else if (tick >= 0 && removal != null && removal.todosLeft > 0) {
                BasicText(SavedLineAnswer.leftWords(removal.todosLeft), style = body(brand.ink))
            }
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                BasicText("In your words", style = small(brand.muted))
                SelectionContainer {
                    BasicText(words, style = body(brand.ink))
                }
            }
            removal?.failure?.let { why ->
                QuietNote(why)
            }
            if (removal != null && removal.phase != SavedLineRemoval.Phase.AlreadyRemoved && removal.todosLeft == 0) {
                val enabled = !removal.isBusy && !isOutOfReach
                Pill(
                    text = if (removal.isBusy) "Removing…" else "Remove",
                    primary = false,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    if (!enabled) return@Pill
                    scope.launch {
                        removal.read()
                        stateTick += 1
                        if (removal.phase == SavedLineRemoval.Phase.Open) {
                            confirmPreview = removal.preview
                        }
                    }
                }
            }
        }
    }

    confirmPreview?.let { shown ->
        AlertDialog(
            onDismissRequest = { confirmPreview = null },
            title = { Text(SavedLinePreview.TITLE) },
            text = { Text(shown.message) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmPreview = null
                        val active = removal ?: return@TextButton
                        scope.launch {
                            val changed = active.remove(shown)
                            stateTick += 1
                            when {
                                // To-dos that may still be on his list: the sheet stays to say so.
                                active.phase == SavedLineRemoval.Phase.Removed -> if (active.todosLeft == 0) onDismiss()
                                changed -> confirmPreview = active.preview
                            }
                        }
                    },
                ) { Text("Remove", color = brand.flag) }
            },
            dismissButton = {
                TextButton(onClick = { confirmPreview = null }) { Text("Cancel") }
            },
        )
    }
}
