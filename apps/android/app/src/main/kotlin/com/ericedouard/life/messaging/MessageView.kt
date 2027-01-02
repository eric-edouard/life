package com.ericedouard.life.messaging

import com.ericedouard.life.ui.NetworkMark

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.waitForUpOrCancellation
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
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.PluginAnnotationPills
import com.ericedouard.life.ui.PluginAnnotationSheet
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.chatColours
import com.ericedouard.life.ui.dashedOutline
import com.ericedouard.life.ui.hueOf
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.keepsRoomOnly
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.PlaybackStore
import kotlinx.coroutines.launch

private val SENDER_FACE = 28.dp

/** One message as its network draws it: the writer's face and name over the first of a run in a group, then its bubble. */
@Composable
internal fun MessageView(
    row: MessageRow, isGroup: Boolean, delivery: String?, time: String, isFlashed: Boolean, pictures: ChatPictures,
    jump: (String) -> Unit, openVersions: () -> Unit, canHide: Boolean, hide: ((isHidden: Boolean) -> Unit)?,
    media: ChatMedia? = null, chatKey: String = "", open: ChatOpen? = null,
    openFile: (ChatMessage.File, ImageBitmap?) -> Unit = { _, _ -> },
    playback: PlaybackStore? = null,
    loadVoiceWords: (suspend (String) -> List<List<Long>>?)? = null,
    isUnsureUnsend: Boolean = false,
    canSwipeReply: Boolean = false,
    onFocus: ((ChatMessage) -> Unit)? = null,
    onSwipeReply: ((ChatMessage) -> Unit)? = null,
    onTapReaction: ((ChatMessage.Reaction) -> Unit)? = null,
    onTapAnnotation: ((PluginAnnotation) -> Unit)? = null,
    outOfReachReason: OutOfReachReason? = null,
    formatting: List<String> = emptyList(),
    /** Not sent yet: the same bubble, dashed, so nothing moves as it goes. */
    isDrafted: Boolean = false,
    /** How far it went is no longer said, and keeps its line (`ChatSends.keepsCaption`). */
    isStatusOutOfSight: Boolean = false,
) {
    val message = row.message
    message.call?.let { call ->
        row.newNetwork?.let { network ->
            Box(Modifier.fillMaxWidth().padding(top = 12.dp), if (message.fromMe) Alignment.CenterEnd else Alignment.CenterStart) {
                NetworkMark(network, Modifier.size(16.dp).semantics { contentDescription = networkName(network) })
            }
        }
        return CallCard(call, fromMe = message.fromMe, time = time, network = sourceOf(message.chat), isFlashed = isFlashed)
    }
    if (message.isLine) return ChatLine(message.text.ifEmpty { wordOf(message.kind) })
    val sender = message.sender.takeIf { isGroup && !message.fromMe }
    row.newNetwork?.let { network ->
        Box(Modifier.fillMaxWidth().padding(top = 12.dp), if (message.fromMe) Alignment.CenterEnd else Alignment.CenterStart) {
            NetworkMark(network, Modifier.size(16.dp).semantics { contentDescription = networkName(network) })
        }
    }
    Row(Modifier.fillMaxWidth().padding(top = if (row.opensRun) 10.dp else 2.dp), Arrangement.spacedBy(8.dp)) {
        if (sender != null) {
            Box(Modifier.size(SENDER_FACE)) {
                if (row.opensRun) Face(sender.name, sender.partyKind == "organization", pictures[sender.picture?.id], SENDER_FACE)
            }
        }
        Column(
            Modifier.weight(1f).padding(start = if (message.fromMe) 48.dp else 0.dp, end = if (message.fromMe) 0.dp else 48.dp),
            horizontalAlignment = if (message.fromMe) Alignment.End else Alignment.Start,
        ) {
            if (sender != null && row.opensRun) {
                val hues = Brand.current.faces
                BasicText(sender.name, Modifier.padding(start = 4.dp, bottom = 2.dp), style = small(hues[hueOf(sender.name, hues.size)]).copy(fontWeight = FontWeight.SemiBold))
            }
            if (message.hidden) BasicText("Hidden in Life", Modifier.padding(horizontal = 4.dp, vertical = 2.dp), style = small(Brand.current.muted).copy(fontWeight = FontWeight.SemiBold))
            val haptics = LocalHapticFeedback.current
            val scope = rememberCoroutineScope()
            val density = LocalDensity.current
            val armsAtPx = with(density) { SWIPE_REPLY_ARMS_DP.dp.toPx() }
            val givesAtPx = with(density) { SWIPE_REPLY_GIVES_DP.dp.toPx() }
            val badgeGapPx = with(density) { 12.dp.toPx() }
            val badgeTravelPx = with(density) { 12.dp.toPx() }
            val canReplyThis = canSwipeReply && onSwipeReply != null && message.deleted == null && !message.hidden
            // A bubble with nothing to hold for only stands in for its message.
            val canDrag = message.deleted == null && !message.hidden && (onFocus != null || hide != null)
            val pull = remember(message.id) { Animatable(0f) }
            val latestOnSwipeReply by rememberUpdatedState(onSwipeReply)
            val isArmed by remember(message.id, armsAtPx, canReplyThis) {
                derivedStateOf { isSwipeReplyTriggered(pull.value, armsAtPx, canReplyThis) }
            }
            val armedBoost = animateFloatAsState(
                targetValue = if (isArmed) 0.15f else 0f,
                animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
                label = "swipeReplyArmedBoost",
            )
            val swipeSemantics = if (canReplyThis) {
                Modifier.semantics {
                    customActions = listOf(CustomAccessibilityAction("Reply") { latestOnSwipeReply?.invoke(message); true })
                }
            } else Modifier
            val swipeGesture = if (canDrag) {
                Modifier.pointerInput(message.id, canReplyThis, armsAtPx, givesAtPx) {
                    var rawDrag = 0f
                    var wasArmed = false
                    detectHorizontalDragGestures(
                        onDragStart = {
                            rawDrag = 0f
                            wasArmed = false
                        },
                        onDragEnd = {
                            val finalPull = swipeReplyPull(rawDrag, armsAtPx, givesAtPx, canReplyThis)
                            if (swipeReplyTriggersOnRelease(finalPull, armsAtPx, canReplyThis, cancelled = false)) {
                                latestOnSwipeReply?.invoke(message)
                            }
                            rawDrag = 0f
                            wasArmed = false
                            scope.launch { pull.animateTo(0f, spring(stiffness = Spring.StiffnessMedium)) }
                        },
                        onDragCancel = {
                            rawDrag = 0f
                            wasArmed = false
                            scope.launch { pull.animateTo(0f, spring(stiffness = Spring.StiffnessMedium)) }
                        },
                        onHorizontalDrag = { _, delta ->
                            rawDrag = swipeReplyDrag(rawDrag, delta)
                            val nextPull = swipeReplyPull(rawDrag, armsAtPx, givesAtPx, canReplyThis)
                            val armedNow = isSwipeReplyTriggered(nextPull, armsAtPx, canReplyThis)
                            if (swipeReplyHapticFires(wasArmed, armedNow)) {
                                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                            }
                            wasArmed = armedNow
                            scope.launch { pull.snapTo(nextPull) }
                        },
                    )
                }
            } else Modifier
            Box((if (message.hidden) Modifier.alpha(0.5f) else Modifier).then(swipeSemantics).then(swipeGesture)) {
                if (canReplyThis) {
                    Icon(
                        painter = painterResource(R.drawable.ic_reply),
                        contentDescription = null,
                        modifier = Modifier
                            .align(Alignment.CenterEnd)
                            .size(18.dp)
                            .graphicsLayer {
                                val progress = swipeReplyProgress(pull.value, armsAtPx)
                                alpha = progress
                                val s = swipeReplyBadgeScale(progress, isArmed = false) + armedBoost.value
                                scaleX = s
                                scaleY = s
                                translationX = swipeReplyBadgeOffsetX(
                                    pullPx = pull.value,
                                    armsAtPx = armsAtPx,
                                    gapPx = badgeGapPx,
                                    iconPx = size.width,
                                    enterTravelPx = badgeTravelPx,
                                )
                            },
                        tint = if (isArmed) Brand.current.ink else Brand.current.muted,
                    )
                }
                var isMenuOpen by remember { mutableStateOf(false) }
                val press = when {
                    onFocus != null -> Modifier.longPress { onFocus(message) }
                    hide != null -> Modifier.longPress { isMenuOpen = true }
                    else -> Modifier
                }
                Box(Modifier.graphicsLayer { translationX = swipeReplyTranslationX(pull.value) }) {
                    MessageBody(row, delivery, time, isFlashed, jump, openVersions, media, chatKey, open, openFile, playback, loadVoiceWords, press, formatting, isDrafted)
                }
                if (onFocus == null && hide != null) DropdownMenu(isMenuOpen, { isMenuOpen = false }) {
                    // Time lives on long-press instead of inside every bubble (A211).
                    BasicText(time, Modifier.padding(horizontal = 16.dp, vertical = 6.dp), style = small(Brand.current.muted))
                    Choice(if (message.hidden) "Show in Life again" else "Hide in Life", canHide, note = if (canHide) "Only in Life" else Chats.outOfReachWords(outOfReachReason)) {
                        isMenuOpen = false
                        hide(!message.hidden)
                    }
                }
            }
            if (isUnsureUnsend) {
                BasicText("May have been unsent", Modifier.padding(horizontal = 4.dp, vertical = 2.dp), style = small(Brand.current.flag))
            }
            if (message.reactions.isNotEmpty()) Reactions(message.reactions, onTapReaction)
            if (message.annotations.isNotEmpty()) {
                var selectedAnnotation by remember(message.id) { mutableStateOf<PluginAnnotation?>(null) }
                PluginAnnotationPills(
                    annotations = message.annotations,
                    symbolDrawable = ::pluginSymbolDrawable,
                    modifier = Modifier.padding(top = 4.dp),
                ) { annotation ->
                    if (onTapAnnotation != null) onTapAnnotation(annotation) else selectedAnnotation = annotation
                }
                selectedAnnotation?.let { annotation ->
                    PluginAnnotationSheet(annotation) { selectedAnnotation = null }
                }
            }
            val statusWord = if (message.fromMe && message.deleted == null) deliveryCaption(delivery) else null
            val showEdited = message.edited != null && message.deleted == null
            if (statusWord != null || showEdited) {
                MessageCaption(statusWord, showEdited, openVersions, isMine = message.fromMe, isStatusOutOfSight)
            }
        }
    }
}

@Composable
private fun MessageBody(
    row: MessageRow, delivery: String?, time: String, isFlashed: Boolean, jump: (String) -> Unit, openVersions: () -> Unit,
    media: ChatMedia?, chatKey: String, open: ChatOpen?, openFile: (ChatMessage.File, ImageBitmap?) -> Unit,
    playback: PlaybackStore?, loadVoiceWords: (suspend (String) -> List<List<Long>>?)?, modifier: Modifier,
    formatting: List<String> = emptyList(), isDrafted: Boolean = false,
) {
    val message = row.message
    val shape = remember(row.opensRun, row.closesRun, message.fromMe) { bubbleShape(row) }
    val isDeleted = message.deleted != null
    if (isDeleted) return Bubble(row, delivery, time, isFlashed, jump, openVersions, media = null, open = open, captioned = null, openFile = openFile, modifier = modifier)
    if (message.unavailable != null) {
        return UnavailableBubble(row, message.unavailable, open, isFlashed, modifier)
    }
    val captioned = if (media != null) captionedFile(message) else null
    val sticker = message.sticker
    val hasInlineVoice = media != null && playback != null && message.files.any { it.kind == "voice" }
    val showBubble = message.text.isNotEmpty() || message.link != null || message.replyTo != null ||
        (message.files.any { it.kind == "voice" } && !hasInlineVoice) || captioned != null ||
        (sticker == null && message.files.isEmpty())
    Column(
        modifier,
        horizontalAlignment = if (message.fromMe) Alignment.End else Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (sticker != null && media != null) {
            StickerTile(sticker, chatKey, media, isFlashed)
        } else if (captioned == null) {
            message.files.forEach { file ->
                when (file.kind) {
                    "gif" -> if (media != null) GifTile(file, chatKey, media, shape, open, isFlashed)
                    "photo", "video" -> if (media != null) {
                        PhotoOrVideoTile(file, media, shape, open, isCaptioned = false, isFlashed) { preview -> openFile(file, preview) }
                    }
                    "voice" -> if (media != null && playback != null) {
                        VoiceNoteBubble(
                            message = message,
                            file = file,
                            shape = shape,
                            media = media,
                            playback = playback,
                            loadWords = loadVoiceWords ?: { null },
                            open = open,
                            isFlashed = isFlashed,
                        )
                    }
                    else -> FileCardBubble(row, file, delivery, time, isFlashed, open, openFile)
                }
            }
        }
        if (showBubble) {
            Bubble(row, delivery, time, isFlashed, jump, openVersions, media, open, captioned, openFile, hasInlineVoice = hasInlineVoice, formatting = formatting, isDrafted = isDrafted, modifier = Modifier)
        }
    }
}

/** The single photo or video captioned by a message's text inside its bubble; null when the network keeps them apart. */
internal fun captionedFile(message: ChatMessage): ChatMessage.File? {
    if (message.text.isEmpty() || sourceOf(message.chat) == "imessage" || message.files.size != 1) return null
    return message.files.first().takeIf { it.kind == "photo" || it.kind == "video" }
}

private fun bubbleShape(row: MessageRow): Shape {
    val (near, far) = 6.dp to 18.dp
    val top = if (row.opensRun) far else near
    val bottom = if (row.closesRun) far else near
    return if (row.message.fromMe) RoundedCornerShape(far, top, bottom, far) else RoundedCornerShape(top, far, far, bottom)
}

@Composable
private fun UnavailableBubble(row: MessageRow, unavailable: ChatMessage.Unavailable, open: ChatOpen?, isFlashed: Boolean, modifier: Modifier) {
    val brand = Brand.current
    val colours = chatColours(sourceOf(row.message.chat))
    val isLive = row.message.fromMe
    val ink = if (isLive) colours.text else brand.ink
    Box(
        modifier.clip(bubbleShape(row)).background(if (isLive) colours.sent else SolidColor(brand.card))
            .background(if (isFlashed) brand.ai.copy(alpha = 0.25f) else Color.Transparent)
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        CouldntShow(iconForUnavailable(unavailable.kind), unavailable.line, ink, open)
    }
}

@Composable
private fun FileCardBubble(
    row: MessageRow, file: ChatMessage.File, delivery: String?, time: String, isFlashed: Boolean, open: ChatOpen?,
    openFile: (ChatMessage.File, ImageBitmap?) -> Unit,
) {
    val brand = Brand.current
    val colours = chatColours(sourceOf(row.message.chat))
    val isLive = row.message.fromMe
    val ink = if (isLive) colours.text else brand.ink
    val quiet = if (isLive) colours.text.copy(alpha = 0.75f) else brand.muted
    val canTap = file.present && file.token != null
    Column(
        Modifier.clip(bubbleShape(row))
            .background(if (isLive) colours.sent else SolidColor(brand.card))
            .background(if (isFlashed) brand.ai.copy(alpha = 0.25f) else Color.Transparent)
            .then(if (canTap) Modifier.clickable(onClickLabel = "Opens the file", role = Role.Button) { openFile(file, null) } else Modifier)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        Arrangement.spacedBy(4.dp),
    ) {
        FileBubbleRow(file, ink, open)
    }
}

@Composable
private fun Modifier.longPress(openMenu: () -> Unit): Modifier {
    val haptics = LocalHapticFeedback.current
    val shown by rememberUpdatedState(openMenu)
    fun open() {
        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        shown()
    }
    return pointerInput(Unit) {
        awaitEachGesture {
            // Before what is inside: a link takes the press, and a message that is one address has no other place to hold.
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            var hasEnded = false
            withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                waitForUpOrCancellation(PointerEventPass.Initial)
                hasEnded = true
            }
            if (!hasEnded) {
                open()
                // The finger's way up is the hold's: the link under it never opens too.
                do {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    event.changes.forEach { it.consume() }
                } while (event.changes.any { it.pressed })
            }
        }
    }.semantics { onLongClick("Message options") { open(); true } }
}

@Composable
private fun Bubble(
    row: MessageRow, delivery: String?, time: String, isFlashed: Boolean, jump: (String) -> Unit, openVersions: () -> Unit,
    media: ChatMedia?, open: ChatOpen?, captioned: ChatMessage.File?, openFile: (ChatMessage.File, ImageBitmap?) -> Unit,
    hasInlineVoice: Boolean = false,
    formatting: List<String> = emptyList(),
    isDrafted: Boolean = false,
    modifier: Modifier,
) {
    val message = row.message
    val brand = Brand.current
    val colours = chatColours(sourceOf(message.chat))
    val isDeleted = message.deleted != null
    val isLive = message.fromMe && !isDeleted && !isDrafted
    val ink = if (isLive) colours.text else if (isDeleted) brand.muted else brand.ink
    val quiet = if (isLive) colours.text.copy(alpha = 0.75f) else brand.muted
    val shape = bubbleShape(row)
    val horizontalPad = if (captioned != null) 0.dp else 12.dp
    val verticalPad = if (captioned != null) 0.dp else 8.dp
    Column(
        modifier.clip(shape)
            .then(if (isDrafted) Modifier.dashedOutline(brand.muted, shape) else Modifier.background(if (isLive) colours.sent else SolidColor(brand.card)))
            .background(if (isFlashed) brand.ai.copy(alpha = 0.25f) else Color.Transparent)
            .padding(horizontal = horizontalPad, vertical = verticalPad),
        Arrangement.spacedBy(if (captioned != null) 0.dp else 4.dp),
    ) {
        if (captioned != null && media != null) {
            PhotoOrVideoTile(captioned, media, shape, open, isCaptioned = true, isFlashed) { preview -> openFile(captioned, preview) }
        }
        Column(
            if (captioned != null) Modifier.padding(horizontal = 12.dp, vertical = 8.dp) else Modifier,
            Arrangement.spacedBy(4.dp),
        ) {
            message.replyTo?.takeUnless { isDeleted }?.let { Quote(it, ink, jump) }
            val words = if (isDeleted) message.words else if (hasInlineVoice) message.textWords else message.bubbleWords
            if (words != null) {
                val style = body(ink).copy(fontSize = 16.sp, lineHeight = 21.sp, fontStyle = if (isDeleted) FontStyle.Italic else FontStyle.Normal)
                if (isDeleted) {
                    BasicText(AnnotatedString(words), style = style)
                } else {
                    ChatFormattedText(
                        text = words,
                        formatting = formatting,
                        channel = sourceOf(message.chat),
                        style = style,
                        ink = ink,
                        linkColour = if (isLive) ink else brand.ai,
                        mentionColour = if (isLive) ink else brand.ai,
                        mentions = message.mentions,
                        addresses = message.addresses,
                        showLinkDestinations = isDrafted,
                    )
                }
            }
            if (isDeleted) {
                BasicText("Deleted", style = small(quiet).copy(fontSize = 12.sp, lineHeight = 16.sp))
            }
            if (!isDeleted) {
                message.translation?.let { tr ->
                    TranslationInset(tr, message.text, ink)
                }
            }
        }
    }
}

/** Quieter translation inset inside a message bubble (`LifeUI/MessageTranslation.swift`, A233). */
@Composable
private fun TranslationInset(translation: ChatMessage.Translation, original: String, ink: Color) {
    val shown = translation.text?.takeIf { it.isNotBlank() }
        ?: if (translation.pending == true) "Translating…" else return
    val spoken = if (translation.text.isNullOrBlank()) "Translating" else "Translation: $shown"
    Box(
        Modifier
            .padding(top = 4.dp)
            .clip(RoundedCornerShape(Brand.control))
            .background(ink.copy(alpha = 0.06f))
            .padding(horizontal = 8.dp, vertical = 4.dp)
            .semantics(mergeDescendants = true) { contentDescription = spoken },
    ) {
        // As many lines as the words themselves until it comes, so the chat barely moves when it lands.
        if (translation.text.isNullOrBlank()) BasicText(original, Modifier.keepsRoomOnly(true), style = small(ink))
        BasicText(shown, style = small(ink.copy(alpha = 0.78f)))
    }
}

/** What a bubble shows in words when voice notes are drawn inline by `VoiceNoteBubble` (no placeholder line). */
internal val ChatMessage.textWords: String?
    get() = (listOf(text) + listOfNotNull(link?.title, link?.description, link?.url?.takeUnless { it in text }))
        .filter { it.isNotBlank() }.joinToString("\n").ifEmpty { null }

/** What a bubble shows in words: voice notes stay noted when rendered without `PlaybackStore`; media draws separately. */
internal val ChatMessage.bubbleWords: String?
    get() {
        val unbuilt = files.filter { it.kind == "voice" }.map { "${wordOf(it.kind)} · not on Android yet" }
        val parts = unbuilt + listOfNotNull(voice?.transcript) + text + listOfNotNull(link?.title, link?.description, link?.url?.takeUnless { it in text })
        return parts.filter { it.isNotBlank() }.joinToString("\n").ifEmpty {
            wordOf(kind).takeIf { kind != "text" && sticker == null && files.isEmpty() }
        }
    }

/** What it says in words (including sticker emoji fallback for non-visual callers). */
internal val ChatMessage.words: String?
    get() = if (sticker?.alt != null && text.isEmpty() && link == null) sticker.alt else bubbleWords

@Composable
private fun Quote(quote: ChatMessage.ReplyTo, ink: Color, jump: (String) -> Unit) {
    Column(
        Modifier.clip(RoundedCornerShape(Brand.control)).background(ink.copy(alpha = 0.08f))
            .clickable(enabled = !quote.gone, onClickLabel = "Show the message", role = Role.Button) { jump(quote.id) }
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        quote.senderName?.let { BasicText(it, style = small(ink).copy(fontWeight = FontWeight.SemiBold)) }
        BasicText(quote.line, maxLines = 2, overflow = TextOverflow.Ellipsis, style = small(ink.copy(alpha = 0.8f)))
    }
}

/** Quiet caption outside the bubble: "Edited" (opens versions) and delivery status on the owner's newest message (A214). */
@Composable
internal fun MessageCaption(status: String?, showEdited: Boolean = false, openVersions: () -> Unit = {}, isMine: Boolean = true, isStatusOutOfSight: Boolean = false) {
    val statusAlpha by animateFloatAsState(if (isStatusOutOfSight) 0f else 1f, if (isReducedMotion) snap() else tween(180), label = "statusLine")
    val statusRoom = if (isStatusOutOfSight) Modifier.alpha(statusAlpha).clearAndSetSemantics {} else Modifier
    val brand = Brand.current
    val style = small(brand.muted).copy(fontSize = 12.sp, lineHeight = 16.sp)
    Row(
        Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (showEdited) {
            BasicText(
                "Edited",
                Modifier.clickable(onClickLabel = "Show every version", role = Role.Button, onClick = openVersions),
                style = style,
            )
        }
        if (showEdited && status != null) BasicText("·", statusRoom, style = style)
        if (status != null) BasicText(status, statusRoom, style = style)
    }
}

/** "New messages" on a thin line where unread messages start (`UnreadDivider.swift`). */
@Composable
internal fun UnreadDivider(modifier: Modifier = Modifier) {
    val brand = Brand.current
    Row(
        modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp).semantics(mergeDescendants = true) { heading() },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.weight(1f).size(height = 1.dp, width = 1.dp).background(brand.ai.copy(alpha = 0.35f)))
        BasicText("New messages", style = small(brand.ai).copy(fontWeight = FontWeight.SemiBold))
        Box(Modifier.weight(1f).size(height = 1.dp, width = 1.dp).background(brand.ai.copy(alpha = 0.35f)))
    }
}

@Composable
private fun Reactions(reactions: List<ChatMessage.Reaction>, onTap: ((ChatMessage.Reaction) -> Unit)? = null) {
    val brand = Brand.current
    Row(Modifier.padding(top = 2.dp), Arrangement.spacedBy(4.dp)) {
        reactions.forEach { reaction ->
            val state = remember(reaction.key) { MutableTransitionState(false).apply { targetState = true } }
            AnimatedVisibility(
                visibleState = state,
                enter = scaleIn(spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessMedium)) + fadeIn(),
                exit = scaleOut() + fadeOut(),
            ) {
                val bg = if (reaction.mine) brand.tint else brand.card
                BasicText(
                    if (reaction.count > 1) "${reaction.key} ${reaction.count}" else reaction.key,
                    Modifier
                        .clip(CircleShape)
                        .background(bg)
                        .then(if (onTap != null) Modifier.clickable(role = Role.Button) { onTap(reaction) } else Modifier)
                        .padding(horizontal = 8.dp, vertical = 2.dp)
                        .semantics { contentDescription = "${reaction.key} from ${listed(reaction.names)}" },
                    style = small(brand.ink),
                )
            }
        }
    }
}

/** A line of the chat's own in its middle: a day, a call, "New messages", what the network says. */
@Composable
internal fun ChatLine(words: String, modifier: Modifier = Modifier, isProblem: Boolean = false) = BasicText(
    words, modifier.fillMaxWidth().padding(vertical = 10.dp),
    style = small(if (isProblem) Brand.current.flag else Brand.current.muted).copy(textAlign = TextAlign.Center),
)

@Composable
internal fun TypingBubble(names: List<String>, modifier: Modifier) {
    val brand = Brand.current
    val reducedMotion = isReducedMotion
    val bobPx = with(LocalDensity.current) { 3.dp.toPx() }
    val phase = rememberInfiniteTransition(label = "typing").animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(Motion.TYPING_CYCLE_MS, easing = LinearEasing), RepeatMode.Restart),
        label = "typingPhase",
    )
    Row(modifier.clearAndSetSemantics { contentDescription = "${listed(names)} typing" }) {
        Row(
            Modifier.background(brand.card, RoundedCornerShape(18.dp)).padding(horizontal = 14.dp, vertical = 12.dp),
            Arrangement.spacedBy(5.dp),
        ) {
            repeat(3) { index ->
                Box(
                    Modifier
                        .size(7.dp)
                        .graphicsLayer {
                            val wave = Motion.typingDotWave(phase.value, index)
                            alpha = 0.35f + 0.65f * wave
                            translationY = if (reducedMotion) 0f else -bobPx * wave
                        }
                        .background(brand.muted, CircleShape),
                )
            }
        }
    }
}
