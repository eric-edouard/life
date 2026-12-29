package com.ericedouard.life.push

import java.time.Duration
import java.time.Instant

/**
 * One foreground presentation decision per notification delivery (Swift `ForegroundNotificationRouter`, `#5384`):
 * - System foreground banners are suppressed in favour of inline updates or at most one deduplicated toast.
 * - Visible destinations update inline with no toast.
 * - Reminders keep sounding in case the owner isn't looking.
 * - Mismatched pairings and `#5468` hidden subjects are suppressed before any toast is posted.
 */
class ForegroundNotificationRouter(private val dedupeWindow: Duration = Duration.ofSeconds(60)) {
    sealed interface Route {
        data class Thread(val pushId: String? = null, val entryId: Int? = null) : Route
        data class RequestForOwner(val pushId: String, val cardRef: String? = null) : Route
        data class Appointment(val pushId: String) : Route
        data class ExactAlert(val pushId: String) : Route
        data class ChatMessage(val pushId: String, val chatRef: String, val newestMessageId: String? = null) : Route
        data object Pendant : Route
        data object HostUpdate : Route
        data object HostMove : Route
        data object Removed : Route
    }

    enum class ToastKind { DraftReady, Card, Reminder, HeyLife, Appointment, ExactAlert, ChatMessage, Pendant, HostUpdate, Other }

    data class Event(
        val identifier: String,
        val title: String,
        val subtitle: String = "",
        val body: String = "",
        val route: Route? = null,
        val kind: String? = null,
        val cardRef: String? = null,
        val cardVersion: String? = null,
        val reminderId: String? = null,
        val isLocalRing: Boolean = false,
        val isHeyLifeLocal: Boolean = false,
        val isMacReach: Boolean = false,
        val isResultReplacement: Boolean = false,
        val isDraftReady: Boolean = false,
        val isQuiet: Boolean = false,
        val isPairingMismatched: Boolean = false,
        val isHiddenSubject: Boolean = false,
    )

    data class Context(
        val isOnMainThread: Boolean = false,
        val isChatDestinationVisible: Boolean = false,
        val isMessagingListVisible: Boolean = false,
        val visibleChatRef: String? = null,
        val isCardDestinationVisible: Boolean = false,
        val isPendantVisible: Boolean = false,
        val isHostUpdatesVisible: Boolean = false,
        val isSpokenListeningToastShown: Boolean = false,
        val didShowInlineRing: Boolean = false,
    )

    data class ToastSpec(
        val subjectKey: String,
        val kind: ToastKind,
        val title: String,
        val detail: String?,
        val route: Route?,
    )

    data class Decision(
        val shouldPlaySystemSound: Boolean,
        val toast: ToastSpec?,
        val isDuplicate: Boolean = false,
    ) {
        companion object {
            val SILENT = Decision(shouldPlaySystemSound = false, toast = null, isDuplicate = false)
            val DUPLICATE = Decision(shouldPlaySystemSound = false, toast = null, isDuplicate = true)
        }
    }

    private val seen = mutableMapOf<String, Instant>()

    fun reset() = seen.clear()

    fun decide(event: Event, context: Context, now: Instant): Decision {
        prune(now)
        if (event.isResultReplacement || event.isPairingMismatched || event.isHiddenSubject ||
            event.isMacReach || event.isHeyLifeLocal
        ) {
            return Decision.SILENT
        }
        event.reminderId?.let { reminderId ->
            val key = "reminder:$reminderId"
            if (!markIfNew(key, now)) return Decision.DUPLICATE
            val isVisibleInline = if (event.isLocalRing) context.isOnMainThread && context.didShowInlineRing else context.isOnMainThread
            val toast = if (isVisibleInline) null else makeToast(event, key, ToastKind.Reminder)
            return Decision(shouldPlaySystemSound = true, toast = toast)
        }
        return when (val route = event.route) {
            is Route.Thread -> {
                val keyPart = route.pushId ?: event.identifier
                val dedupeKey = "thread:$keyPart:${event.kind ?: "thread"}"
                if (!markIfNew(dedupeKey, now)) return Decision.DUPLICATE
                val isAlreadyShown = context.isOnMainThread || (event.kind == PushKind.HEARD.wire && context.isSpokenListeningToastShown)
                val toast = if (isAlreadyShown) null else makeToast(event, "thread:$keyPart", ToastKind.HeyLife)
                Decision(shouldPlaySystemSound = false, toast = toast)
            }
            is Route.RequestForOwner -> {
                val dedupeKey = "card:${route.pushId}:${event.cardVersion.orEmpty()}"
                if (!markIfNew(dedupeKey, now)) return Decision.DUPLICATE
                val isVisibleInline = context.isChatDestinationVisible || context.isCardDestinationVisible
                val kind = if (event.isDraftReady) ToastKind.DraftReady else ToastKind.Card
                val toast = if (isVisibleInline) null else makeToast(event, "card:${event.cardRef ?: route.cardRef ?: route.pushId}", kind)
                Decision(shouldPlaySystemSound = false, toast = toast)
            }
            Route.Pendant -> {
                val dedupeKey = "pendant:${event.identifier}:${event.title}:${event.body}"
                if (!markIfNew(dedupeKey, now)) return Decision.DUPLICATE
                val toast = if (context.isPendantVisible) null else makeToast(event, "pendant:${event.identifier}", ToastKind.Pendant)
                Decision(shouldPlaySystemSound = false, toast = toast)
            }
            Route.HostUpdate -> {
                val dedupeKey = "hostUpdate:${event.title}"
                if (!markIfNew(dedupeKey, now)) return Decision.DUPLICATE
                val toast = if (context.isHostUpdatesVisible || context.isOnMainThread) null else makeToast(event, "hostUpdate", ToastKind.HostUpdate)
                Decision(shouldPlaySystemSound = false, toast = toast)
            }
            Route.HostMove -> {
                val dedupeKey = "hostMove:${event.title}"
                if (!markIfNew(dedupeKey, now)) return Decision.DUPLICATE
                Decision(shouldPlaySystemSound = false, toast = makeToast(event, "hostMove", ToastKind.HostUpdate))
            }
            is Route.Appointment -> {
                val key = "appointment:${route.pushId}"
                if (!markIfNew(key, now)) return Decision.DUPLICATE
                Decision(shouldPlaySystemSound = false, toast = makeToast(event, key, ToastKind.Appointment))
            }
            is Route.ExactAlert -> {
                val key = "exactAlert:${route.pushId}"
                if (!markIfNew(key, now)) return Decision.DUPLICATE
                Decision(shouldPlaySystemSound = false, toast = makeToast(event, key, ToastKind.ExactAlert))
            }
            is Route.ChatMessage -> {
                val dedupeKey = "chat:${route.pushId}:${route.newestMessageId.orEmpty()}"
                if (!markIfNew(dedupeKey, now)) return Decision.DUPLICATE
                if (event.isQuiet) return Decision.SILENT
                val isVisibleInline = context.isMessagingListVisible ||
                    context.isChatDestinationVisible ||
                    (context.visibleChatRef != null && context.visibleChatRef == route.chatRef)
                val toast = if (isVisibleInline) null else makeToast(event, "chat:${route.pushId}", ToastKind.ChatMessage)
                Decision(shouldPlaySystemSound = false, toast = toast)
            }
            Route.Removed -> Decision.SILENT
            null -> {
                val dedupeKey = "other:${event.identifier}:${event.title}:${event.body}"
                if (!markIfNew(dedupeKey, now)) return Decision.DUPLICATE
                Decision(shouldPlaySystemSound = false, toast = makeToast(event, "other:${event.identifier}", ToastKind.Other))
            }
        }
    }

    private fun prune(now: Instant) {
        val cutoff = now.minus(dedupeWindow)
        seen.entries.removeAll { it.value.isBefore(cutoff) }
    }

    private fun markIfNew(key: String, now: Instant): Boolean {
        val previous = seen[key]
        if (previous != null && Duration.between(previous, now) < dedupeWindow) return false
        if (seen.size >= MAX_SEEN) {
            seen.minByOrNull { it.value }?.key?.let(seen::remove)
        }
        seen[key] = now
        return true
    }

    private fun makeToast(event: Event, subjectKey: String, kind: ToastKind): ToastSpec? {
        val trimmedTitle = event.title.trim()
        val firstBodyLine = event.body.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }
        val title = trimmedTitle.ifEmpty { if (kind == ToastKind.DraftReady) "Draft ready" else firstBodyLine.orEmpty() }
        if (title.isEmpty()) return null
        val trimmedSubtitle = event.subtitle.trim()
        val detail = when {
            trimmedSubtitle.isNotEmpty() && trimmedSubtitle != title -> trimmedSubtitle
            kind != ToastKind.DraftReady && trimmedTitle.isNotEmpty() && firstBodyLine != null && firstBodyLine != title -> firstBodyLine
            else -> null
        }
        return ToastSpec(subjectKey, kind, title, detail, event.route)
    }

    private companion object {
        const val MAX_SEEN = 64
    }
}
