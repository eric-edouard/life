package com.ericedouard.life.push

import com.ericedouard.life.answers.PushLevel

/** What a push is about, and the fixed words that stand for it while the phone cannot read the real ones: the iPhone's
 * (`ALERTS`, `apps/push-relay/apns-request.ts`), kept here because none go through Google. */
enum class PushKind(val wire: String, val title: String = "", val body: String = "", val about: About = About.Other) {
    CARD("requestForOwner.new", "Life needs your answer", "Tap to see what it asks.", About.Card),
    ANSWERED("thread.answered", "Life answered you", "Tap to read the answer.", About.Answer),
    FAILED("thread.failed", "Life couldn’t finish this", "Open Life to see what happened.", About.Answer),
    HEARD("thread.heard", "Life heard you", "On it.", About.Ask),
    APPOINTMENT("calendar.added", "Life", "Added to your calendar"),
    EXACT_ALERT("exactAlert.matched", "Life alert", "Open Life to see what matched."),
    COMPUTER_UPDATE("hostUpdate.available", "Life update ready", "Tap to see what’s new and update your computer."),
    HOST_MOVING("hostMove.started", "Moving your Life", "Open Life to connect your new computer."),
    NOTIFICATIONS_TEST("notifications.test", "Notifications work", "This is how Life reaches you."),
    PENDANT_WAITS("voice.waiting", "Open Life", "Your Pendant has audio waiting to sync."),
    CHAT_MESSAGE("chat.message", "New message", "Open Life to read it."),

    /** Cards answered or withdrawn elsewhere: their notifications go, nothing is shown. */
    REMOVED("requestsForOwner.removed"),
    /** Chat notifications read, muted, or dismissed elsewhere: their notifications go, nothing is shown. */
    CHAT_MESSAGES_REMOVED("chat.messages.removed");

    enum class About { Card, Answer, Ask, Other }

    /** Whether his thread holds its real words, which the phone reads and shows instead (`tellNews`). */
    val isRead get() = about == About.Card || about == About.Answer

    /** Whether the thread in front shows it by itself. */
    val isInThread get() = isRead || about == About.Ask

    /** Closed `developer-reporting.ts` `push_event.kind` category. */
    val telemetryKind: String
        get() = when (this) {
            CARD -> "card"
            ANSWERED, FAILED, HEARD -> "ask"
            APPOINTMENT, EXACT_ALERT -> "reminder"
            COMPUTER_UPDATE, HOST_MOVING, PENDANT_WAITS, CHAT_MESSAGE -> "news"
            NOTIFICATIONS_TEST, REMOVED, CHAT_MESSAGES_REMOVED -> "other"
        }
}

/** One push, as Google brings it (`fcmMessageOf`, `apps/push-relay/fcm-request.ts`): a kind, a level and opaque ids, never a word. */
data class Push(val kind: PushKind, val pushId: String? = null, val level: PushLevel? = null, val removed: Set<String> = emptySet()) {
    companion object {
        private val ID = Regex("[0-9a-f]{16}")

        /** Null: a kind this version does not know, or not a push of Life's. */
        fun of(data: Map<String, String>): Push? {
            val kind = PushKind.entries.firstOrNull { it.wire == data["kind"] } ?: return null
            val pushId = data["pushId"]?.takeIf(ID::matches)
            val removed = data["removed"].orEmpty().split(',').filter(ID::matches).toSet()
            if ((kind.isInThread || kind == PushKind.CHAT_MESSAGE) && pushId == null) return null
            if ((kind == PushKind.REMOVED || kind == PushKind.CHAT_MESSAGES_REMOVED) && removed.isEmpty()) return null
            return Push(kind, pushId, PushLevel.entries.firstOrNull { it.wire == data["level"] }, removed)
        }
    }
}
