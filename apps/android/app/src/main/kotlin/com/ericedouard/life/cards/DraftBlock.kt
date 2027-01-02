package com.ericedouard.life.cards

import android.text.format.Formatter
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.answers.CHECK_WHO_FIRST
import com.ericedouard.life.answers.ChatLine
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.DraftDestination
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.chatLines
import com.ericedouard.life.answers.draftNote
import com.ericedouard.life.answers.isRecipientGuessed
import com.ericedouard.life.answers.mailSheet
import com.ericedouard.life.answers.recipientName
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.dashedOutline
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title

/** Provided by `MainActivity` so `cards/DraftBlock.kt` renders formatted chat text without importing `messaging/`. */
// At most 9 parameters: the Compose compiler crashes on a composable lambda with 10.
val LocalChatFormattedText = staticCompositionLocalOf<@Composable (
    text: String,
    formatting: List<String>,
    channel: String?,
    style: TextStyle,
    ink: Color,
    linkAndMentionColour: Color,
    mentionNames: List<String>,
    showLinkDestinations: Boolean,
    modifier: Modifier,
) -> Unit> {
    { text, _, _, style, _, _, _, _, modifier -> BasicText(text, modifier = modifier, style = style) }
}

/** The draft's fields `DraftBlock` (and its photo gallery) draws, verbatim. A draft holding any other that goes out
 * (a field added later) offers no send here (`RequestForOwner.canSend`): add one only with its drawing.
 * `mentions.sender`, whom the network notifies, is drawn as the name: Life refuses a draft whose name is not theirs
 * (`mentionProblemOf`, `memory/owner-requests/draft-ask.ts`). */
val DRAWN_DRAFT_FIELDS = setOf(
    "channel", "to", "from", "cc", "subject", "text", "bubbles", "files", "mentions", "mentions.name", "mentions.sender",
    "reaction", "replacesMessage", "quoted", "quoted.sender", "quoted.subject", "quoted.text", "quoted.file",
)

/** A draft exactly as it would go (the iPhone's `DraftView`): the chat and its last messages, then each message he
 * sends in its own dashed bubble on his side; or a mail's fields and words in one dashed sheet. What was handed over, by
 * `delivery`, loses its dashes. */
@Composable
fun DraftBlock(
    draft: Draft,
    card: RequestForOwner?,
    clock: HisClock,
    delivery: DraftDelivery,
    editingBubble: Int? = null,
    editedWords: List<String>? = null,
    onTapBubble: ((Int) -> Unit)? = null,
    /** How many of its first messages the chat already shows: never drawn twice. */
    landed: Int = 0,
    /** Bubbles already confirmed on closed `remainderOf` ancestors, drawn solid above this card's unsent bubbles. */
    priorBubbles: List<String> = emptyList(),
    /** His own message in the draft's place: his words where its bubbles stand, their room kept. */
    own: OwnInPlace? = null,
) {
    val brand = Brand.current
    // A guess nobody is asked about still shows as one.
    val isGuessed = card?.isRecipientGuessed == true || card?.networkIdentity?.isPartyGuessed == true
    val shownDraft = if (editedWords != null && editedWords != draft.bubbleWords) {
        draft.copy(text = editedWords.singleOrNull(), bubbles = editedWords.takeIf { it.size > 1 })
    } else draft
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val name = DraftDestination.shownName(card?.recipientName ?: shownDraft.to, isGuessed)
        val network = card?.head?.network ?: shownDraft.channel?.let(NetworkName::of) ?: "Mail".takeIf { shownDraft.isMail }
        BasicText(
            // 1 may only mean its network gave no count.
            listOfNotNull(name, network, shownDraft.people?.let { if (it > 1) "$it people" else "Group" }).joinToString(" · "),
            style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold),
        )
        if (shownDraft.isMail) MailDraft(shownDraft, isGuessed, card?.draftNote, clock, delivery, editingBubble, onTapBubble)
        else ChatDraft(shownDraft, card?.draftNote, clock, delivery, landed, priorBubbles, editingBubble, onTapBubble, own)
        shownDraft.sendBlocked?.let { BasicText(it, style = small(brand.flag)) }
    }
}

/** Why Send waits for who it goes to, and the way to that question. */
@Composable
internal fun CheckWhoLine(textAlign: TextAlign = TextAlign.Start, onCheck: () -> Unit) {
    val words = @Composable { width: Modifier ->
        BasicText(CHECK_WHO_FIRST, width, style = small(Brand.current.muted).copy(textAlign = textAlign))
    }
    if (isLargeText) Column(
        Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = if (textAlign == TextAlign.End) Alignment.End else Alignment.Start,
    ) {
        words(Modifier.fillMaxWidth())
        Pill("Check who", primary = false, onClick = onCheck)
    } else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        words(Modifier.weight(1f))
        Pill("Check who", primary = false, onClick = onCheck)
    }
}

@Composable
private fun ChatDraft(
    draft: Draft,
    note: String?,
    clock: HisClock,
    delivery: DraftDelivery,
    landed: Int,
    priorBubbles: List<String> = emptyList(),
    editingBubble: Int? = null,
    onTapBubble: ((Int) -> Unit)? = null,
    own: OwnInPlace? = null,
) {
    val brand = Brand.current
    for (line in draft.chatLines(clock)) Received(line, clock, draft.formatting, draft.channel)
    Box(contentAlignment = Alignment.TopEnd) {
        val alpha by animateFloatAsState(if (own == null) 1f else 0f, if (isReducedMotion) snap() else tween(180), label = "draftGivesWay")
        Column(
            Modifier.fillMaxWidth().alpha(alpha).then(if (own == null) Modifier else Modifier.clearAndSetSemantics {}),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) { OutgoingDraft(draft, note, delivery, landed, priorBubbles, editingBubble, onTapBubble.takeIf { own == null }) }
        if (own != null) Column(Modifier.fillMaxWidth().alpha(1f - alpha), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            own.words.forEachIndexed { i, words ->
                val spoken = (if (own.isGoing) "Sending" else "Yours") + if (own.words.size > 1) ", message ${i + 1} of ${own.words.size}" else ""
                Bubble(isMine = true, spoken, look(isDrafted = false).alpha(if (own.isGoing) 0.6f else 1f)) {
                    LocalChatFormattedText.current(
                        words, draft.formatting, draft.channel, body(brand.ink), brand.ink,
                        brand.ai, emptyList(), true, Modifier,
                    )
                }
            }
        }
    }
}

/** His words in a draft's place; `isGoing`: on their way. */
data class OwnInPlace(val words: List<String>, val isGoing: Boolean)

/** The draft's own messages, on his side. */
@Composable
private fun OutgoingDraft(
    draft: Draft,
    note: String?,
    delivery: DraftDelivery,
    landed: Int,
    priorBubbles: List<String>,
    editingBubble: Int?,
    onTapBubble: ((Int) -> Unit)?,
) {
    val brand = Brand.current
    note?.let { BasicText(it, Modifier.fillMaxWidth(), style = small(brand.muted).copy(textAlign = TextAlign.End)) }
    val words = draft.bubbleWords
    // A reaction alone has no bubble; files or a quote alone still have one.
    val count = if (draft.reaction == null) maxOf(words.size, 1) else words.size
    val totalCount = priorBubbles.size + count
    for (p in priorBubbles.indices) {
        Bubble(
            isMine = true,
            spoken = "Sent" + if (totalCount > 1) ", message ${p + 1} of $totalCount" else "",
            look(isDrafted = false),
        ) {
            LocalChatFormattedText.current(
                priorBubbles[p],
                draft.formatting,
                draft.channel,
                body(brand.ink),
                brand.ink,
                brand.ai,
                emptyList(),
                true,
                Modifier,
            )
        }
    }
    if (draft.reaction != null) draft.quoted?.let { Quote(draft, it) }
    for (i in landed until count) {
        val isDimmed = editingBubble != null && editingBubble != i
        val tapModifier = if (onTapBubble != null && draft.reaction == null && i in words.indices) {
            Modifier.clickable { onTapBubble(i) }
        } else Modifier
        Bubble(
            isMine = true, spoken = delivery.spoken(i) + if (totalCount > 1) ", message ${priorBubbles.size + i + 1} of $totalCount" else "",
            look(delivery.isDrafted(i)).then(tapModifier).alpha(if (isDimmed) 0.45f else 1f),
            copies = words.getOrNull(i).takeIf { draft.sendBlocked != null },
        ) {
            if (i == 0) {
                draft.subject?.let { BasicText(it, style = heading(brand.ink)) }
                if (draft.reaction == null) draft.quoted?.let { Quote(draft, it) }
                draft.files.filterNot { it.isPhoto }.forEach { DraftFileChip(it.name, it.size) }
            }
            words.getOrNull(i)?.let { text ->
                val mentionNames = if (i == 0) draft.mentions.map { it.name } else emptyList()
                LocalChatFormattedText.current(
                    text,
                    draft.formatting,
                    draft.channel,
                    body(brand.ink),
                    brand.ink,
                    brand.ai,
                    mentionNames,
                    true,
                    Modifier,
                )
            }
            draft.bubbleTranslations.getOrNull(i)?.let { Translation(it) }
        }
    }
    draft.reaction?.let { BasicText(it, Modifier.semantics { stateDescription = "${delivery.spoken(0)}, reaction" }, style = title(brand.ink)) }
}

@Composable
private fun MailDraft(
    draft: Draft,
    isGuessed: Boolean,
    note: String?,
    clock: HisClock,
    delivery: DraftDelivery,
    editingBubble: Int? = null,
    onTapBubble: ((Int) -> Unit)? = null,
) {
    val brand = Brand.current
    val sheet = draft.mailSheet(isGuessed) ?: return
    sheet.thread?.let { thread ->
        val about = listOfNotNull("Reply to ${thread.sender}", thread.at?.let(clock.at(thread.timeZone)::day), draft.quoted?.subject)
        BasicText("${about.joinToString(" · ")}\n${thread.text.ifEmpty { draft.quoted?.file?.name.orEmpty() }}", style = small(brand.muted))
    }
    note?.let { BasicText(it, style = small(brand.muted)) }
    Column(
        Modifier.fillMaxWidth().then(look(delivery.isDrafted(0))).padding(12.dp).semantics { stateDescription = delivery.spoken(0) },
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        for (field in sheet.fields) {
            BasicText(
                buildAnnotatedString {
                    withStyle(SpanStyle(color = brand.muted)) { append("${field.label}  ") }
                    if (field.isBold) withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(field.value) } else append(field.value)
                },
                style = small(brand.ink),
            )
        }
        draft.bubbleWords.forEachIndexed { i, words ->
            val isDimmed = editingBubble != null && editingBubble != i
            val tapModifier = if (onTapBubble != null) Modifier.clickable { onTapBubble(i) } else Modifier
            Row(tapModifier.alpha(if (isDimmed) 0.45f else 1f)) {
                val mentionNames = if (i == 0) draft.mentions.map { it.name } else emptyList()
                LocalChatFormattedText.current(
                    words,
                    draft.formatting,
                    draft.channel,
                    body(brand.ink),
                    brand.ink,
                    brand.ai,
                    mentionNames,
                    true,
                    Modifier.weight(1f),
                )
                if (draft.sendBlocked != null) CopyButton(words, "Copy the message")
            }
        }
        draft.reaction?.let { BasicText(it, style = title(brand.ink)) }
        draft.files.filterNot { it.isPhoto }.forEach { DraftFileChip(it.name, it.size) }
    }
    draft.bubbleTranslations.filterNotNull().forEach { Translation(it) }
}

/** Dashed while it is a draft, then the look of his own messages above it. */
@Composable
private fun look(isDrafted: Boolean): Modifier =
    if (isDrafted) Modifier.dashedOutline(Brand.current.muted) else Modifier.background(Brand.current.tint, RoundedCornerShape(Brand.control))

/** One of the chat's last messages, on its writer's side. */
@Composable
private fun Received(line: ChatLine, clock: HisClock, formatting: List<String>, channel: String?) {
    val brand = Brand.current
    val there = clock.at(line.timeZone)
    line.newDay?.let { BasicText(there.day(line.at), Modifier.fillMaxWidth(), style = small(brand.muted).copy(textAlign = TextAlign.Center)) }
    line.sender?.let { BasicText(it, style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold)) }
    Bubble(
        line.isMine, if (line.isMine) "You wrote" else "${line.by} wrote",
        Modifier.background(if (line.isMine) brand.tint else brand.page, RoundedCornerShape(Brand.control)),
    ) {
        line.file?.let { DraftFileChip(it.name, it.size) }
        line.text?.let {
            LocalChatFormattedText.current(
                it,
                formatting,
                channel,
                body(brand.ink),
                brand.ink,
                brand.ai,
                emptyList(),
                false,
                Modifier,
            )
        }
        BasicText(there.time(line.at), style = small(brand.muted))
    }
}

/** A message on its side, read by TalkBack as one with whose it is; `copies`: words Life can't send, his to copy. */
@Composable
private fun Bubble(isMine: Boolean, spoken: String, look: Modifier, copies: String? = null, content: @Composable ColumnScope.() -> Unit) {
    val room = if (isLargeText || copies != null) 0.dp else 40.dp
    Row(
        Modifier.fillMaxWidth().padding(start = if (isMine) room else 0.dp, end = if (isMine) 0.dp else room),
        if (isMine) Arrangement.End else Arrangement.Start, Alignment.CenterVertically,
    ) {
        copies?.let { CopyButton(it, "Copy the message") }
        Column(
            Modifier.weight(1f, fill = false).then(look).padding(12.dp).semantics(mergeDescendants = true) { stateDescription = spoken },
            verticalArrangement = Arrangement.spacedBy(4.dp), content = content,
        )
    }
}

/** The message a draft answers, reacts to or edits, as Life stamped it. */
@Composable
private fun Quote(draft: Draft, quoted: Draft.Quoted) {
    val brand = Brand.current
    Column(
        Modifier.background(brand.tint, RoundedCornerShape(Brand.control)).padding(10.dp).semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        val what = when {
            draft.replacesMessage != null -> "Original message"
            draft.reaction != null -> "Reaction to ${quoted.sender}"
            else -> "Reply to ${quoted.sender}"
        }
        BasicText(what, style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold))
        quoted.subject?.let { BasicText(it, style = small(brand.muted)) }
        quoted.file?.let { DraftFileChip(it.name, it.size) }
        if (quoted.text.isNotEmpty()) BasicText(quoted.text, style = small(brand.muted))
    }
}

/** Single shared file chip helper used across draft, mail, quoted, and recent surfaces (mirrors `#5431` `mailFileChip`). */
@Composable
internal fun DraftFileChip(name: String, size: Long?) {
    val context = LocalContext.current
    BasicText(
        listOfNotNull(name, size?.let { Formatter.formatShortFileSize(context, it) }).joinToString(" · "),
        Modifier
            .background(Brand.current.tint, RoundedCornerShape(Brand.control))
            .padding(horizontal = 10.dp, vertical = 6.dp),
        style = small(Brand.current.ink).copy(fontWeight = FontWeight.SemiBold),
    )
}

@Composable
private fun Translation(words: String) = BasicText("Translation, not sent: $words", style = small(Brand.current.muted))

/** Faded opacity matching iOS `EarlierDraftRow` (`Metrics.Opacity.earlier`). */
internal const val EARLIER_DRAFT_ALPHA = 0.45f

/** Tracks the previous draft words across in-place revisions and `replaces`-chained card replacements. */
internal data class EarlierDraftState(
    val lastRef: String? = null,
    val lastWords: List<String>? = null,
    val earlierWords: String? = null,
)

/**
 * Pure reducer matching iOS `CardFullScreenView` `.onChange(of: draft?.bubbleWords)`:
 * when Life revises a draft on the same card or on a card that `replaces` the previous one,
 * the superseded bubbles stay captured as paragraph-separated text above the replacement.
 */
internal fun EarlierDraftState.advance(
    currentRef: String,
    replacesRef: String?,
    currentWords: List<String>?,
): EarlierDraftState {
    val sameLineage = lastRef == null || currentRef == lastRef || replacesRef == lastRef
    if (!sameLineage) {
        return EarlierDraftState(lastRef = currentRef, lastWords = currentWords, earlierWords = null)
    }
    val old = lastWords
    val nextEarlier = if (!old.isNullOrEmpty() && currentWords != null && old != currentWords) {
        old.joinToString("\n\n")
    } else {
        earlierWords
    }
    return EarlierDraftState(
        lastRef = currentRef,
        lastWords = currentWords ?: old,
        earlierWords = nextEarlier,
    )
}

/**
 * A version he redrafted past: a faded row above the one that replaced it, its face (or bubble mark),
 * its words, and why (mirrors iOS `EarlierDraftRow.swift`).
 */
@Composable
fun EarlierDraftRow(
    words: String,
    why: String = "Earlier draft",
    faceName: String? = null,
    isOrganization: Boolean = false,
    picture: ImageBitmap? = null,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    Row(
        modifier
            .fillMaxWidth()
            .alpha(EARLIER_DRAFT_ALPHA)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        if (!faceName.isNullOrBlank()) {
            Face(name = faceName, isOrganization = isOrganization, picture = picture, size = 32.dp)
        } else {
            Box(
                Modifier.size(32.dp).clip(CircleShape).background(brand.tint),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painter = painterResource(R.drawable.ic_chat),
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = brand.muted,
                )
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(words, style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
            BasicText(why, style = small(brand.muted))
        }
    }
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
