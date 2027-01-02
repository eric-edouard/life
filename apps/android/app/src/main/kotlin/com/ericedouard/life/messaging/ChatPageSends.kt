package com.ericedouard.life.messaging

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.DraftBarState
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.DraftDestination
import com.ericedouard.life.answers.DraftEdit
import com.ericedouard.life.answers.MacSilence
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.UnsureSend
import com.ericedouard.life.answers.canHandEdit
import com.ericedouard.life.answers.draftChangedLine
import com.ericedouard.life.answers.draftNote
import com.ericedouard.life.answers.isProofBlocked
import com.ericedouard.life.answers.unavailableProofReason
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.cards.DraftAside
import com.ericedouard.life.cards.DraftBlock
import com.ericedouard.life.cards.FadedDraft
import com.ericedouard.life.cards.OptionButton
import com.ericedouard.life.cards.OwnInPlace
import com.ericedouard.life.cards.RequestMediaGallery
import com.ericedouard.life.cards.RequestMediaGalleryView
import com.ericedouard.life.cards.RequestMediaLoadState
import com.ericedouard.life.cards.RequestMediaPagerPage
import com.ericedouard.life.cards.RequestReviewFilesView
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.settings.ComputerStepSheet
import com.ericedouard.life.settings.phone.AUTOMATION_STEP
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.PluginAnnotationPills
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.dashedOutline
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.keepsRoomOnly
import com.ericedouard.life.ui.small
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Foot of a chat page (`ChatPageSends.swift`):
 * - Outgoing typed-send stand-ins (dimmed while held/going, solid once sent, honest on failure).
 * - Life's open drafts, active draft stand-ins, and the "Draft a reply" writing bubble, reusing `DraftBlock`,
 *   `DraftBarState`, `DraftAnswers`, and `Discards`.
 */
@Composable
internal fun ChatPageSends(
    app: App,
    model: ChatPageModel,
    openDrafts: List<ChatPageDraft>,
    writing: DraftReply.Writing?,
    answerStates: Map<String, ActionState>,
    unsureSends: Map<String, UnsureSend> = emptyMap(),
    onStopAsk: () -> Unit,
    onTapAnnotation: ((PluginAnnotation) -> Unit)? = null,
    /** How much of the room kept for a draft he sent over still stands (`DraftRoom`). */
    roomShare: () -> Float = { 0f },
    modifier: Modifier = Modifier,
) {
    val activeTarget = model.effectiveTarget
    val sends = app.chats.sends(activeTarget)
    val haptics = LocalHapticFeedback.current
    val slots = draftFootSlots(openDrafts, sends, writing)
    val brand = Brand.current
    // The app that refused a send, while the computer's Automation settings are asked for over the page.
    var allowing by remember(activeTarget) { mutableStateOf<AnswerResult.AutomationTarget?>(null) }
    allowing?.let { target -> ComputerStepSheet(app, AUTOMATION_STEP, automationTarget = target) { allowing = null } }
    val clock = hisClock()
    val list = app.chats.list.newest
    val isLifeOutOfReach = app.thread.outOfReachSince != null
    val sendsFromHere = list?.sendsFromHere
    val chat = model.chat
    val tappedByRef = remember(activeTarget) { mutableStateMapOf<String, String>() }

    // Only what goes last tells how far it is, as only his newest message will.
    val lastStanding = if (slots.none { it.active != null }) sends.standing.lastOrNull() else null

    val translateInto = list?.translateInto ?: "en"
    // What stands here brings its own room over it, as a message does.
    DraftRoom(sends.draftRoom, roomShare, modifier.fillMaxWidth(), his = {
        /** The messages the page does not show yet, exactly as they will stand, by the bubble each belongs to; `label`: what TalkBack says of each. */
        @Composable fun Pending(sent: List<Pair<Int, ChatMessage>>, before: ChatMessage?, isPending: (Int) -> Boolean, label: (Int, ChatMessage) -> String) {
            val rows = pendingRows(sent.map { it.second }, before ?: model.messages.lastOrNull(), clock.zone)
            // No line is told while newer messages are still to read.
            if (before != null || !model.hasLater) rows.firstOrNull()?.let { lineOver(it, LocalDate.now(clock.zone), clock) }?.let { ChatLine(it) }
            rows.forEachIndexed { index, row ->
                val bubble = sent[index].first
                Column(Modifier.alpha(if (isPending(bubble)) 0.6f else 1f).clearAndSetSemantics { contentDescription = label(bubble, row.message) }) {
                    MessageView(
                        row, isGroup = false, delivery = null, time = "", isFlashed = false, app.chats.pictures,
                        jump = {}, openVersions = {}, canHide = false, hide = null, media = app.chats.media,
                        formatting = chat?.takesFor(row.message.chat)?.formatting.orEmpty(),
                    )
                }
            }
        }

        // Outgoing typed sends
        for (one in sends.standing) {
            val card = one.card
            val isPending = one.phase == ChatSends.Phase.Held || one.phase == ChatSends.Phase.Going
            val appName = chat?.openFor(card.chat.description)?.label?.removePrefix("Open in ")
            val confirmed = outgoingConfirmedCount(one.phase, card.words.size)
            val quoted = card.draft.onMessage?.let { MessageRef(card.draft.channel, it).description }
            val quote = remember(quoted, model.messages) { model.messages.firstOrNull { it.id == quoted }?.let(::quoteOf) }
            Pending(
                sends.left(one).map { part ->
                    val file = part.file?.let { it.asPending(app.chats.media.cachedThumb(it.upload)?.run { width to height }) }
                    val rawTranslation = card.draft.translations?.getOrNull(part.bubble)
                        ?: card.draft.translation.takeIf { part.bubble == 0 }
                    val translation = rawTranslation?.trim()?.takeIf { it.isNotEmpty() && it != part.words }
                        ?.let { ChatMessage.Translation(into = translateInto, text = it) }
                    part.bubble to pendingMessage(card.chat.description, one.sentAtMs, part.words, part.id, listOfNotNull(file), quote.takeIf { part.id == 0 }, translation)
                },
                sends.sentBefore(one.id), isPending = { isPending && it >= confirmed },
                label = { bubble, message ->
                    outgoingBubbleDescription(message.text.ifEmpty { message.files.first().name.orEmpty() }, bubble, one.phase, card.draft.channel, appName)
                },
            )
            when (val phase = one.phase) {
                ChatSends.Phase.Held, ChatSends.Phase.Going -> if (one === lastStanding) MessageCaption("Sending…")
                ChatSends.Phase.Sent -> {
                    androidx.compose.runtime.LaunchedEffect(one.id) {
                        app.store.uiFailures.clear("chat_send")
                    }
                    if (one === lastStanding) MessageCaption("Sent")
                }
                is ChatSends.Phase.Ended -> {
                    val channelNetworks = app.chats.networksForReach(activeTarget, one.card.draft.channel).orEmpty()
                    val canSendOnChannel = MessagingReach.canSend(isLifeOutOfReach, sendsFromHere, channelNetworks, one.card.draft.channel)
                    val end = outgoingEndDisplay(
                        failure = phase.failure,
                        channel = one.card.draft.channel,
                        appName = appName,
                        canSendOnChannel = canSendOnChannel,
                    )
                    val target = end.automationTarget
                    if (target == null) BasicText(end.text, Modifier.padding(vertical = 3.dp), style = small(brand.flag))
                    else WayOutLine(end.text, isTrouble = true, TextAlign.End, label = "Allow") { allowing = target }
                    if (!end.isMayHaveGone) {
                        androidx.compose.runtime.LaunchedEffect(one.id) {
                            app.store.reportUiFailure("chat_send", "shown")
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Pill("Delete", primary = false) { sends.delete(one.id) }
                            if (end.showRetry && !sends.isGoing) {
                                Pill("Try again", primary = false) {
                                    app.store.reportUiFailure("chat_send", "retry")
                                    app.store.scope.launch { sends.tryAgain(one.id, over = DraftReply.replacedBy(one.card, openDrafts)) }
                                }
                            }
                        }
                    }
                }
            }
        }

    }) {
        // Life's drafts and the writing bubble
        var before = sends.sentBefore(null)
        for (slot in slots) {
            key(slot.id) {
                slot.active?.let { sent ->
                    if (sends.isAllLanded(sent) && sent.originalRef !in sends.answeringDrafts) {
                        LaunchedEffect(sent.originalRef) {
                            delay(ChatSends.ROW_RESTS_MILLIS)
                            sends.settle(sent.originalRef)
                        }
                    }
                }
                if (slot.draft == null && slot.writing != null) {
                    WritingDraftBubble(slot.writing.step, onStopAsk)
                } else if (slot.draft != null) {
                    val draft = slot.draft
                    val ref = draft.requestForOwner
                    val actionRef = slot.active?.activeRef ?: ref
                    val action = answerStates[actionRef] ?: ActionState.Idle
                    val answers = DraftAnswers(draft.options, draft.askAgainAt, isDebt = draft.isPayment)
                    val isSavingEdit = app.draftEdits.isSavingEdit(ref, draft.cardVersion)
                    val isUnsure = isDraftUnsure(draft, action, actionRef, unsureSends)
                    val tapped = tappedByRef[ref]?.takeIf {
                        !isSavingEdit && app.store.answers.answerGiven(actionRef)?.edit == null &&
                            (action != ActionState.Idle || ref in sends.answeringDrafts)
                    }
                    val barState = chatDraftBarState(slot, action, tapped, answers.send?.id, sends, isUnsure = isUnsure)
                    val delivery = when {
                        isUnsure -> DraftDelivery.MayHaveGone()
                        slot.active != null || (tapped != null && tapped == answers.send?.id) -> DraftDelivery.of(action)
                        else -> DraftDelivery.NotSent
                    }
                    val stored = draft.draft
                    if (stored != null) {
                        val pairingId = app.store.api()?.pairingId
                        var failedReviewFileIDs by remember(ref, draft.cardVersion, pairingId) { mutableStateOf(emptySet<String>()) }
                        var loadedReviewFileIDs by remember(ref, draft.cardVersion, pairingId) { mutableStateOf(emptySet<String>()) }
                        var reviewReloadAttempt by remember(ref) { mutableStateOf(0) }
                        val activeLoadedReviewIDs: Set<String>? = if (draft.reviewFiles.isEmpty()) emptySet() else loadedReviewFileIDs
                        val draftChannel = if (stored.isMail) null else stored.channel
                        val draftNetworks = app.chats.networksForReach(activeTarget, draftChannel)
                        val asked = app.thread.knownPage?.card(ref) ?: app.matters.askOnAMatter(ref)
                        val whyNotSend = draft.whyNotSend(
                            DRAWN_DRAFT_FIELDS,
                            isLifeOutOfReach,
                            sendsFromHere,
                            draftNetworks,
                            failedReviewFileIDs,
                            activeLoadedReviewIDs,
                            outOfReachReason = app.thread.outOfReachReason,
                            isWhoAsked = asked.asksWho,
                        )
                        // The composer's own notice offers Pair again; whatever else holds this draft is said first.
                        val held = app.heldSendNow(draftChannel, draftNetworks)?.takeIf {
                            it.blocker == SendBlocker.SIGNED_OUT && draft.whyNotSend(
                                DRAWN_DRAFT_FIELDS, isLifeOutOfReach, sendsFromHere = true, networks = null,
                                failedReviewFileIDs, activeLoadedReviewIDs, isWhoAsked = asked.asksWho,
                            ) == null
                        }
                        val shownCard = draft.toRequestForOwner(chat?.name.orEmpty())
                        val appLink = draftChannel?.let { ch ->
                            chat?.merged?.firstOrNull { sourceOf(it.ref) == ch }?.open ?: chat?.open
                        } ?: chat?.open
                        val appName = appLink?.label?.removePrefix("Open in ")
                            ?: NetworkName.of(draftChannel ?: "mail")
                        val activity = sends.draftActivity(draft, originalRef = slot.active?.originalRef)
                        val isBusy = activity.isBusy || barState is DraftBarState.Busy
                        val canEdit = slot.active == null && shownCard.canHandEdit && !isBusy && !isSavingEdit && !isLifeOutOfReach
                        // The message he writes over this draft takes its place: it stands aside, with no Send of its own.
                        val standsAside = when (barState) {
                            is DraftBarState.Open, is DraftBarState.NotSent, is DraftBarState.Later, DraftBarState.Redrafting -> true
                            else -> false
                        }
                        val isFaded = standsAside && slot.active == null &&
                            app.draftEdits.activeEdit() == null && app.draftEdits.changingRef == null &&
                            app.isRemovedByHisOwn(stored, activeTarget)

                        LaunchedEffect(ref, draft.cardVersion, stored.bubbleWords) {
                            app.draftEdits.draftShown(ref, stored.bubbleWords, draft.cardVersion)
                        }
                        LaunchedEffect(ref, draft.cardVersion, slot.active == null) {
                            if (slot.active == null) sends.takesSweep(draft, openDrafts)
                        }
                        // What changed since his Send was refused for it, by the version it is said of.
                        var changedLine by remember(ref) { mutableStateOf<Pair<String, String>?>(null) }
                        var seenVersion by remember(ref) { mutableStateOf(draft.cardVersion) }
                        LaunchedEffect(draft.cardVersion) {
                            if (seenVersion != draft.cardVersion) {
                                seenVersion = draft.cardVersion
                                tappedByRef.remove(ref)
                            }
                        }
                        val activeEdit = app.draftEdits.activeEdit()?.takeIf { it.ref == ref }
                        val overlayWords = if (slot.active == null) app.draftEdits.editedWords(ref, draft.cardVersion) else null
                        fun beginHandEdit(bubble: Int) {
                            if (activeEdit != null) {
                                app.draftEdits.selectBubble(bubble)
                            } else {
                                app.draftEdits.begin(
                                    DraftEdit(
                                        ref = ref,
                                        matter = draft.matter,
                                        original = stored.bubbleWords,
                                        cardVersion = draft.cardVersion,
                                        bubble = bubble,
                                    ),
                                )
                            }
                        }
                        // Words alone stand from the start as the messages they will be: his tap, and each that lands, moves nothing.
                        val standsAsMessages = stored.isWordsOnly && !stored.isMail && stored.sendBlocked == null
                        val runsAfter = before
                        // As his tap lands, never for one he scheduled before.
                        val isScheduledHere = barState is DraftBarState.Scheduled && tapped != null && tapped == answers.send?.id
                        var isTicking by remember(ref, isScheduledHere) { mutableStateOf(isScheduledHere && draft.scheduledFor == null) }
                        LaunchedEffect(ref, isScheduledHere) {
                            if (!isTicking) return@LaunchedEffect
                            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                            delay(SCHEDULED_TICK_MILLIS)
                            isTicking = false
                        }
                        val isHeld = barState == DraftBarState.Sending || (barState == DraftBarState.Done && delivery == DraftDelivery.Sent)
                        Column(
                            Modifier.fillMaxWidth().padding(top = if (standsAsMessages) 0.dp else 10.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            horizontalAlignment = Alignment.End,
                        ) {
                            if (shownCard.reviewFiles.isNotEmpty()) {
                                RequestReviewFilesView(
                                    card = shownCard,
                                    api = app.store::api,
                                    isOutOfReach = isLifeOutOfReach,
                                    reloadAttempt = reviewReloadAttempt,
                                    failedFileIDs = failedReviewFileIDs,
                                    onFileStateChanged = { fileID, loadState ->
                                        when (loadState) {
                                            RequestMediaLoadState.LOADED -> {
                                                failedReviewFileIDs = failedReviewFileIDs - fileID
                                                loadedReviewFileIDs = loadedReviewFileIDs + fileID
                                            }
                                            RequestMediaLoadState.FAILED -> {
                                                failedReviewFileIDs = failedReviewFileIDs + fileID
                                                loadedReviewFileIDs = loadedReviewFileIDs - fileID
                                            }
                                            RequestMediaLoadState.LOADING -> {
                                                failedReviewFileIDs = failedReviewFileIDs - fileID
                                                loadedReviewFileIDs = loadedReviewFileIDs - fileID
                                            }
                                        }
                                    },
                                    onRetry = {
                                        failedReviewFileIDs = emptySet()
                                        loadedReviewFileIDs = emptySet()
                                        reviewReloadAttempt++
                                        app.refresh()
                                    },
                                    onOpen = { items, idx -> app.pages.open(RequestMediaPagerPage(items, idx)) },
                                )
                            }
                            val shownDraft = if (slot.active != null && slot.active.words != stored.bubbleWords) {
                                stored.copy(text = slot.active.words.singleOrNull(), bubbles = slot.active.words.takeIf { it.size > 1 })
                            } else stored
                            FadedDraft(isFaded) { if (standsAsMessages) DraftMessages(
                                shownDraft.withWords(overlayWords),
                                note = shownCard.draftNote,
                                after = runsAfter ?: model.messages.lastOrNull(),
                                sentAtMs = slot.active?.sentAtMs ?: System.currentTimeMillis(),
                                landed = slot.active?.let { sends.landed(it.activeRef) } ?: 0,
                                delivery = delivery,
                                zone = clock.zone,
                                translateInto = translateInto,
                                formatting = draftChannel?.let { chat?.takesFor(it) }?.formatting ?: stored.formatting,
                                pictures = app.chats.pictures,
                                editingBubble = activeEdit?.bubble,
                                onTapBubble = if (canEdit) ::beginHandEdit else null,
                            ) else DraftBlock(
                                shownDraft,
                                shownCard,
                                clock,
                                delivery,
                                editingBubble = activeEdit?.bubble,
                                editedWords = overlayWords,
                                onTapBubble = if (canEdit) ::beginHandEdit else null,
                                landed = sends.landed(slot.active?.activeRef),
                            ) }
                            if (draft.annotations.isNotEmpty() && onTapAnnotation != null) {
                                PluginAnnotationPills(
                                    annotations = draft.annotations,
                                    symbolDrawable = ::pluginSymbolDrawable,
                                    onTap = onTapAnnotation,
                                )
                            }

                            val draftGallery = remember(ref, shownDraft.files) {
                                RequestMediaGallery.draftPhotos(ref, shownDraft.files)
                            }
                            if (!draftGallery.isEmpty) {
                                RequestMediaGalleryView(
                                    gallery = draftGallery,
                                    api = app.store::api,
                                    reloadToken = if (isLifeOutOfReach) "offline" else "online",
                                    onOpen = { items, idx -> app.pages.open(RequestMediaPagerPage(items, idx)) },
                                )
                            }

                            // While it goes the row keeps its place: Send spins, then ticks.
                            RestingRow(if (slot.isRested) deliveryCaption(model.messages.lastOrNull()?.let(model::delivery)) ?: "Sent" else null) {
                                DraftControlRow(
                                    draft = draft,
                                    chat = chat,
                                    answers = answers,
                                    barState = barState,
                                    notice = changedLine?.takeIf { it.first == draft.cardVersion }?.second,
                                    whyNotSend = whyNotSend,
                                    // The draft's own card, where its card is not read yet.
                                    onCheckWho = { app.pages.open(CardPage(asked?.card?.confirm?.firstOrNull()?.ref ?: ref)) },
                                    held = held,
                                    onRecover = app::openRecovery,
                                    onAllow = { allowing = it },
                                    isBusy = isBusy,
                                    isSavingEdit = isSavingEdit,
                                    isEditing = activeEdit != null || app.draftEdits.changingRef == ref,
                                    open = when {
                                        activeEdit != null -> DraftBarState.Control.EDIT
                                        app.draftEdits.changingRef == ref -> DraftBarState.Control.CHANGE
                                        else -> null
                                    },
                                    isLifeOutOfReach = isLifeOutOfReach,
                                    canEdit = canEdit || (isHeld && shownCard.canHandEdit),
                                    isHeld = isHeld || isTicking,
                                    isTicking = isTicking,
                                    isFaded = isFaded,
                                    heardAt = app.store.answers.heardAt(actionRef),
                                    appName = appName,
                                    openUrl = appLink?.openableUrl,
                                    onStop = {
                                        if (draft.revision?.state == RequestForOwner.Revision.State.REDOING) {
                                            app.store.answers.tell(AnswerRequest.stoppingRevision(ref))
                                        }
                                        sends.stopChange(ref, draft.cardVersion)
                                    },
                                    onDiscard = { option ->
                                        app.discard(option, shownCard) {
                                            model.drafts.firstOrNull { it.requestForOwner == ref }?.toRequestForOwner(chat?.name.orEmpty())
                                        }
                                    },
                                    onEdit = { beginHandEdit(activeEdit?.bubble ?: 0) },
                                    onToggleChange = {
                                        if (app.draftEdits.changingRef == ref) app.draftEdits.closeChange() else app.draftEdits.beginChange(ref)
                                    },
                                    onUnschedule = {
                                        tappedByRef[ref] = AnswerRequest.UNSCHEDULE_TAP
                                        app.draftEdits.closeChange()
                                        app.store.scope.launch {
                                            sends.answerDraft(ChatAnswer.SendsNothing(AnswerRequest.unscheduling(ref)), ref = ref)
                                        }
                                    },
                                    onSend = { option, isRetry ->
                                        if (isSavingEdit || activeEdit != null ||
                                            whyNotSend != null ||
                                            shownCard.unavailableProofReason(option.id, failedReviewFileIDs) != null ||
                                            shownCard.isProofBlocked(option, failedReviewFileIDs, activeLoadedReviewIDs)
                                        ) return@DraftControlRow
                                        val base = AnswerRequest(ref, listOf(option.id), draft.cardVersion, isFromChat = true, sendAtOnce = true.takeIf { barState is DraftBarState.Scheduled })
                                        val request = if (isRetry) base.retriedAfter(action) else base
                                        tappedByRef[ref] = option.id
                                        changedLine = null
                                        app.draftEdits.closeChange()
                                        app.store.scope.launch {
                                            val end = sends.answerDraft(
                                                ChatAnswer.Card(request),
                                                ref = ref,
                                                // One with its time ahead stays the draft it is: nothing goes now.
                                                shown = draft.takeIf { it.sendAt == null },
                                                channel = draftChannel,
                                            )
                                            if (!end.isDraftChanged) return@launch
                                            // Read now, never left to the poll: the next tap sends the draft as it reads.
                                            model.refresh()
                                            val now = model.drafts.firstOrNull { it.requestForOwner == ref } ?: return@launch
                                            if (now.cardVersion != draft.cardVersion) {
                                                changedLine = now.cardVersion to
                                                    draftChangedLine(draft.draft, now.draft, isTimeChanged = draft.sendAt != now.sendAt)
                                            }
                                        }
                                    },
                                )
                            }
                        }
                        slot.active?.let { before = pendingMessage(stored.channel.orEmpty(), it.sentAtMs) }
                    }
                }
            }
        }
    }
}

/** The draft with `words` in place of its own, as he edits them. */
private fun Draft.withWords(words: List<String>?): Draft =
    if (words == null || words == bubbleWords) this else copy(text = words.singleOrNull(), bubbles = words.takeIf { it.size > 1 })

/** A draft of words alone, drawn from the start with the page's own bubbles, gaps and translations: dashed until each is
 * confirmed, then the message itself, in the same place. No date line opens over it before its row closed. */
@Composable
internal fun DraftMessages(
    draft: Draft, note: String?, after: ChatMessage?, sentAtMs: Long, landed: Int, delivery: DraftDelivery, zone: ZoneId,
    translateInto: String, formatting: List<String>, pictures: ChatPictures, editingBubble: Int? = null, onTapBubble: ((Int) -> Unit)? = null,
) {
    val words = draft.bubbleWords
    val quote = draft.quoted?.let {
        ChatMessage.ReplyTo(id = draft.onMessage.orEmpty(), senderName = it.sender, kind = "file".takeIf { _ -> it.text.isBlank() }, preview = it.text.ifBlank { it.file?.name })
    }
    val messages = words.mapIndexed { i, text ->
        val translation = draft.bubbleTranslations[i]?.trim()?.takeIf { it.isNotEmpty() && it != text }
        pendingMessage(
            draft.channel.orEmpty(), sentAtMs, text, i, replyTo = quote.takeIf { i == 0 },
            translation = translation?.let { ChatMessage.Translation(into = translateInto, text = it) },
        ).copy(mentions = if (i == 0) draft.mentions.map { ChatMessage.Mention(it.name) } else emptyList())
    }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
        note?.let { BasicText(it, Modifier.padding(top = 10.dp), style = small(Brand.current.muted)) }
        pendingRows(messages.drop(landed), after, zone).forEachIndexed { index, row ->
            val i = landed + index
            val isDimmed = editingBubble != null && editingBubble != i
            Column(
                Modifier
                    .then(if (onTapBubble != null) Modifier.clickable(onClickLabel = "Edit") { onTapBubble(i) } else Modifier)
                    .semantics(mergeDescendants = true) {
                        stateDescription = delivery.spoken(i) + if (words.size > 1) ", message ${i + 1} of ${words.size}" else ""
                    }
                    .alpha(if (isDimmed) 0.45f else 1f),
            ) {
                MessageView(
                    row, isGroup = false, delivery = null, time = "", isFlashed = false, pictures,
                    jump = {}, openVersions = {}, canHide = false, hide = null, formatting = formatting, isDrafted = delivery.isDrafted(i),
                )
            }
        }
    }
}

@Composable
private fun WritingDraftBubble(step: String, onStop: () -> Unit) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().padding(top = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.End,
    ) {
        Box(
            Modifier
                .fillMaxWidth(0.88f)
                .dashedOutline(brand.muted)
                .padding(horizontal = 14.dp, vertical = 14.dp)
                .semantics(mergeDescendants = true) { stateDescription = step },
            contentAlignment = Alignment.Center,
        ) {
            BasicText(step, style = body(brand.muted).copy(textAlign = TextAlign.Center))
        }
        Pill("Stop", primary = false, onClick = onStop)
    }
}

/** Whether the message he writes to this chat would take `draft`'s place. */
internal fun App.isRemovedByHisOwn(draft: Draft?, target: ChatTarget): Boolean {
    val page = target.toPageTarget() ?: return false
    if (draft == null) return false
    chats.composers.revision // subscribe
    return chats.composers.removes(draft, page, hasFiles = tray.of(ChatFiles.subjectFor(page)).isNotEmpty())
}

/** His own message in the place of draft `ref`, null when none is. */
internal fun App.replacing(ref: String): DraftAside? = thread.replacedInView(ref)?.let { ended ->
    ended.ownMessageLine?.let { DraftAside.Ended(it, isSent = ended.ownMessage?.isSent == true) }
} ?: DraftAside.Replaced.takeIf { ref in chats.replacedDrafts }

/** His words in that draft's place, as Life has them once it went; null when none is, or Life has none to show. */
internal fun App.ownInPlaceOf(ref: String): OwnInPlace? = when (val aside = replacing(ref)) {
    null -> null
    else -> (thread.replacedInView(ref)?.ownMessage?.words ?: chats.replacedDrafts[ref])
        ?.let { OwnInPlace(it, isGoing = aside == DraftAside.Replaced) }
}

private const val SCHEDULED_TICK_MILLIS = 1_000L
