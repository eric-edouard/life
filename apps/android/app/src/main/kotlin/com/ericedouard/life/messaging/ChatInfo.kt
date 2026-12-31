package com.ericedouard.life.messaging

import com.ericedouard.life.connector.OutOfReachReason

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.wireInstant
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.SoundPlace
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.HiddenInLifeToggleRow
import com.ericedouard.life.settings.chosen
import com.ericedouard.life.settings.hiddenInLifeActions
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.text
import com.ericedouard.life.settings.words
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch
import java.time.Instant

/** A chat's info, over its page: who it is, and what Life alone keeps about it (the iPhone's `ChatInfoContent`). */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun ChatInfo(app: App, model: ChatPageModel, chat: PageChat, close: () -> Unit) {
    val brand = Brand.current
    val marks = model.marks ?: return
    val isOn = app.thread.outOfReachSince == null
    val pictures = app.chats.pictures
    val openLink = LocalOpenLink.current
    val listNetworks = app.chats.list.newest?.networks.orEmpty()
    val chatNetworks = chatInfoNetworks(chat, model.loadedAt, listNetworks, app.chats.list.loadedAt)
    val troubleKey = chatNetworks
        .filter { it.state in setOf("signed_out", "connecting", "down") }
        .joinToString(",") { "${it.source}:${it.state}" }
        .takeIf { isOn && it.isNotEmpty() }
    LaunchedEffect(chat.picture) { pictures.want(chat.picture.ids) }
    LaunchedEffect(troubleKey) { if (troubleKey != null) app.store.settingsModel.refreshIntegrations() }
    fun mark(mark: ChatMark) { if (isOn) app.store.scope.launch { app.chats.mark(model, mark) } }
    ModalBottomSheet(close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = brand.page) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            Column(
                Modifier.fillMaxWidth().inset.padding(vertical = 12.dp).semantics(mergeDescendants = true) {},
                Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally,
            ) {
                ChatFace(chat.name, chat.picture, chat.partyKind, chat.networks.take(2), pictures, isGroup = chat.isGroup)
                BasicText(chat.name, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                BasicText(chat.subline, style = small(brand.muted).copy(textAlign = TextAlign.Center))
                val openLinks = remember(chat) { chatOpenLinks(chat) }
                if (openLinks.isNotEmpty()) {
                    FlowRow(
                        Modifier.padding(top = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        openLinks.forEach { item ->
                            val safeUrl = item.open.openableUrl ?: return@forEach
                            Pill(item.open.label, primary = false) { openLink(safeUrl) }
                        }
                    }
                }
            }
            if (isOn) {
                chatNetworks.forEach { network ->
                    if (network.noticeFor(app.store.settingsModel.integrations) != null) {
                        Box(Modifier.inset.padding(vertical = 4.dp)) {
                            NetworkNoticeRow(app, network, isReachable = true)
                        }
                    }
                }
            }
            val receipts = receiptNote(app.chats.sent(model.receipts))
            SettingsHeading(chatInfoHeading(receipts.takeIf { isOn }))
            if (!isOn) Box(Modifier.inset.padding(vertical = 8.dp)) { QuietNote(Chats.outOfReachWords(app.thread.outOfReachReason)) }
            val refused = app.chats.notSaved(model.effectiveTarget)
            val network = listNetworks.firstOrNull { it.source == chat.networks.firstOrNull() }?.notify ?: "on"
            val settingsView = app.store.settingsModel.view
            val msgSetting = settingsView?.setting(SettingsMap.MESSAGE_NOTIFICATIONS)
            val msgShown = msgSetting?.let(app.store.settingsModel::shown)?.takeIf(msgSetting::isKnown)
            val msgMap = msgShown?.parts?.mapValues { it.value.isOn }.orEmpty()
            val groupDefault = settingsView?.setting(SettingsMap.GROUP_NOTIFICATIONS)
                ?.let(app.store.settingsModel::shown)?.text?.let { if (it == "all") "on" else it }
            val networkLabels = listNetworks.associate { it.source to it.label }
            val hasMessagesOn = chat.networks.any { msgMap[it] == true }
            val chatDefault = if (hasMessagesOn) {
                chat.personNotify?.notify ?: (if (chat.isGroup) groupDefault else null) ?: "on"
            } else {
                chat.personNotify?.notify ?: network
            }
            val scopeDetail = chatNotifyDetail(chat.networks, networkLabels, msgMap)
            val person = chat.personNotify
            Column(Modifier.alpha(if (isOn) 1f else 0.5f)) {
                Marked(refused?.takeIf { it.mark is ChatMark.Notify }) {
                    NotifyRow("Notifications for this chat", marks.notify, chatDefault, scopeDetail, isEnabled = isOn) { mark(ChatMark.Notify(it)) }
                }
                if (person != null) {
                    val name = chat.name.substringBefore(' ')
                    val personDefault = if (hasMessagesOn) "on" else network
                    Marked(app.chats.notSavedFor(person.person)) {
                        NotifyRow("Notifications for $name", person.notify, personDefault, "In every chat with $name", isEnabled = isOn) { level ->
                            if (isOn) app.store.scope.launch { app.chats.notifyPerson(model, level) }
                        }
                    }
                }
                soundOf(chat, settingsView)?.let { place ->
                    val title = if (place is SoundPlace.Chat) "Sound for this chat" else "Sound for ${chat.name.substringBefore(' ')}"
                    SettingsRow(title, place.words(place.chosen(settingsView), settingsView), isEnabled = isOn) {
                        close()
                        app.openSettings(SettingsOpening(listOf(SettingsPath.NotificationSound(place))))
                    }
                }
                Marked(refused?.takeIf { it.mark is ChatMark.Pin }) { SwitchRow("Pin", isOn = marks.pinned != null, isEnabled = isOn) { mark(ChatMark.Pin(it)) } }
                Marked(refused?.takeIf { it.mark is ChatMark.Mute }) { MuteRow(marks.mutedUntil, hisClock(), isEnabled = isOn) { mark(it) } }
                Marked(refused?.takeIf { it.mark is ChatMark.Archive }) { SwitchRow("Archive", isOn = marks.archived, isEnabled = isOn) { mark(ChatMark.Archive(it)) } }
                Marked(refused?.takeIf { it.mark == ChatMark.Read || it.mark == ChatMark.Unread }) {
                    // The open page is read: only his own mark makes it unread.
                    if (marks.markedUnread) SettingsRow("Mark as read", receipts.takeIf { isOn }) { mark(ChatMark.Read) }
                    else SettingsRow("Mark as unread") { mark(ChatMark.Unread) }
                }
                for (action in chat.hiddenInLifeActions(app.hiddenInLife)) {
                    val isPerson = action.target is HiddenInLifeTarget.Person
                    val firstName = chat.name.substringBefore(' ').ifEmpty { chat.name }
                    val rowTitle = if (isPerson) {
                        if (action.isHidden) "Show $firstName in Life" else "Hide $firstName in Life"
                    } else null
                    val rowDetail = if (isPerson) {
                        if (action.isHidden) "Bring direct chats with $firstName back" else "Keep direct chats with $firstName out of sight"
                    } else if (action.isHidden) {
                        "Bring this chat back to lists, search, and alerts"
                    } else {
                        "Keep this chat out of lists, search, and alerts"
                    }
                    HiddenInLifeToggleRow(
                        app = app,
                        target = action.target,
                        isHidden = action.isHidden,
                        isEnabled = isOn,
                        title = rowTitle,
                        subtitle = rowDetail,
                        onToggled = close,
                    )
                }
            }
            // View-only on this page: stays enabled even when Life is out of reach.
            SettingsHeading("On this page")
            SwitchRow("Show hidden messages", "Messages you hid in Life appear dimmed", model.showsHidden) { model.showsHidden = it }
        }
    }
}

/** Whose sound his messages here play: this chat's own, else its person's, which every chat with them follows; a group's is
 * always its own. Null: Life hasn't said, or there is no one to set it for. */
internal fun soundOf(chat: PageChat, view: SettingsView?): SoundPlace? {
    if (view?.ownSounds == null) return null
    val own = chat.ref?.let { SoundPlace.Chat(it, chat.name) }
    val person = chat.personNotify?.let { SoundPlace.Person(it.person, chat.name) }
    return if (person == null || own?.chosen(view) != null) own else person
}

/** A row, and why his last tap on it was not kept. */
@Composable
private fun Marked(refused: NotSaved?, row: @Composable () -> Unit) = Column {
    row()
    if (refused != null) BasicText(refused.words, Modifier.inset.padding(bottom = 8.dp), style = small(Brand.current.flag))
}

@Composable
private fun NotifyRow(title: String, picked: String?, default: String, scopeDetail: String, isEnabled: Boolean = true, pick: (String?) -> Unit) =
    MenuRow(title, "${notifyWords(picked, default)} · $scopeDetail", isEnabled) { close ->
        NotifyChoices(picked, default) {
            close()
            pick(it)
        }
    }

/** Detail line for `Notifications for this chat` per UI Spec section 1.4. */
internal fun chatNotifyDetail(
    networks: List<String>,
    networkLabels: Map<String, String>,
    messageNotifications: Map<String, Boolean>,
): String {
    if (networks.isEmpty()) return "Drafts only"
    val off = networks.filter { messageNotifications[it] != true }
    if (off.isEmpty()) return "Messages and drafts"
    val offLabels = off.map { networkLabels[it] ?: it.replaceFirstChar(Char::uppercase) }.joinToString(", ")
    return if (off.size == networks.size) {
        "Drafts only. $offLabels messages are off"
    } else {
        "Messages and drafts. $offLabels messages are off"
    }
}

/** A muted chat gets no notifications or draft replies, and is not in the tab's count. */
@Composable
private fun MuteRow(until: String?, clock: HisClock, isEnabled: Boolean = true, pick: (ChatMark.Mute) -> Unit) =
    MenuRow("Mute", "${muteWords(until, Instant.now(), clock)} · No notifications or reply drafts, unread not counted", isEnabled) { close ->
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
private fun MenuRow(title: String, detail: String, isEnabled: Boolean = true, choices: @Composable (close: () -> Unit) -> Unit) {
    var isOpen by remember { mutableStateOf(false) }
    Box {
        SettingsRow(title, detail) { if (isEnabled) isOpen = true }
        DropdownMenu(isOpen && isEnabled, { isOpen = false }) { choices { isOpen = false } }
    }
}
