package com.ericedouard.life.messaging

import com.ericedouard.life.answers.BridgedNetworks
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.wireInstant
import com.ericedouard.life.settings.FULL_DISK_ACCESS
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsView
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

/** The networks its marks show, newest first: a merged row's chats' (two at most), else its own. */
val ChatRow.networks: List<String>
    get() = merged?.sortedByDescending { it.last.at }?.map { it.source }?.distinct()?.take(2) ?: listOf(source)

/** Its newest message: "You: …" for his, "Ben: …" in a group, the words alone in a 1:1. Someone's newer reaction takes its place. */
val ChatRow.previewLine: String
    get() {
        reaction?.let { r ->
            val act = "eacted ${r.key} to your message"
            return if (isGroup) r.senderName?.let { "$it r$act" } ?: "R$act" else "R$act"
        }
        return (if (last.fromMe) "You" else last.senderName.takeIf { isGroup })?.let { "$it: ${last.preview}" } ?: last.preview
    }

val ChatRow.isUnread: Boolean get() = unread > 0 || marks.markedUnread

/** "999+" past what the badge holds. */
val ChatRow.unreadCount: String get() = if (unread > 999) "999+" else "$unread"

fun ChatRow.isMuted(now: Instant): Boolean =
    marks.mutedUntil == "always" || marks.mutedUntil?.let(::wireInstant)?.let { it > now } == true

/** "08:12" today, "Tue" within the week, "3 Dec" this year, "3 Dec 2025" before. */
fun HisClock.rowTime(at: Instant, now: Instant): String {
    val (day, today) = at.atZone(zone).toLocalDate() to now.atZone(zone).toLocalDate()
    val pattern = when {
        day >= today -> return time(at)
        ChronoUnit.DAYS.between(day, today) <= 6 -> "EEE"
        day.year == today.year -> "d MMM"
        else -> "d MMM yyyy"
    }
    return DateTimeFormatter.ofPattern(pattern, Locale.ENGLISH).format(day)
}

/** Who is typing, in place of its second line; null: nobody. */
fun ChatRow.typingLine(names: List<String>): String? = typingLine(names, isGroup)

fun typingLine(names: List<String>, isGroup: Boolean): String? = when {
    names.isEmpty() -> null
    !isGroup -> "typing…"
    names.size == 1 -> "${names[0]} is typing"
    else -> "${listed(names)} are typing"
}

/** What TalkBack reads for a row, in one breath. */
fun ChatRow.spoken(time: String, isMuted: Boolean, typing: String? = null): String {
    val people = picture?.takeIf { it.stack.size > 1 }?.let { it.stack.size + it.more }
    return listOfNotNull(
        name, time, typing ?: draft?.let { "Draft: ${it.preview}" } ?: previewLine, people?.let { "$it people" },
        "Pinned".takeIf { marks.pinned != null }, "Muted".takeIf { isMuted },
        if (unread > 0) "$unread unread" else "Unread".takeIf { marks.markedUnread }, networks.joinToString(" and ", transform = ::networkName),
    ).joinToString(", ")
}

/** Why a network's chats may be incomplete, and what still works; null when nothing is wrong or known to be. */
val ListedNetwork.notice: Pair<String, String>?
    get() {
        val title = when (state) {
            "connecting" -> "$label is connecting"
            "signed_out" -> if (reads) "$label sending paused" else "$label is signed out"
            "down" -> if (reads) "$label is read only" else "$label isn’t connected"
            else -> return null
        }
        val said = why.takeIf { source == "whatsapp" && state == "down" }
        return title to (said ?: if (reads) "You can still read your chats" else "New messages may be missing here")
    }

/** What action a network notice offers beside its title/detail (A205, `MessagingStore.swift` `reconnectPage`). */
sealed interface NetworkAction {
    data class Reconnect(val source: String, val label: String) : NetworkAction
    data class ShowPin(val ref: String, val label: String) : NetworkAction
    /** What only the computer can do: its missing permission, else the network's own setup. */
    data class ComputerStep(val step: MacStep, val isAccess: Boolean) : NetworkAction
}

/** A messaging network's own integration: a bridged one is `network:<name>`, iMessage `source:imessage`. */
private fun List<Integration>.ofNetwork(source: String): Integration? =
    firstOrNull { it.id == "network:$source" } ?: firstOrNull { it.id == "source:$source" }

/**
 * Decides whether a signed-out network offers Reconnect, Show sign-in PIN, or the computer's own step.
 * Returns null unless the network is `signed_out` and eligible, and for a step this computer doesn't offer (Windows has no Full Disk Access).
 */
fun ListedNetwork.reconnectAction(integrations: List<Integration>?, pinCardRef: String?, view: SettingsView?): NetworkAction? {
    if (state != "signed_out") return null
    val integration = integrations?.ofNetwork(source)
    fun step(id: String, isAccess: Boolean) = view?.macStep(id)?.takeIf { it.needsHim || it.status == MacStep.Status.Waiting }
        ?.let { NetworkAction.ComputerStep(it, isAccess) }
    return when {
        integration?.isStoppedByAccess == true -> step(FULL_DISK_ACCESS, isAccess = true)
        pinCardRef != null -> NetworkAction.ShowPin(pinCardRef, label)
        integration?.canReconnectFromPhone == true -> NetworkAction.Reconnect(source, label)
        integration != null -> step("network:$source", isAccess = false)
        else -> null
    }
}

/**
 * Resolves reach for `source`, preferring the open page's `chat.networkReach` for its head network
 * (`chat.ref` or `chat.merged.first()`) when absent from or fresher than the list (#5339).
 */
fun effectiveNetworkReach(
    source: String,
    chat: PageChat?,
    pageLoadedAt: Instant?,
    listNetworks: List<ListedNetwork>,
    listLoadedAt: Instant?,
): ListedNetwork? {
    val listed = listNetworks.firstOrNull { it.source == source }
    val pageReach = chat?.networkReach
    val head = chat?.headNetwork
    val listIsNewer = listLoadedAt != null && (pageLoadedAt == null || !pageLoadedAt.isAfter(listLoadedAt))
    if (source == head && pageReach != null && (!listIsNewer || listed == null)) {
        return ListedNetwork(
            source = source,
            label = listed?.label ?: networkName(source),
            state = pageReach.state,
            why = pageReach.why,
            reads = pageReach.reads,
            unread = listed?.unread ?: 0,
            notify = listed?.notify,
        )
    }
    return listed
}

/**
 * Networks shown in `ChatInfo`, preferring the page's own `chat.networkReach` for its head network when the list is
 * absent or older than the page read (matches Swift's `ChatPageStore.networkReach` / `networkNotices`).
 */
fun chatInfoNetworks(
    chat: PageChat,
    pageLoadedAt: Instant?,
    listNetworks: List<ListedNetwork>,
    listLoadedAt: Instant?,
): List<ListedNetwork> =
    chat.networks.mapNotNull { source ->
        effectiveNetworkReach(source, chat, pageLoadedAt, listNetworks, listLoadedAt)
    }

/** Notice title/detail adjusted when the matching integration is missing macOS Full Disk Access. */
fun ListedNetwork.noticeFor(integrations: List<Integration>?): Pair<String, String>? {
    val integration = integrations?.ofNetwork(source)
    if (state == "signed_out" && integration?.isStoppedByAccess == true) {
        return "$label needs access" to (why?.takeIf { it.isNotBlank() } ?: "Grant access in System Settings on your computer.")
    }
    return notice
}

/** Section heading in `ChatInfo`: `"Chat settings"` when read-receipts note is shown, else `"Only in Life"`. */
fun chatInfoHeading(receiptNote: String?): String = if (receiptNote != null) "Chat settings" else "Only in Life"

/** One distinct network's safe open-in-app link for a chat page header or `ChatInfo` (A234, `ChatPageBar.swift`). */
data class ChatNetworkOpen(val network: String, val open: ChatOpen)

/**
 * Safe open-in-app links for every distinct network on `chat`, newest first. Merged chats inspect every member's
 * own link (not just `firstOrNull()`); blank `sms:`/`imessage:` links without a safe fallback are excluded (#5377).
 */
fun chatOpenLinks(chat: PageChat): List<ChatNetworkOpen> {
    val merged = chat.merged
    if (merged != null) {
        val seen = mutableSetOf<String>()
        return merged.sortedByDescending { it.last.at }.mapNotNull { member ->
            val open = member.open ?: return@mapNotNull null
            if (open.openableUrl == null) return@mapNotNull null
            val network = sourceOf(member.ref)
            if (!seen.add(network)) return@mapNotNull null
            ChatNetworkOpen(network, open)
        }
    }
    val open = chat.open?.takeIf { it.openableUrl != null } ?: return emptyList()
    val network = chat.headNetwork ?: return emptyList()
    return listOf(ChatNetworkOpen(network, open))
}

/** Where tapping a chat page's title/head navigates (A235, `ChatPageHeading.swift`). */
sealed interface ChatHeadAction {
    data class OpenPerson(val personRef: String, val name: String?, val chatTarget: ChatTarget) : ChatHeadAction
    data object OpenChatInfo : ChatHeadAction
}

/** 1:1 chats with a known person/org open `PersonPage`; groups and unknown chats open `ChatInfo`. */
fun chatHeadAction(chat: PageChat?, target: ChatTarget, fallbackName: String? = null): ChatHeadAction {
    if (chat != null) {
        val person = if (!chat.isGroup) chat.person ?: chat.personNotify?.person else null
        return if (person != null) ChatHeadAction.OpenPerson(person, chat.name, target) else ChatHeadAction.OpenChatInfo
    }
    val person = target.person
    return if (person != null) ChatHeadAction.OpenPerson(person, fallbackName, target) else ChatHeadAction.OpenChatInfo
}

fun networkName(source: String): String = NETWORK_NAMES[source] ?: source.replaceFirstChar(Char::uppercase)

private val NETWORK_NAMES = BridgedNetworks.names + ("imessage" to "iMessage")
