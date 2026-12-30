package com.ericedouard.life.messaging

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.DraftBarState
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.DraftEdit
import com.ericedouard.life.answers.MacSilence
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.UnsureSend
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.DictationMicKey
import com.ericedouard.life.dictation.DictationStatusBar
import com.ericedouard.life.dictation.applyLandedText
import com.ericedouard.life.dictation.bindFieldDictation
import com.ericedouard.life.answers.canHandEdit
import com.ericedouard.life.answers.draftNote
import com.ericedouard.life.answers.isProofBlocked
import com.ericedouard.life.answers.unavailableProofReason
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.cards.DraftBlock
import com.ericedouard.life.cards.HandEditDraftBar
import com.ericedouard.life.cards.OptionButton
import com.ericedouard.life.cards.RequestMediaGallery
import com.ericedouard.life.cards.RequestMediaGalleryView
import com.ericedouard.life.cards.RequestMediaLoadState
import com.ericedouard.life.cards.RequestMediaPagerPage
import com.ericedouard.life.cards.RequestReviewFilesView
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LandingTextField
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.PluginAnnotationPills
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.dashedOutline
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rememberLandedWords
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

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
    modifier: Modifier = Modifier,
) {
    val activeTarget = model.effectiveTarget
    val sends = app.chats.sends(activeTarget)
    val slots = draftFootSlots(openDrafts, sends, writing)
    if (sends.outgoing.isEmpty() && slots.isEmpty()) return
    val brand = Brand.current
    val clock = hisClock()
    val list = app.chats.list.newest
    val isLifeOutOfReach = app.thread.outOfReachSince != null
    val sendsFromHere = list?.sendsFromHere
    val chat = model.chat
    val tappedByRef = remember(activeTarget) { mutableStateMapOf<String, String>() }
    var revisingRef by remember(activeTarget) { mutableStateOf<String?>(null) }

    // Only what goes last tells how far it is, as only his newest message will.
    val lastStanding = if (slots.none { it.active != null }) sends.standing.lastOrNull() else null

    // What stands here brings its own room over it, as a message does.
    Column(modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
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
        val translateInto = list?.translateInto ?: "en"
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
                    BasicText(end.text, Modifier.padding(vertical = 3.dp), style = small(brand.flag))
                    if (!end.isMayHaveGone) {
                        androidx.compose.runtime.LaunchedEffect(one.id) {
                            app.store.reportUiFailure("chat_send", "shown")
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Pill("Delete", primary = false) { sends.delete(one.id) }
                            if (end.showRetry && !sends.isGoing) {
                                Pill("Try again", primary = false) {
                                    app.store.reportUiFailure("chat_send", "retry")
                                    app.store.scope.launch { sends.tryAgain(one.id) }
                                }
                            }
                        }
                    }
                }
            }
        }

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
                        val whyNotSend = draft.whyNotSend(
                            DRAWN_DRAFT_FIELDS,
                            isLifeOutOfReach,
                            sendsFromHere,
                            draftNetworks,
                            failedReviewFileIDs,
                            activeLoadedReviewIDs,
                            outOfReachReason = app.thread.outOfReachReason,
                        )
                        val shownCard = draft.toRequestForOwner(chat?.name.orEmpty())
                        val appLink = draftChannel?.let { ch ->
                            chat?.merged?.firstOrNull { sourceOf(it.ref) == ch }?.open ?: chat?.open
                        } ?: chat?.open
                        val appName = appLink?.label?.removePrefix("Open in ")
                            ?: NetworkName.of(draftChannel ?: "mail")
                        val activity = sends.draftActivity(draft, originalRef = slot.active?.originalRef)
                        val isBusy = activity.isBusy || barState is DraftBarState.Busy
                        val canEdit = slot.active == null && shownCard.canHandEdit && !isBusy && !isSavingEdit && !isLifeOutOfReach
                        val isRevisingOpen = revisingRef == ref && barState is DraftBarState.Open

                        LaunchedEffect(ref, draft.cardVersion, stored.bubbleWords) {
                            app.draftEdits.draftShown(ref, stored.bubbleWords, draft.cardVersion)
                        }
                        DisposableEffect(app.draftEdits, ref) {
                            onDispose {
                                if (app.draftEdits.isEditing(ref)) app.draftEdits.cancel()
                            }
                        }
                        LaunchedEffect(ref, draft.cardVersion, slot.active == null) {
                            if (slot.active == null) sends.takesSweep(draft, openDrafts)
                        }
                        var seenVersion by remember(ref) { mutableStateOf(draft.cardVersion) }
                        LaunchedEffect(draft.cardVersion) {
                            if (seenVersion != draft.cardVersion) {
                                seenVersion = draft.cardVersion
                                tappedByRef.remove(ref)
                                revisingRef = revisingRef?.takeUnless { it == ref }
                            }
                        }
                        val activeEdit = app.draftEdits.activeEdit()?.takeIf { it.ref == ref }
                        val overlayWords = if (slot.active == null) app.draftEdits.editedWords(ref, draft.cardVersion) else null
                        fun beginHandEdit(bubble: Int) {
                            revisingRef = null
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
                            if (standsAsMessages) DraftMessages(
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
                            )
                            if (draft.annotations.isNotEmpty() && onTapAnnotation != null) {
                                PluginAnnotationPills(
                                    annotations = draft.annotations,
                                    symbolDrawable = ::pluginSymbolDrawable,
                                    onTap = onTapAnnotation,
                                )
                            }

                            if (activeEdit != null) {
                                val submission = app.draftEdits.captureSubmission()
                                HandEditDraftBar(
                                    edit = activeEdit,
                                    words = app.draftEdits.activeWords(),
                                    canDone = submission?.isComplete == true,
                                    isOutOfReach = isLifeOutOfReach,
                                    onWordsChange = app.draftEdits::setWords,
                                    onCancelBubble = app.draftEdits::undoBubble,
                                    onDone = {
                                        tappedByRef.remove(ref)
                                        app.commitDraftEdit { app.store.scope.launch { model.refresh() } }
                                    },
                                    dictationHost = app.dictationHost,
                                    dictationTarget = "draft-edit:$ref:${activeEdit.bubble}",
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
                            DraftControlRow(
                                draft = draft,
                                chat = chat,
                                answers = answers,
                                barState = barState,
                                whyNotSend = whyNotSend,
                                isBusy = isBusy,
                                isSavingEdit = isSavingEdit,
                                isEditing = activeEdit != null,
                                isLifeOutOfReach = isLifeOutOfReach,
                                canEdit = canEdit || (isHeld && shownCard.canHandEdit),
                                isHeld = isHeld,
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
                                    revisingRef = null
                                    app.discard(option, shownCard) {
                                        model.drafts.firstOrNull { it.requestForOwner == ref }?.toRequestForOwner(chat?.name.orEmpty())
                                    }
                                },
                                onEdit = { beginHandEdit(activeEdit?.bubble ?: 0) },
                                onToggleChange = {
                                    if (app.draftEdits.isEditing(ref)) app.draftEdits.cancel()
                                    revisingRef = if (revisingRef == ref) null else ref
                                },
                                onSend = { option, isRetry ->
                                    if (isSavingEdit || activeEdit != null ||
                                        whyNotSend != null ||
                                        shownCard.unavailableProofReason(option.id, failedReviewFileIDs) != null ||
                                        shownCard.isProofBlocked(option, failedReviewFileIDs, activeLoadedReviewIDs)
                                    ) return@DraftControlRow
                                    val base = AnswerRequest(ref, listOf(option.id), draft.cardVersion, isFromChat = true)
                                    val request = if (isRetry) base.retriedAfter(action) else base
                                    tappedByRef[ref] = option.id
                                    revisingRef = null
                                    app.store.scope.launch {
                                        sends.answerDraft(
                                            ChatAnswer.Card(request),
                                            ref = ref,
                                            shown = draft,
                                            channel = draftChannel,
                                        )
                                    }
                                },
                            )

                            if (isRevisingOpen) {
                                ReviseInlineBar(
                                    edits = draft.edits,
                                    enabled = !isBusy && !isLifeOutOfReach,
                                    dictationHost = app.dictationHost,
                                    dictationTarget = "draft-revise:$ref",
                                    onCancel = { revisingRef = null },
                                    onSubmit = { words ->
                                        revisingRef = null
                                        app.store.scope.launch {
                                            sends.reviseDraft(ref, words, draft.cardVersion)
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

@Composable
internal fun DraftControlRow(
    draft: ChatPageDraft,
    chat: PageChat?,
    answers: DraftAnswers,
    barState: DraftBarState,
    whyNotSend: String?,
    isBusy: Boolean,
    isSavingEdit: Boolean,
    isEditing: Boolean,
    isLifeOutOfReach: Boolean,
    canEdit: Boolean,
    /** He sent it: Send spins, then ticks, in its own place, and the others fade but keep their room. */
    isHeld: Boolean,
    heardAt: Instant?,
    appName: String,
    openUrl: String?,
    onStop: () -> Unit,
    onDiscard: (RequestForOwner.Option) -> Unit,
    onEdit: () -> Unit,
    onToggleChange: () -> Unit,
    onSend: (RequestForOwner.Option, isRetry: Boolean) -> Unit,
) {
    val brand = Brand.current
    val uriHandler = LocalUriHandler.current
    val line: Pair<String, Boolean>? = when (barState) {
        is DraftBarState.NotSent -> barState.why to true
        is DraftBarState.Open -> if (isSavingEdit) "Saving…" to false else barState.failure?.let { it to true } ?: whyNotSend?.let { it to false }
        is DraftBarState.Busy -> if (isSavingEdit) "Saving…" to false else whyNotSend?.let { it to false }
        DraftBarState.MayHaveGone -> "May have gone. Check in $appName." to true
        DraftBarState.Redrafting -> "Rewriting your draft…" to false
        DraftBarState.Writing, is DraftBarState.Later, DraftBarState.Sending, DraftBarState.Done -> null
    }
    line?.let { (words, isTrouble) ->
        BasicText(
            words,
            Modifier.fillMaxWidth(),
            style = small(if (isTrouble) brand.flag else brand.muted).copy(textAlign = TextAlign.End),
        )
    }
    val controls = if (isHeld) DraftBarState.Open().controls else barState.controls
    if (controls.isEmpty()) return
    var isStillWorking by remember { mutableStateOf(false) }
    LaunchedEffect(heardAt) {
        isStillWorking = false
        if (heardAt == null) return@LaunchedEffect
        delay((MacSilence.STILL_WORKING_AFTER - Duration.between(heardAt, Instant.now())).toMillis().coerceAtLeast(0))
        isStillWorking = true
    }
    val othersAlpha by animateFloatAsState(if (isHeld) 0f else 1f, if (isReducedMotion) snap() else tween(180), label = "draftControls")
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (isHeld && isStillWorking) BasicText("Still working", style = small(brand.muted))
        for (control in controls) {
            if (isHeld && control != DraftBarState.Control.SEND && (isStillWorking || othersAlpha == 0f)) continue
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
                        modifier = Modifier.alpha(othersAlpha).size(40.dp).clip(CircleShape).background(brand.card).alpha(if (enabled || isHeld) 1f else 0.45f),
                    ) {
                        Icon(
                            painterResource(R.drawable.ic_sparkle),
                            contentDescription = "Ask Life to change it",
                            modifier = Modifier.size(18.dp),
                            tint = brand.ink,
                        )
                    }
                }
                DraftBarState.Control.SEND -> answers.send?.let { send ->
                    val label = if (draft.draft?.replacesMessage != null) {
                        if (draft.isRecipientGuessed) "Approve edit · ${chat?.name.orEmpty()}" else "Approve edit"
                    } else if (draft.isRecipientGuessed && !chat?.name.isNullOrBlank()) {
                        "Send to ${chat?.name}"
                    } else "Send"
                    val enabled = whyNotSend == null && !isBusy && !isSavingEdit && !isEditing
                    Box(Modifier.alpha(if (enabled || isHeld) 1f else 0.45f)) {
                        OptionButton(
                            label, isPrimary = true, isBusy = isHeld && barState != DraftBarState.Done,
                            confirmedLabel = "".takeIf { isHeld && barState == DraftBarState.Done },
                        ) { if (enabled) onSend(send, false) }
                    }
                }
                DraftBarState.Control.TRY_AGAIN -> answers.send?.let { send ->
                    val enabled = whyNotSend == null && !isBusy && !isSavingEdit && !isEditing
                    Box(Modifier.alpha(if (enabled) 1f else 0.45f)) {
                        Pill("Try again", primary = true) { if (enabled) onSend(send, true) }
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
                        modifier = Modifier.alpha(othersAlpha).size(40.dp).clip(CircleShape).background(brand.card),
                    ) {
                        Icon(
                            painterResource(R.drawable.ic_pencil),
                            contentDescription = "Edit draft",
                            modifier = Modifier.size(18.dp),
                            tint = brand.ink,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ReviseInlineBar(
    edits: List<String>,
    enabled: Boolean,
    dictationHost: DictationHost? = null,
    dictationTarget: String? = null,
    onCancel: () -> Unit,
    onSubmit: (String) -> Unit,
) {
    val brand = Brand.current
    var words by remember { mutableStateOf("") }
    val landedWords = rememberLandedWords(words)
    val fadesWords = !isReducedMotion
    val fieldDictation = bindFieldDictation(dictationHost, dictationTarget) { dictation, landed, target ->
        applyLandedText(
            dictation, landed, target, words, onApply = { words = it },
            onInserted = { range, text -> landedWords.land(range, text, fadesWords) },
        )
    }
    val isOwnerActive = fieldDictation.isOwnerActive
    Column(
        Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(16.dp)).padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (dictationHost != null && isOwnerActive) {
            DictationStatusBar(dictationHost.dictation)
        }
        if (edits.isNotEmpty()) {
            Row(
                Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                edits.forEach { chip ->
                    Pill(chip, primary = false) { if (enabled) onSubmit(chip) }
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(Modifier.weight(1f).padding(horizontal = 4.dp)) {
                if (words.isEmpty()) BasicText("What should Life change?", style = small(brand.muted))
                LandingTextField(
                    words,
                    onTextChange = { words = it },
                    landedWords,
                    maxLines = 3,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { if (enabled && words.isNotBlank()) onSubmit(words) }),
                    fieldModifier = fieldDictation.modifier,
                )
            }
            if (dictationHost != null && isOwnerActive) {
                DictationMicKey(dictationHost.dictation)
            }
            IconButton(onClick = onCancel, modifier = Modifier.size(48.dp)) {
                Icon(painterResource(R.drawable.ic_close), contentDescription = "Cancel", modifier = Modifier.size(16.dp), tint = brand.muted)
            }
            val canGo = enabled && words.isNotBlank()
            IconButton(
                onClick = { if (canGo) onSubmit(words) },
                enabled = canGo,
                modifier = Modifier.size(48.dp).clip(CircleShape).background(if (canGo) brand.ink else brand.tint),
            ) {
                Icon(
                    painterResource(R.drawable.ic_sparkle),
                    contentDescription = "Change draft",
                    modifier = Modifier.size(16.dp),
                    tint = if (canGo) brand.page else brand.muted,
                )
            }
        }
    }
}
