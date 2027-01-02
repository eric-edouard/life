package com.ericedouard.life.messaging

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.DraftBarState
import com.ericedouard.life.answers.MacSilence
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.cards.OptionButton
import com.ericedouard.life.cards.OwnInPlace
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.keepsRoomOnly
import com.ericedouard.life.ui.small
import java.time.Duration
import java.time.Instant
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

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
    (if (keepsStood) stood?.second else line)?.let { (words, isTrouble) ->
        BasicText(
            words,
            Modifier.fillMaxWidth().keepsRoomOnly(isFaded || keepsStood),
            style = small(if (isTrouble) brand.flag else brand.muted).copy(textAlign = TextAlign.End),
        )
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
                    val label = if (draft.draft?.replacesMessage != null) {
                        if (draft.isRecipientGuessed) "Approve edit · ${chat?.name.orEmpty()}" else "Approve edit"
                    } else if (draft.isRecipientGuessed && !chat?.name.isNullOrBlank()) {
                        "Send to ${chat?.name}"
                    } else sendAt?.let { clock.sendLabel("Send", it) } ?: "Send"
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
