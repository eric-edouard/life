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
import com.ericedouard.life.answers.CHECK_WHO_FIRST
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
import com.ericedouard.life.cards.CheckWhoLine
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.cards.DraftBlock
import com.ericedouard.life.cards.OptionButton
import com.ericedouard.life.cards.OwnInPlace
import com.ericedouard.life.cards.RequestMediaGallery
import com.ericedouard.life.cards.RequestMediaGalleryView
import com.ericedouard.life.cards.RequestMediaLoadState
import com.ericedouard.life.cards.RequestMediaPagerPage
import com.ericedouard.life.cards.RequestReviewFilesView
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.settings.phone.AUTOMATION_STEP
import com.ericedouard.life.settings.phone.ComputerStepSheet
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

/** A draft his own message would remove, or not. */
@Composable
internal fun FadedDraft(isFaded: Boolean, content: @Composable () -> Unit) {
    val alpha by animateFloatAsState(if (isFaded) 0.45f else 1f, if (isReducedMotion) snap() else tween(180), label = "fadedDraft")
    Column(Modifier.fillMaxWidth().alpha(alpha), horizontalAlignment = Alignment.End) { content() }
}

/** What a draft's row says in place of its buttons. */
sealed interface DraftAside {
    val words: String

    data object RemovedByYours : DraftAside { override val words = "Sending yours removes this draft" }
    /** His message is on its way. */
    data object Replaced : DraftAside { override val words = "Your message takes its place" }
    /** The card ended with it while he looks (`ThreadModel.replacedInView`). */
    data class Ended(override val words: String, val isSent: Boolean) : DraftAside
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

/** A long draft's first lines; his own message in its place stands in their room. */
@Composable
internal fun ClippedWords(preview: String, own: OwnInPlace?) {
    val style = body(Brand.current.ink)
    Box {
        BasicText(
            preview, if (own == null) Modifier else Modifier.alpha(0f).clearAndSetSemantics {},
            style = style, maxLines = 4, overflow = TextOverflow.Ellipsis,
        )
        if (own != null) BasicText(
            own.words.joinToString("\n"), Modifier.matchParentSize().alpha(if (own.isGoing) 0.6f else 1f),
            style = style, overflow = TextOverflow.Ellipsis,
        )
    }
}

/** One aside cross-fades into the next where it stands. */
@Composable
internal fun AsideLine(aside: DraftAside, modifier: Modifier = Modifier, textAlign: TextAlign = TextAlign.End) {
    val brand = Brand.current
    Crossfade(aside, modifier, if (isReducedMotion) snap() else tween(180), label = "draftAside") { said ->
        Row(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
            if (said is DraftAside.Ended) Icon(
                painterResource(if (said.isSent) R.drawable.ic_tick else R.drawable.ic_clock), contentDescription = null,
                modifier = Modifier.size(12.dp), tint = if (said.isSent) brand.ok else brand.muted,
            )
            BasicText(said.words, style = small(brand.muted).copy(textAlign = textAlign))
        }
    }
}

/** The foot: his messages over Life's drafts. A draft his message takes the place of leaves its room to it: his stands at
 * its top, and the rest stays empty under it until the room is given back (`ChatSends.keepsDraftRoom`), as `share` falls
 * from 1 to 0. */
@Composable
internal fun DraftRoom(number: Int, share: () -> Float, modifier: Modifier = Modifier, his: @Composable () -> Unit, drafts: @Composable () -> Unit) {
    val kept = remember { KeptRoom(number) }
    Layout(
        {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) { his() }
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) { drafts() }
        },
        modifier,
    ) { (hisPart, draftsPart), constraints ->
        val mine = hisPart.measure(constraints.copy(minHeight = 0))
        val theirs = draftsPart.measure(constraints.copy(minHeight = 0))
        if (number != kept.number) {
            kept.number = number
            kept.room = kept.height
            kept.taken = kept.his
        }
        kept.taken += maxOf(0, mine.height - kept.his)
        kept.his = mine.height
        kept.height = mine.height + maxOf((maxOf(0, kept.room - kept.taken) * share()).roundToInt(), theirs.height)
        layout(maxOf(mine.width, theirs.width), kept.height) {
            mine.place(0, 0)
            theirs.place(0, mine.height)
        }
    }
}

private class KeptRoom(var number: Int) {
    /** The foot, and his messages in it, as last laid out. */
    var height = 0
    var his = 0
    /** The foot at his tap, and how much of it his messages took since. One that lands is the page's: it gives nothing
     * back, so what is left under it never changes. */
    var room = 0
    var taken = 0
}

/** A sent draft's row: once every message of it shows, how far they went (`status`) stands right under the last, in the
 * room its buttons keep, so nothing moves (`ChatSends.rested`). */
@Composable
internal fun RestingRow(status: String?, row: @Composable () -> Unit) {
    val alpha by animateFloatAsState(if (status == null) 0f else 1f, if (isReducedMotion) snap() else tween(180), label = "restingRow")
    Box(contentAlignment = Alignment.TopEnd) {
        Column(Modifier.keepsRoomOnly(status != null), verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.End) { row() }
        if (status != null) Box(Modifier.offset(y = (-8).dp).alpha(alpha)) { MessageCaption(status) }
    }
}

private const val SCHEDULED_TICK_MILLIS = 1_000L

/** `at` while it is still ahead, dropped on the screen the moment it passes. */
@Composable
internal fun aheadOrNull(at: Instant?): Instant? {
    var isPast by remember(at) { mutableStateOf(at != null && at <= Instant.now()) }
    LaunchedEffect(at) {
        if (at == null || isPast) return@LaunchedEffect
        delay(Duration.between(Instant.now(), at).toMillis().coerceAtLeast(0))
        isPast = true
    }
    return at?.takeUnless { isPast }
}

@Composable
internal fun DraftControlRow(
    draft: ChatPageDraft,
    chat: PageChat?,
    answers: DraftAnswers,
    barState: DraftBarState,
    /** What changed since his Send was refused: this draft is the one that goes now. */
    notice: String? = null,
    whyNotSend: String?,
    /** Opens who it goes to, while that is why Send waits. */
    onCheckWho: () -> Unit = {},
    /** What holds Send that he can lift from here. */
    held: HeldSend? = null,
    onRecover: (SendRecovery) -> Unit = {},
    /** Opens the way to allow the app that refused his Send; Send still waits for his tap. */
    onAllow: (AnswerResult.AutomationTarget) -> Unit = {},
    isBusy: Boolean,
    isSavingEdit: Boolean,
    isEditing: Boolean,
    /** The pencil or the sparkle, while the composer does what it says: filled. */
    open: DraftBarState.Control? = null,
    isLifeOutOfReach: Boolean,
    canEdit: Boolean,
    /** He sent it: Send spins, then ticks, in its own place, and the others fade but keep their room. */
    isHeld: Boolean,
    /** He just scheduled it: Send ticks the same way, then gives way to Cancel and Send now. */
    isTicking: Boolean = false,
    /** He writes a message of his own, which takes this draft's place: the row says so where its answers stood. */
    isFaded: Boolean = false,
    heardAt: Instant?,
    appName: String,
    openUrl: String?,
    onStop: () -> Unit,
    onDiscard: (RequestForOwner.Option) -> Unit,
    onEdit: () -> Unit,
    onToggleChange: () -> Unit,
    onUnschedule: () -> Unit,
    onSend: (RequestForOwner.Option, isRetry: Boolean) -> Unit,
) {
    val brand = Brand.current
    val uriHandler = LocalUriHandler.current
    val clock = hisClock()
    val sendAt = aheadOrNull(draft.sendAt)
    // Draws again as its time comes.
    aheadOrNull(draft.scheduledFor)
    val line: Pair<String, Boolean>? = when (barState) {
        is DraftBarState.NotSent -> barState.why to true
        is DraftBarState.Open -> if (isSavingEdit) "Saving…" to false else (barState.failure ?: notice)?.let { it to true } ?: whyNotSend?.let { it to false }
        is DraftBarState.Busy -> if (isSavingEdit) "Saving…" to false else whyNotSend?.let { it to false }
        DraftBarState.MayHaveGone -> "May have gone. Check in $appName." to true
        DraftBarState.Redrafting -> "Rewriting your draft…" to false
        is DraftBarState.Scheduled -> barState.failure?.let { it to true } ?: (clock.goes(barState.at, Instant.now()) to false)
        DraftBarState.Writing, is DraftBarState.Later, DraftBarState.Sending, DraftBarState.Done -> null
    }
    // The day stands over the row, since its button says only the time.
    if (barState is DraftBarState.Open || barState is DraftBarState.Busy || barState == DraftBarState.Sending) {
        sendAt?.let { clock.sendDayBefore(it, Instant.now()) }?.let {
            BasicText(it, Modifier.fillMaxWidth().keepsRoomOnly(isFaded), style = small(brand.muted).copy(textAlign = TextAlign.End))
        }
    }
    // What stood when he tapped Send keeps its room while that answer runs and once it landed.
    var stood by remember(draft.requestForOwner) { mutableStateOf<Pair<DraftBarState, Pair<String, Boolean>?>?>(null) }
    SideEffect { if (!isHeld) stood = barState to line }
    // Just scheduled: when it goes shows at once, over the tick.
    val keepsStood = isHeld && !isTicking
    val holdsSend = barState is DraftBarState.Open || barState is DraftBarState.Busy || barState is DraftBarState.NotSent
    val checksWho = whyNotSend == CHECK_WHO_FIRST && holdsSend && !isHeld
    (if (keepsStood) stood?.second else line)?.takeUnless { checksWho && !it.second }?.let { (words, isTrouble) ->
        val target = ((if (keepsStood) stood?.first else barState) as? DraftBarState.NotSent)?.automationTarget
        if (target != null) Box(Modifier.keepsRoomOnly(isFaded || keepsStood)) {
            WayOutLine(words, isTrouble, TextAlign.End, label = "Allow") { onAllow(target) }
        } else if (held != null && holdsSend && !isHeld) Box(Modifier.keepsRoomOnly(isFaded)) {
            HeldSendLine(held, words, isTrouble, TextAlign.End, onRecover)
        } else BasicText(
            words,
            Modifier.fillMaxWidth().keepsRoomOnly(isFaded || keepsStood),
            style = small(if (isTrouble) brand.flag else brand.muted).copy(textAlign = TextAlign.End),
        )
    }
    // While he writes his own, or his edit saves, the way to who it goes to keeps its room.
    if (checksWho) Box(contentAlignment = Alignment.CenterEnd) {
        Box(Modifier.keepsRoomOnly(isFaded || isSavingEdit)) { CheckWhoLine(TextAlign.End, onCheckWho) }
        if (isSavingEdit && !isFaded) BasicText("Saving…", style = small(brand.muted))
    }
    val controls = if (isHeld) (stood?.first as? DraftBarState.NotSent ?: DraftBarState.Open()).controls else barState.controls
    if (controls.isEmpty()) return
    var isStillWorking by remember { mutableStateOf(false) }
    LaunchedEffect(heardAt) {
        isStillWorking = false
        if (heardAt == null) return@LaunchedEffect
        delay((MacSilence.STILL_WORKING_AFTER - Duration.between(heardAt, Instant.now())).toMillis().coerceAtLeast(0))
        isStillWorking = true
    }
    val othersAlpha by animateFloatAsState(if (isHeld) 0f else 1f, if (isReducedMotion) snap() else tween(180), label = "draftControls")
    Box(contentAlignment = Alignment.CenterEnd) {
    Row(
        Modifier.keepsRoomOnly(isFaded),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (isHeld && isStillWorking) BasicText("Still working", style = small(brand.muted))
        for (control in controls) {
            val isSend = control == DraftBarState.Control.SEND || control == DraftBarState.Control.TRY_AGAIN
            if (isHeld && !isSend && (isStillWorking || othersAlpha == 0f)) continue
            when (control) {
                DraftBarState.Control.STOP -> Pill("Stop", primary = false, onClick = onStop)
                DraftBarState.Control.DISCARD -> answers.discard?.let { discard ->
                    val enabled = !isBusy && !isHeld && !isLifeOutOfReach
                    IconButton(
                        onClick = { onDiscard(discard) },
                        enabled = enabled,
                        modifier = Modifier.alpha(othersAlpha).size(40.dp).clip(CircleShape).background(brand.card).alpha(if (enabled || isHeld) 1f else 0.45f),
                    ) {
                        Icon(
                            painterResource(R.drawable.ic_trash),
                            contentDescription = discard.label,
                            modifier = Modifier.size(18.dp),
                            tint = brand.ink,
                        )
                    }
                }
                DraftBarState.Control.CHANGE -> if (draft.canRevise) {
                    val enabled = !isBusy && !isHeld && !isLifeOutOfReach
                    IconButton(
                        onClick = onToggleChange,
                        enabled = enabled,
                        modifier = Modifier.alpha(othersAlpha).size(40.dp).clip(CircleShape).semantics { selected = open == control }.background(if (open == control) brand.ink else brand.card).alpha(if (enabled || isHeld) 1f else 0.45f),
                    ) {
                        Icon(
                            painterResource(R.drawable.ic_sparkle),
                            contentDescription = "Ask Life to change it",
                            modifier = Modifier.size(18.dp),
                            tint = if (open == control) brand.page else brand.ink,
                        )
                    }
                }
                DraftBarState.Control.SEND -> answers.send?.let { send ->
                    // A guess is named where he approves it, asked about or not.
                    val guessed = draft.draft?.takeIf { draft.isRecipientGuessed }
                        ?.let { DraftDestination.of(it, chat?.name?.takeIf(String::isNotBlank) ?: it.to, network = null, isGuessed = true) }
                    val label = if (draft.draft?.replacesMessage != null) {
                        if (guessed != null) "Approve edit · ${guessed.name}" else "Approve edit"
                    } else (guessed?.sendLabel ?: "Send").let { words -> sendAt?.let { clock.sendLabel(words, it) } ?: words }
                    val enabled = whyNotSend == null && !isBusy && !isSavingEdit && !isEditing
                    Box(Modifier.alpha(if (enabled || isHeld) 1f else 0.45f)) {
                        OptionButton(
                            label, isPrimary = true, isBusy = isHeld && barState != DraftBarState.Done && !isTicking,
                            confirmedLabel = "".takeIf { isHeld && (barState == DraftBarState.Done || isTicking) },
                        ) { if (enabled) onSend(send, false) }
                    }
                }
                DraftBarState.Control.UNSCHEDULE -> {
                    val isCancelling = (barState as? DraftBarState.Scheduled)?.isCancelling == true
                    val enabled = !isBusy && !isSavingEdit && !isEditing && !isLifeOutOfReach
                    Box(Modifier.alpha(if (enabled || isCancelling) 1f else 0.45f)) {
                        OptionButton("Cancel", isPrimary = false, isBusy = isCancelling) { if (enabled && !isCancelling) onUnschedule() }
                    }
                }
                DraftBarState.Control.SEND_NOW -> answers.send?.let { send ->
                    val enabled = whyNotSend == null && !isBusy && !isSavingEdit && !isEditing
                    Box(Modifier.alpha(if (enabled) 1f else 0.45f)) {
                        Pill("Send now", primary = false) { if (enabled) onSend(send, false) }
                    }
                }
                DraftBarState.Control.TRY_AGAIN -> answers.send?.let { send ->
                    val enabled = whyNotSend == null && !isBusy && !isSavingEdit && !isEditing
                    Box(Modifier.alpha(if (enabled || isHeld) 1f else 0.45f)) {
                        OptionButton(
                            "Try again", isPrimary = true, isBusy = isHeld && barState != DraftBarState.Done && !isTicking,
                            confirmedLabel = "".takeIf { isHeld && (barState == DraftBarState.Done || isTicking) },
                        ) { if (enabled) onSend(send, true) }
                    }
                }
                DraftBarState.Control.CHECK -> if (openUrl != null) {
                    Pill("Check in $appName", primary = false) {
                        runCatching { uriHandler.openUri(openUrl) }
                    }
                }
                DraftBarState.Control.EDIT -> if (canEdit) {
                    IconButton(
                        onClick = onEdit,
                        enabled = !isHeld,
                        modifier = Modifier.alpha(othersAlpha).size(40.dp).clip(CircleShape).semantics { selected = open == control }.background(if (open == control) brand.ink else brand.card),
                    ) {
                        Icon(
                            painterResource(R.drawable.ic_pencil),
                            contentDescription = "Edit draft",
                            modifier = Modifier.size(18.dp),
                            tint = if (open == control) brand.page else brand.ink,
                        )
                    }
                }
            }
        }
    }
    if (isFaded) AsideLine(DraftAside.RemovedByYours)
    }
}
