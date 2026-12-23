package com.ericedouard.life.messaging

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.wireInstant
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch
import java.time.Instant

/** A chat's info, over its page: who it is, and what Life alone keeps about it (the iPhone's `ChatInfoContent`). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatInfo(app: App, model: ChatPageModel, chat: PageChat, close: () -> Unit) {
    val brand = Brand.current
    val marks = model.marks ?: return
    val isOn = app.thread.outOfReachSince == null
    val pictures = app.chats.pictures
    LaunchedEffect(chat.picture) { pictures.want(chat.picture.ids) }
    fun mark(mark: ChatMark) { app.store.scope.launch { app.chats.mark(model, mark) } }
    ModalBottomSheet(close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = brand.page) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            Column(
                Modifier.fillMaxWidth().inset.padding(vertical = 12.dp).semantics(mergeDescendants = true) {},
                Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally,
            ) {
                ChatFace(chat.name, chat.picture, chat.partyKind, chat.networks.take(2), pictures)
                BasicText(chat.name, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                BasicText(chat.subline, style = small(brand.muted).copy(textAlign = TextAlign.Center))
            }
            SettingsHeading("Only in Life")
            if (!isOn) Box(Modifier.inset.padding(vertical = 8.dp)) { QuietNote(Chats.OUT_OF_REACH) }
            val refused = app.chats.notSaved(model.target)
            val network = app.chats.list.newest?.networks?.firstOrNull { it.source == chat.networks.firstOrNull() }?.notify ?: "on"
            val person = chat.personNotify
            Marked(refused?.takeIf { it.mark is ChatMark.Notify }) {
                NotifyRow("Notifications for this chat", marks.notify, person?.notify ?: network) { mark(ChatMark.Notify(it)) }
            }
            if (person != null) {
                val name = chat.name.substringBefore(' ')
                Marked(app.chats.notSavedFor(person.person)) {
                    NotifyRow("Notifications for $name, in every chat", person.notify, network) { level -> app.store.scope.launch { app.chats.notifyPerson(model, level) } }
                }
            }
            Marked(refused?.takeIf { it.mark is ChatMark.Pin }) { SwitchRow("Pin", isOn = marks.pinned != null) { mark(ChatMark.Pin(it)) } }
            Marked(refused?.takeIf { it.mark is ChatMark.Mute }) { MuteRow(marks.mutedUntil, hisClock()) { mark(it) } }
            Marked(refused?.takeIf { it.mark is ChatMark.Archive }) { SwitchRow("Archive", isOn = marks.archived) { mark(ChatMark.Archive(it)) } }
            Marked(refused?.takeIf { it.mark == ChatMark.Read || it.mark == ChatMark.Unread }) {
                // The open page is read: only his own mark makes it unread.
                if (marks.markedUnread) SettingsRow("Mark as read", receiptNote(app.chats.sent(model.receipts))) { mark(ChatMark.Read) }
                else SettingsRow("Mark as unread") { mark(ChatMark.Unread) }
            }
            SettingsHeading("On this page")
            SwitchRow("Show hidden messages", "Messages you hid in Life appear dimmed", model.showsHidden) { model.showsHidden = it }
        }
    }
}

/** A row, and why his last tap on it was not kept. */
@Composable
private fun Marked(refused: NotSaved?, row: @Composable () -> Unit) = Column {
    row()
    if (refused != null) BasicText(refused.words, Modifier.inset.padding(bottom = 8.dp), style = small(Brand.current.flag))
}

@Composable
private fun NotifyRow(title: String, picked: String?, default: String, pick: (String?) -> Unit) = MenuRow(title, notifyWords(picked, default) + " · when a draft is ready") { close ->
    NotifyChoices(picked, default) {
        close()
        pick(it)
    }
}

/** A muted chat gets no draft replies, and is not in the tab's count. */
@Composable
private fun MuteRow(until: String?, clock: HisClock, pick: (ChatMark.Mute) -> Unit) = MenuRow("Mute", "${muteWords(until, Instant.now(), clock)} · no draft replies, unread not counted") { close ->
    fun tap(mute: ChatMark.Mute) {
        close()
        pick(mute)
    }
    MuteChoices(::tap)
    if (until != null) Choice("Unmute") { tap(ChatMark.Mute(null)) }
}

/** "Off", "Always", "Until 21:04", with its day when that is not today. */
internal fun muteWords(until: String?, now: Instant, clock: HisClock): String {
    if (until == "always") return "Always"
    val end = until?.let(::wireInstant)?.takeIf { it > now } ?: return "Off"
    val isToday = end.atZone(clock.zone).toLocalDate() == now.atZone(clock.zone).toLocalDate()
    return "Until ${if (isToday) clock.time(end) else clock.moment(end)}"
}

@Composable
private fun MenuRow(title: String, detail: String, choices: @Composable (close: () -> Unit) -> Unit) {
    var isOpen by remember { mutableStateOf(false) }
    Box {
        SettingsRow(title, detail) { isOpen = true }
        DropdownMenu(isOpen, { isOpen = false }) { choices { isOpen = false } }
    }
}
