package com.ericedouard.life.thread

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.cards.RequestCard
import com.ericedouard.life.cards.RequestMediaPagerPage
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small

/** Calm header drawn once over a standalone request or the first item of a grouped contiguous run (`#5466`). */
@Composable
internal fun ThreadRequestGroupHeader(header: ThreadRequestVolume.Header) {
    val label = when (header) {
        ThreadRequestVolume.Header.Omitted -> return
        ThreadRequestVolume.Header.Individual -> "From Life"
        is ThreadRequestVolume.Header.SharedLead ->
            if (header.label.isNullOrBlank()) "From Life" else "From Life · ${header.label}"
    }
    BasicText(
        text = label,
        style = small(Brand.current.muted),
        modifier = Modifier.padding(bottom = 4.dp),
    )
}

/**
 * Inline or compact expandable thread row for safe drafts and everyday non-draft decisions (`#5466`, `#5489`).
 * Reuses [RequestCard] directly so send checks, proof gates, and confirmation rules stay single-sourced.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun GroupedThreadRequestRow(
    app: App,
    ask: RequestThreadItem,
    presentation: ThreadRequestPresentation,
    plannedMode: ThreadRequestVolume.Mode,
    isBusy: Boolean,
    laterEffect: String?,
    onDismiss: (() -> Unit)?,
) {
    val card = ask.card ?: return
    val context = LocalContext.current
    val clock = hisClock()
    val brand = Brand.current
    var rowState by remember(ask.ref) { mutableStateOf(ThreadRequestRowState()) }
    var hasLocalState by remember(ask.ref, card.cardVersion) { mutableStateOf(false) }
    var menuOpen by remember(ask.ref) { mutableStateOf(false) }

    LaunchedEffect(card.cardVersion) {
        rowState = rowState.onCardVersionChanged()
    }
    LaunchedEffect(plannedMode, isBusy, hasLocalState) {
        rowState = rowState.syncLocalPin(plannedMode, isBusy, hasLocalState)
    }

    val isExpanded = rowState.isExpanded(plannedMode, isBusy, hasLocalState)
    val showsCompactHeader = rowState.showsCompactHeader(plannedMode, isBusy, hasLocalState)
    val defaultGate = when (presentation) {
        is ThreadRequestPresentation.InlineDraft -> presentation.needsExpansionBeforeApproval
        is ThreadRequestPresentation.InlineAction -> presentation.needsExpansionBeforeApproval
        ThreadRequestPresentation.Row -> false
    }
    val requiresExpandGate = rowState.requiresExpandGate(plannedMode, defaultGate)
    val title = when (presentation) {
        is ThreadRequestPresentation.InlineDraft -> presentation.title.ifEmpty { card.title.ifEmpty { ask.ref } }
        is ThreadRequestPresentation.InlineAction -> presentation.title.ifEmpty { card.title.ifEmpty { ask.ref } }
        ThreadRequestPresentation.Row -> ask.title ?: ask.question ?: ask.ref
    }
    val deadline = card.deadline
    val subtitle = when {
        deadline != null -> "Due ${clock.deadline(deadline)}"
        presentation is ThreadRequestPresentation.InlineDraft ->
            presentation.reason ?: "To ${presentation.recipientName} on ${presentation.channelName}"
        presentation is ThreadRequestPresentation.InlineAction ->
            presentation.question ?: presentation.context ?: card.matter?.name
        else -> card.matter?.name
    }
    val preview = when (presentation) {
        is ThreadRequestPresentation.InlineDraft -> presentation.collapsedPreview
        is ThreadRequestPresentation.InlineAction -> presentation.collapsedPreview
        ThreadRequestPresentation.Row -> ""
    }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (showsCompactHeader) {
            Box {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .clip(RoundedCornerShape(Brand.block))
                        .background(brand.card)
                        .combinedClickable(
                            role = Role.Button,
                            onClickLabel = if (isExpanded) "Collapse" else "Expand",
                            onClick = {
                                rowState = rowState.toggleCompact(plannedMode, isBusy, hasLocalState)
                            },
                            onLongClick = { menuOpen = true },
                        )
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        BasicText(title, style = heading(brand.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (!subtitle.isNullOrBlank()) {
                            BasicText(subtitle, style = small(brand.muted), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    BasicText(if (isExpanded) "Hide" else "Open", style = small(brand.muted))
                }
                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    if (onDismiss != null) {
                        DropdownMenuItem(
                            text = { Text("Hide from thread") },
                            onClick = {
                                menuOpen = false
                                onDismiss()
                            },
                        )
                    }
                    if (laterEffect != null) {
                        DropdownMenuItem(
                            text = {
                                Column {
                                    Text("Later")
                                    BasicText(laterEffect, style = small(brand.muted))
                                }
                            },
                            onClick = {
                                menuOpen = false
                                app.thread.answers.tell(AnswerRequest.later(ask.ref))
                            },
                        )
                    }
                    DropdownMenuItem(
                        text = { Text("Copy title") },
                        onClick = {
                            menuOpen = false
                            context.getSystemService(ClipboardManager::class.java)
                                ?.setPrimaryClip(ClipData.newPlainText("Title", title))
                            app.toasts.say("Copied")
                        },
                    )
                }
            }
        }

        if (isExpanded) {
            if (requiresExpandGate) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Brand.block))
                        .background(brand.card)
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    BasicText(title, style = heading(brand.ink))
                    if (preview.isNotBlank()) {
                        BasicText(preview, style = body(brand.ink), maxLines = 4, overflow = TextOverflow.Ellipsis)
                    } else {
                        QuietNote("Long content collapsed until opened.")
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Pill(
                            text = if (presentation is ThreadRequestPresentation.InlineDraft) "Show full draft" else "Show details",
                            primary = false,
                        ) { rowState = rowState.expandFullContent() }
                        if (onDismiss != null && !showsCompactHeader) {
                            Pill("Hide", primary = false, onClick = onDismiss)
                        }
                    }
                }
            } else {
                RequestCard(
                    ask = ask,
                    answers = app.store.answers,
                    cardNow = { app.thread.page.cardToAnswer(ask.ref) },
                    check = { app.check(ask.ref) },
                    discard = { option -> app.discard(option, card) },
                    signIns = app.store.signIns,
                    refresh = app::refresh,
                    everyone = app.people.directory.orEmpty(),
                    onLoadPeople = { app.people.loadDirectory() },
                    contextContent = { ctx -> AnswerParts(app, AnswerPart.of(ctx), say = null) },
                    visualContent = { visual -> AnswerParts(app, listOf(AnswerPart.Block(visual)), say = null) },
                    api = app.store::api,
                    onOpenMedia = { items, idx -> app.pages.open(RequestMediaPagerPage(items, idx)) },
                    adminRuns = app.store.adminRuns,
                    onLocalActivityChanged = { active -> hasLocalState = active },
                )
                if (onDismiss != null && !showsCompactHeader && !isBusy) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        Pill("Hide", primary = false, onClick = onDismiss)
                    }
                }
            }
        }
    }
}
