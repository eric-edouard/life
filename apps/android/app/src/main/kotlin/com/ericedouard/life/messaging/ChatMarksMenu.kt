package com.ericedouard.life.messaging

import com.ericedouard.life.connector.OutOfReachReason

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxState
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.settings.ChatRowHiddenAction
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch
import java.time.Instant

/** What a chat's swipes and its long press do (the iPhone's `ChatRowActs`). */
val ChatRow.readOrUnread: ChatMark get() = if (isUnread) ChatMark.Read else ChatMark.Unread
val ChatRow.archiveOrBack: ChatMark get() = ChatMark.Archive(!marks.archived)

/** Right: read or unread. Left: archive, or back among his chats. Both do as the row's menu does. */
@Composable
internal fun SwipeForMarks(row: ChatRow, isOn: Boolean, modifier: Modifier, mark: (ChatMark) -> Unit, content: @Composable () -> Unit) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    // Not saved with the list: a row that comes back must not act again.
    val state = remember { SwipeToDismissBoxState(SwipeToDismissBoxValue.Settled) { it * SWIPED } }
    val shown by rememberUpdatedState(row)
    val act by rememberUpdatedState(mark)
    val swiped: (SwipeToDismissBoxValue) -> Unit = remember(state) {
        { to ->
            // The row closes by itself: it may stay, or be back in a moment.
            scope.launch { state.reset() }
            if (to != SwipeToDismissBoxValue.Settled) act(if (to == SwipeToDismissBoxValue.StartToEnd) shown.readOrUnread else shown.archiveOrBack)
        }
    }
    SwipeToDismissBox(
        state, modifier = modifier, gesturesEnabled = isOn, onDismiss = swiped,
        backgroundContent = {
            val direction = state.dismissDirection
            if (direction != SwipeToDismissBoxValue.Settled) {
                val (words, icon) = if (direction == SwipeToDismissBoxValue.StartToEnd) (if (row.isUnread) "Read" to R.drawable.ic_tick else "Unread" to R.drawable.ic_chat)
                else if (row.marks.archived) "Unarchive" to R.drawable.ic_unarchive else "Archive" to R.drawable.ic_archive
                Row(
                    Modifier.fillMaxSize().background(brand.card).padding(horizontal = 20.dp),
                    Arrangement.spacedBy(8.dp, if (direction == SwipeToDismissBoxValue.StartToEnd) Alignment.Start else Alignment.End), Alignment.CenterVertically,
                ) {
                    Icon(painterResource(icon), contentDescription = null, tint = brand.ink)
                    BasicText(words, style = small(brand.ink))
                }
            }
        },
    ) { content() }
}

/** How far across it goes before a swipe counts. */
private const val SWIPED = 0.4f

private enum class Submenu { Mute, Notify }

/** The long press: what he can do to this chat. `receipts`: what Read would send. */
@Composable
internal fun ChatMarksMenu(
    row: ChatRow, isMuted: Boolean, isOn: Boolean, receipts: String?, isOpen: Boolean, close: () -> Unit,
    openLink: ((String) -> Unit)? = null,
    hiddenAction: ChatRowHiddenAction? = null,
    onToggleHidden: ((ChatRowHiddenAction) -> Unit)? = null,
    outOfReachReason: OutOfReachReason? = null,
    mark: (ChatMark) -> Unit,
) {
    var submenu by remember(isOpen) { mutableStateOf<Submenu?>(null) }
    fun tap(what: ChatMark) {
        close()
        mark(what)
    }
    DropdownMenu(isOpen, close) {
        when (submenu) {
            Submenu.Mute -> MuteChoices(::tap)
            Submenu.Notify -> NotifyChoices(row.marks.notify, default = null) { tap(ChatMark.Notify(it)) }
            null -> {
                if (!isOn) MenuNote(Chats.outOfReachWords(outOfReachReason))
                Choice(if (row.isUnread) "Mark as read" else "Mark as unread", isOn, note = receipts.takeIf { row.isUnread }) { tap(row.readOrUnread) }
                MenuNote("Only in Life")
                Choice(if (row.marks.pinned == null) "Pin" else "Unpin", isOn) { tap(ChatMark.Pin(row.marks.pinned == null)) }
                if (isMuted) Choice("Unmute", isOn) { tap(ChatMark.Mute(null)) } else Choice("Mute…", isOn) { submenu = Submenu.Mute }
                Choice(if (row.marks.archived) "Unarchive" else "Archive", isOn) { tap(row.archiveOrBack) }
                Choice("Notifications…", isOn) { submenu = Submenu.Notify }
                if (hiddenAction != null && onToggleHidden != null) {
                    Choice(if (hiddenAction.isHidden) "Show in Life" else "Hide in Life", isOn) {
                        close()
                        onToggleHidden(hiddenAction)
                    }
                }
                val open = row.open
                val safeUrl = open?.openableUrl
                if (open != null && safeUrl != null && openLink != null) {
                    Choice(open.label) {
                        close()
                        openLink(safeUrl)
                    }
                }
            }
        }
    }
}

@Composable
internal fun MuteChoices(pick: (ChatMark.Mute) -> Unit) {
    val zone = hisClock().zone
    MuteFor.entries.forEach { choice -> Choice(choice.words) { pick(ChatMark.Mute(choice.until(Instant.now(), zone))) } }
}

/** `default`: what the default comes to, where it is known. */
@Composable
internal fun NotifyChoices(picked: String?, default: String?, pick: (String?) -> Unit) = (listOf(null) + NOTIFY_LEVELS.keys).forEach { level ->
    Choice(notifyWords(level, default), isPicked = level == picked) { pick(level) }
}

/** "On", or for the default "Default (Quiet)". */
internal fun notifyWords(level: String?, default: String?): String =
    level?.let { NOTIFY_LEVELS[it] ?: it } ?: listOfNotNull("Default", default?.let { "(${NOTIFY_LEVELS[it] ?: it})" }).joinToString(" ")

private val NOTIFY_LEVELS = linkedMapOf("on" to "On", "quiet" to "Quiet", "off" to "Off")

@Composable
internal fun Choice(words: String, isOn: Boolean = true, note: String? = null, isPicked: Boolean = false, pick: () -> Unit) = DropdownMenuItem(
    text = {
        Column {
            Text(words)
            if (note != null) BasicText(note, style = small(Brand.current.muted))
        }
    },
    onClick = pick, enabled = isOn,
    trailingIcon = if (isPicked) { { Icon(painterResource(R.drawable.ic_tick), contentDescription = "Picked") } } else null,
)

@Composable
private fun MenuNote(words: String) = BasicText(words, Modifier.widthIn(max = 280.dp).padding(horizontal = 12.dp, vertical = 8.dp), style = small(Brand.current.muted))
