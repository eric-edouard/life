package com.ericedouard.life.messaging

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.net.Uri
import android.text.format.DateFormat
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.net.toUri
import com.ericedouard.life.ChatNoticeActionReceiver
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.answers.wireInstant
import com.ericedouard.life.cards.isUnlockedSoon
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.push.NotificationSounds
import com.ericedouard.life.push.PushKind
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.ConcurrentHashMap

/** Shade sink for incoming chat message notifications (`chat/<pushId>` and `chat-result/<pushId>`). */
interface ChatNotices {
    fun post(payload: ChatNotificationPayload, level: PushLevel = PushLevel.ACTIVE, silent: Boolean = false)
    fun postStandIn(pushId: String, level: PushLevel = PushLevel.ACTIVE)
    fun showSending(pushId: String, chatRef: String, replyText: String)
    fun appendSentReply(pushId: String, replyText: String)
    fun postResult(
        pushId: String,
        chatRef: String,
        title: String,
        body: String,
        isActive: Boolean,
        unmuteTap: ChatNoticeTap? = null,
    )
    /** A button whose pairing is gone. Names no chat and no pairing, so a tap opens Life alone: that chat may be another's here. */
    fun postRefused(pushId: String, title: String, body: String)
    /** Removes active chat notifications ONLY — never wipes `chat-result/<pushId>` action error notices. */
    fun remove(pushIds: Set<String>)
    fun removeResult(pushId: String)
    /** Clears all chat notifications, result notices, and conversation shortcuts (unpair / Hide in Life). */
    fun clear()
}

/** One action button tapped on an incoming chat notification. */
data class ChatNoticeTap(
    val pairingId: String,
    val kind: Kind,
    val pushId: String,
    val chatRef: String,
    val newestMessageId: String? = null,
    val networkLabel: String? = null,
) {
    enum class Kind(val wire: String) {
        REPLY("reply"),
        MARK_READ("read"),
        MUTE_1H("mute-1h"),
        UNMUTE("unmute");

        companion object {
            fun of(wire: String): Kind? = entries.firstOrNull { it.wire == wire }
        }
    }

    val uri: Uri
        get() = Uri.Builder()
            .scheme(SCHEME)
            .authority(AUTHORITY)
            .appendPath(pairingId)
            .appendPath(kind.wire)
            .appendPath(pushId)
            .appendPath(chatRef)
            .apply {
                newestMessageId?.takeIf { it.isNotEmpty() }?.let { appendQueryParameter("msg", it) }
                networkLabel?.takeIf { it.isNotEmpty() }?.let { appendQueryParameter("label", it) }
            }
            .build()

    companion object {
        private const val SCHEME = "life-chat"
        private const val AUTHORITY = "action"

        fun of(uri: Uri): ChatNoticeTap? {
            if (uri.scheme != SCHEME || uri.authority != AUTHORITY) return null
            val parts = uri.pathSegments
            if (parts.size != 4) return null
            val kind = Kind.of(parts[1]) ?: return null
            return ChatNoticeTap(
                pairingId = parts[0],
                kind = kind,
                pushId = parts[2],
                chatRef = parts[3],
                newestMessageId = uri.getQueryParameter("msg")?.takeIf { it.isNotEmpty() },
                networkLabel = uri.getQueryParameter("label")?.takeIf { it.isNotEmpty() },
            )
        }
    }
}

/** Handles Reply, Mark as read, Mute 1h, and Unmute actions from Android chat notifications. */
class ChatNoticeActions(
    private val pairing: () -> String?,
    private val isLocked: () -> Boolean,
    private val notices: ChatNotices,
    private val sendReply: suspend (OwnerComposedMessage) -> ChatAnswerEnd,
    private val markRead: suspend (chatRef: ChatRef, newestMessage: MessageRef?) -> Boolean,
    private val setMutedUntil: suspend (chatRef: String, mutedUntil: String?) -> Boolean,
    private val clock: () -> HisClock,
    private val now: () -> Instant = Instant::now,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    private val busy = mutableSetOf<String>()

    suspend fun handle(tap: ChatNoticeTap, typedReply: String? = null) {
        if (pairing() != tap.pairingId) return sayRefused(tap, typedReply)
        val flight = "${tap.kind.wire}:${tap.pushId}"
        if (!busy.add(flight)) return
        try {
            val isUnlocked = isUnlockedSoon(isLocked, pause)
            if (pairing() != tap.pairingId) return sayRefused(tap, typedReply)
            if (!isUnlocked) {
                val words = typedReply?.trim()?.takeIf { it.isNotEmpty() }
                val detail = buildString {
                    append("Unlock your phone, then open Life to finish that.")
                    if (words != null) append("\nYou wrote: “$words”")
                }
                notices.postResult(tap.pushId, tap.chatRef, "Unlock required", detail, isActive = true)
                return
            }
            when (tap.kind) {
                ChatNoticeTap.Kind.REPLY -> handleReply(tap, typedReply)
                ChatNoticeTap.Kind.MARK_READ -> handleMarkRead(tap)
                ChatNoticeTap.Kind.MUTE_1H -> handleMute(tap)
                ChatNoticeTap.Kind.UNMUTE -> handleUnmute(tap)
            }
        } finally {
            busy -= flight
        }
    }

    private fun sayRefused(tap: ChatNoticeTap, typedReply: String?) {
        val (title, body) = refused(tap.kind, typedReply, isPaired = pairing() != null) ?: return
        notices.postRefused(tap.pushId, title, body)
    }

    /** The pairing changed while his reply was on its way: "Not sent" only when nothing can have gone. */
    private fun sayEndedElsewhere(tap: ChatNoticeTap, outcome: ChatAnswerEnd, text: String) {
        val state = (outcome as? ChatAnswerEnd.Answered)?.state ?: return sayRefused(tap, text)
        when {
            DraftDelivery.of(state) == DraftDelivery.Sent -> Unit
            mayHaveGone(state) -> notices.postRefused(
                tap.pushId,
                title = "May have gone",
                body = "Life’s pairing changed before this was confirmed. Check the chat before sending again.\nYou wrote: “$text”",
            )
            else -> sayRefused(tap, text)
        }
    }

    /** Only a failure proves an unconfirmed send stayed here: a pairing that changed during it ends it as `Idle`. */
    private fun mayHaveGone(state: ActionState): Boolean =
        state !is ActionState.Failed || state.failure.mayHaveHappened || DraftDelivery.of(state) is DraftDelivery.MayHaveGone

    private suspend fun handleReply(tap: ChatNoticeTap, typedReply: String?) {
        val text = typedReply?.trim().orEmpty()
        if (text.isEmpty()) return
        val chat = ChatRef.parse(tap.chatRef) ?: return
        val seenUpTo = tap.newestMessageId?.let(MessageRef::parse)
        notices.showSending(tap.pushId, tap.chatRef, text)
        val card = OwnerComposedMessage.create(
            chat = chat,
            bubbles = listOf(ComposerBubble.Outgoing(text, translation = null)),
            composed = listOf(ComposerBubble(text)),
            seenUpTo = seenUpTo,
        )
        val outcome = sendReply(card)
        if (pairing() != tap.pairingId) return sayEndedElsewhere(tap, outcome, text)
        when (outcome) {
            is ChatAnswerEnd.Answered -> {
                val state = outcome.state
                when {
                    DraftDelivery.of(state) == DraftDelivery.Sent -> notices.appendSentReply(tap.pushId, text)
                    mayHaveGone(state) -> {
                        val appLabel = tap.networkLabel?.takeIf { it.isNotBlank() } ?: "The app"
                        notices.remove(setOf(tap.pushId))
                        notices.postResult(
                            tap.pushId,
                            tap.chatRef,
                            title = "May have gone",
                            body = "It may have gone. $appLabel didn’t confirm it.",
                            isActive = true,
                        )
                    }
                    else -> {
                        val reason = (state as? ActionState.Failed)?.failure?.reason ?: "Open Life to check your reply."
                        notices.remove(setOf(tap.pushId))
                        notices.postResult(
                            tap.pushId,
                            tap.chatRef,
                            title = "Not sent",
                            body = "$reason\nYou wrote: “$text”",
                            isActive = true,
                        )
                    }
                }
            }
            is ChatAnswerEnd.NotAsked -> {
                notices.remove(setOf(tap.pushId))
                notices.postResult(
                    tap.pushId,
                    tap.chatRef,
                    title = "Not sent",
                    body = "${outcome.reason}\nYou wrote: “$text”",
                    isActive = true,
                )
            }
            ChatAnswerEnd.OutOfReach -> {
                notices.remove(setOf(tap.pushId))
                notices.postResult(
                    tap.pushId,
                    tap.chatRef,
                    title = "Not sent",
                    body = "Your computer isn’t answering.\nYou wrote: “$text”",
                    isActive = true,
                )
            }
        }
    }

    private suspend fun handleMarkRead(tap: ChatNoticeTap) {
        val chat = ChatRef.parse(tap.chatRef) ?: return
        val ok = markRead(chat, tap.newestMessageId?.let(MessageRef::parse))
        if (pairing() != tap.pairingId) return
        if (ok) {
            notices.remove(setOf(tap.pushId))
        } else {
            notices.postResult(
                tap.pushId,
                tap.chatRef,
                title = "Couldn’t mark as read",
                body = "Open Life to try again.",
                isActive = true,
            )
        }
    }

    private suspend fun handleMute(tap: ChatNoticeTap) {
        val until = now().plusSeconds(MUTE_HOUR_SECONDS)
        val ok = setMutedUntil(tap.chatRef, until.toString())
        if (pairing() != tap.pairingId) {
            if (!ok) sayRefused(tap, null)
            return
        }
        if (ok) {
            notices.remove(setOf(tap.pushId))
            val time = clock().time(until)
            notices.postResult(
                tap.pushId,
                tap.chatRef,
                title = "Muted until $time",
                body = "No notifications or reply drafts until then.",
                isActive = false,
                unmuteTap = tap.copy(kind = ChatNoticeTap.Kind.UNMUTE),
            )
        } else {
            notices.postResult(
                tap.pushId,
                tap.chatRef,
                title = "Couldn’t mute",
                body = "Open Life to try again.",
                isActive = true,
            )
        }
    }

    private suspend fun handleUnmute(tap: ChatNoticeTap) {
        val ok = setMutedUntil(tap.chatRef, null)
        if (pairing() != tap.pairingId) {
            if (!ok) sayRefused(tap, null)
            return
        }
        if (ok) {
            notices.removeResult(tap.pushId)
        } else {
            notices.postResult(
                tap.pushId,
                tap.chatRef,
                title = "Couldn’t unmute",
                body = "Open Life to try again.",
                isActive = true,
            )
        }
    }

    companion object {
        private const val MUTE_HOUR_SECONDS = 3_600L

        /** What a button says when its pairing is gone; null when nothing of his is lost. The iPhone's words (`ChatMessageNotification.refused`). */
        fun refused(kind: ChatNoticeTap.Kind, typed: String?, isPaired: Boolean): Pair<String, String>? {
            val why = if (isPaired) {
                "Life was paired again since this message came. Open its chat in Life to try again."
            } else {
                "Life couldn’t find its pairing with your computer. Open Life to check it."
            }
            return when (kind) {
                ChatNoticeTap.Kind.REPLY -> typed?.trim()?.takeIf { it.isNotEmpty() }?.let { "Not sent" to "$why\nYou wrote: “$it”" }
                ChatNoticeTap.Kind.MUTE_1H -> "Couldn’t mute" to why
                ChatNoticeTap.Kind.UNMUTE -> "Couldn’t unmute" to why
                ChatNoticeTap.Kind.MARK_READ -> null
            }
        }
    }
}

/** Android `NotificationCompat.MessagingStyle` shade renderer with long-lived conversation shortcuts. */
class SystemChatNotices(
    private val context: Context,
    private val pictureBitmap: (String) -> Bitmap? = { null },
    private val sounds: NotificationSounds? = null,
    private val pairing: () -> LifeCredentials?,
) : ChatNotices {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val payloads = ConcurrentHashMap<String, ChatNotificationPayload>()

    fun clock() = HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(context))

    override fun post(payload: ChatNotificationPayload, level: PushLevel, silent: Boolean) {
        postInternal(payload, level = level, silent = silent, subTextOverride = null, persist = true)
    }

    private fun postInternal(
        payload: ChatNotificationPayload,
        level: PushLevel,
        silent: Boolean,
        subTextOverride: String?,
        persist: Boolean,
    ) {
        val credentials = pairing() ?: return
        if (persist) payloads[payload.pushId] = payload
        val isQuiet = silent || payload.isAlreadyRead || level == PushLevel.PASSIVE
        val channelId = messageChannel(isQuiet, payload.sound)
        val openIntent = chatIntent(payload.chatRef, credentials)
        val openPending = PendingIntent.getActivity(
            context,
            payload.pushId.hashCode(),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val me = Person.Builder().setKey("me").setName("You").build()
        val style = NotificationCompat.MessagingStyle(me)
        // One person's chat is named by its sender: with a title of its own, Android opened up would name them twice.
        val title = ChatNotificationCopy.title(payload)
        if (payload.isGroup) style.setConversationTitle(title)
        style.setGroupConversation(payload.isGroup)
        val shown = payload.messages.takeLast(MAX_MESSAGES)
        for (msg in shown) {
            val sender = if (msg.fromMe) null else personOf(
                name = if (payload.isGroup) msg.senderName.ifBlank { payload.name } else title,
                initialsOf = if (payload.isGroup) msg.senderName.ifBlank { payload.name } else payload.name,
                pictureId = msg.senderPicture ?: payload.chatPicture?.oneID.takeIf { !payload.isGroup },
                isOrganization = !payload.isGroup && payload.partyKind == "organization",
            )
            val timestamp = wireInstant(msg.at)?.toEpochMilli() ?: System.currentTimeMillis()
            style.addMessage(ChatNotificationCopy.styleText(msg), timestamp, sender)
        }
        payload.reaction?.let { reaction ->
            val sender = personOf(
                name = if (payload.isGroup) reaction.senderName.ifBlank { payload.name } else title,
                initialsOf = if (payload.isGroup) reaction.senderName.ifBlank { payload.name } else payload.name,
                pictureId = payload.chatPicture?.oneID.takeIf { !payload.isGroup },
                isOrganization = !payload.isGroup && payload.partyKind == "organization",
            )
            val timestamp = wireInstant(reaction.at)?.toEpochMilli() ?: System.currentTimeMillis()
            style.addMessage(ChatNotificationCopy.formatReaction(reaction, isGroup = false), timestamp, sender)
        }

        val shortcutId = "$CHAT_TAG${payload.pushId}"
        val primaryPerson = personOf(
            name = payload.name,
            initialsOf = payload.name,
            pictureId = payload.chatPicture?.oneID,
            isOrganization = !payload.isGroup && payload.partyKind == "organization",
        )
        pushConversationShortcut(shortcutId, payload, primaryPerson, openIntent)

        val publicVersion = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle(title)
            .setContentText("New message")
            .build()

        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_mark)
            .setStyle(style)
            .setSubText(subTextOverride)
            .setContentIntent(openPending)
            .setAutoCancel(true)
            .setLocalOnly(true)
            .setOnlyAlertOnce(silent)
            .setSilent(silent || payload.isAlreadyRead)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setShortcutId(shortcutId)

        val newestId = payload.newestMessageRef?.description
        if (payload.canSend) {
            val replyTap = ChatNoticeTap(credentials.pairingId, ChatNoticeTap.Kind.REPLY, payload.pushId, payload.chatRef, newestId, payload.networkLabel)
            val replyIntent = Intent(context, ChatNoticeActionReceiver::class.java).setData(replyTap.uri)
            val replyPending = PendingIntent.getBroadcast(
                context,
                replyTap.uri.hashCode(),
                replyIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
            )
            val remoteInput = RemoteInput.Builder(KEY_REPLY_TEXT).setLabel("Reply").build()
            builder.addAction(
                NotificationCompat.Action.Builder(null, "Reply", replyPending)
                    .addRemoteInput(remoteInput)
                    .setAllowGeneratedReplies(false)
                    .setAuthenticationRequired(true)
                    .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                    .setShowsUserInterface(false)
                    .build(),
            )
        }
        if (!payload.isAlreadyRead) {
            val readTap = ChatNoticeTap(credentials.pairingId, ChatNoticeTap.Kind.MARK_READ, payload.pushId, payload.chatRef, newestId, payload.networkLabel)
            val readPending = PendingIntent.getBroadcast(
                context,
                readTap.uri.hashCode(),
                Intent(context, ChatNoticeActionReceiver::class.java).setData(readTap.uri),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            builder.addAction(
                NotificationCompat.Action.Builder(null, "Mark as read", readPending)
                    .setAuthenticationRequired(true)
                    .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
                    .setShowsUserInterface(false)
                    .build(),
            )
        }
        val muteTap = ChatNoticeTap(credentials.pairingId, ChatNoticeTap.Kind.MUTE_1H, payload.pushId, payload.chatRef, newestId, payload.networkLabel)
        val mutePending = PendingIntent.getBroadcast(
            context,
            muteTap.uri.hashCode(),
            Intent(context, ChatNoticeActionReceiver::class.java).setData(muteTap.uri),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        builder.addAction(
            NotificationCompat.Action.Builder(null, "Mute for 1 hour", mutePending)
                .setAuthenticationRequired(true)
                .setShowsUserInterface(false)
                .build(),
        )

        manager.notify("$CHAT_TAG${payload.pushId}", 0, builder.build())
    }

    private fun messageChannel(isQuiet: Boolean, own: String?): String {
        val ordinary = chatChannel(manager, isQuiet)
        if (isQuiet || sounds == null) return ordinary
        return sounds.channel(ordinary, sounds.soundOf(own, PushKind.CHAT_MESSAGE.wire))
    }

    override fun postStandIn(pushId: String, level: PushLevel) {
        val channelId = messageChannel(isQuiet = level == PushLevel.PASSIVE, own = null)
        val open = Intent(Intent.ACTION_VIEW, "life://open?screen=messaging".toUri(), context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val pending = PendingIntent.getActivity(
            context,
            pushId.hashCode(),
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle("New message")
            .setContentText("Open Life to read it.")
            .setContentIntent(pending)
            .setAutoCancel(true)
            .setLocalOnly(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .build()
        manager.notify("$CHAT_TAG$pushId", 0, notification)
    }

    override fun showSending(pushId: String, chatRef: String, replyText: String) {
        val held = payloads[pushId]
        if (held != null) {
            postInternal(held, level = PushLevel.PASSIVE, silent = true, subTextOverride = "Sending…", persist = false)
            return
        }
        val credentials = pairing() ?: return
        val channelId = chatChannel(manager, isQuiet = true)
        val openPending = PendingIntent.getActivity(
            context,
            pushId.hashCode(),
            chatIntent(chatRef, credentials),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle("Sending…")
            .setContentText(replyText)
            .setSubText("Sending…")
            .setContentIntent(openPending)
            .setAutoCancel(true)
            .setLocalOnly(true)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .build()
        manager.notify("$CHAT_TAG$pushId", 0, notification)
    }

    override fun appendSentReply(pushId: String, replyText: String) {
        val held = payloads[pushId] ?: run {
            manager.cancel("$CHAT_TAG$pushId", 0)
            return
        }
        val mine = ChatNotificationMessage(
            at = Instant.now().toString(),
            fromMe = true,
            id = "local-sent-${System.currentTimeMillis()}",
            kind = "text",
            senderName = "You",
            text = replyText,
        )
        val updated = held.copy(
            messages = (held.messages + mine).takeLast(MAX_MESSAGES),
            unreadNewCount = 0,
            isAlreadyRead = true,
            reaction = null,
        )
        post(updated, PushLevel.PASSIVE, silent = true)
    }

    override fun postResult(
        pushId: String,
        chatRef: String,
        title: String,
        body: String,
        isActive: Boolean,
        unmuteTap: ChatNoticeTap?,
    ) {
        val credentials = pairing() ?: return
        showResult(pushId, title, body, isActive, chatIntent(chatRef, credentials), unmuteTap)
    }

    override fun postRefused(pushId: String, title: String, body: String) =
        showResult(pushId, title, body, isActive = true, open = Intent(context, MainActivity::class.java))

    private fun showResult(
        pushId: String,
        title: String,
        body: String,
        isActive: Boolean,
        open: Intent,
        unmuteTap: ChatNoticeTap? = null,
    ) {
        val channelId = chatChannel(manager, isQuiet = !isActive)
        val openPending = PendingIntent.getActivity(
            context,
            "$RESULT_TAG$pushId".hashCode(),
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(openPending)
            .setAutoCancel(true)
            .setLocalOnly(true)
            .setSilent(!isActive)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        if (unmuteTap != null) {
            val unmutePending = PendingIntent.getBroadcast(
                context,
                unmuteTap.uri.hashCode(),
                Intent(context, ChatNoticeActionReceiver::class.java).setData(unmuteTap.uri),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            builder.addAction(
                NotificationCompat.Action.Builder(null, "Unmute", unmutePending)
                    .setAuthenticationRequired(true)
                    .setShowsUserInterface(false)
                    .build(),
            )
        }
        manager.notify("$RESULT_TAG$pushId", 0, builder.build())
    }

    override fun remove(pushIds: Set<String>) {
        for (id in pushIds) {
            payloads.remove(id)
            manager.cancel("$CHAT_TAG$id", 0)
        }
    }

    override fun removeResult(pushId: String) {
        manager.cancel("$RESULT_TAG$pushId", 0)
    }

    override fun clear() {
        payloads.clear()
        manager.activeNotifications
            .filter { it.tag?.startsWith(CHAT_TAG) == true || it.tag?.startsWith(RESULT_TAG) == true }
            .forEach { manager.cancel(it.tag, it.id) }
        val ids = runCatching {
            ShortcutManagerCompat.getShortcuts(
                context,
                ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED,
            ).map { it.id }.filter { it.startsWith(CHAT_TAG) }
        }.getOrDefault(emptyList())
        if (ids.isNotEmpty()) {
            runCatching { ShortcutManagerCompat.removeDynamicShortcuts(context, ids) }
            runCatching { ShortcutManagerCompat.removeLongLivedShortcuts(context, ids) }
        }
    }

    private fun pushConversationShortcut(
        shortcutId: String,
        payload: ChatNotificationPayload,
        person: Person,
        openIntent: Intent,
    ) {
        runCatching {
            val builder = ShortcutInfoCompat.Builder(context, shortcutId)
                .setShortLabel(ChatNotificationCopy.title(payload))
                .setLongLived(true)
                .setPerson(person)
                .setIntent(openIntent)
            person.icon?.let(builder::setIcon)
            ShortcutManagerCompat.pushDynamicShortcut(context, builder.build())
        }
    }

    /** [initialsOf]: whose initials stand in for a missing picture; [name] may be a title ("Nora on WhatsApp"). */
    private fun personOf(name: String, initialsOf: String, pictureId: String?, isOrganization: Boolean): Person {
        val raw = pictureId?.let(pictureBitmap)
        val bitmap = if (raw != null) shapedAvatar(raw, isOrganization) else initialsAvatar(initialsOf, isOrganization)
        return Person.Builder()
            .setKey("sender:$name:${pictureId.orEmpty()}")
            .setName(name)
            .apply { bitmap?.let { setIcon(IconCompat.createWithBitmap(it)) } }
            .build()
    }

    private fun chatIntent(chatRef: String, credentials: LifeCredentials): Intent {
        val link = "life://open?ref=${Uri.encode(chatRef)}&life=${Uri.encode(credentials.endpoint.origin)}&client=${Uri.encode(credentials.endpoint.clientId)}"
        return Intent(Intent.ACTION_VIEW, link.toUri(), context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }

    private fun shapedAvatar(source: Bitmap, isOrganization: Boolean): Bitmap? {
        val side = minOf(source.width, source.height, AVATAR_PX)
        if (side <= 0) return null
        val output = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val rect = RectF(0f, 0f, side.toFloat(), side.toFloat())
        if (isOrganization) canvas.drawRoundRect(rect, side * 0.22f, side * 0.22f, paint) else canvas.drawOval(rect, paint)
        paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
        val crop = minOf(source.width, source.height)
        val left = (source.width - crop) / 2
        val top = (source.height - crop) / 2
        canvas.drawBitmap(source, Rect(left, top, left + crop, top + crop), Rect(0, 0, side, side), paint)
        return output
    }

    private fun initialsAvatar(name: String, isOrganization: Boolean): Bitmap {
        val initials = name.trim().split(Regex("\\s+")).mapNotNull { it.firstOrNull()?.uppercaseChar() }.take(2).joinToString("").ifEmpty { "?" }
        val bitmap = Bitmap.createBitmap(AVATAR_PX, AVATAR_PX, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF2B2B2E.toInt() }
        val rect = RectF(0f, 0f, AVATAR_PX.toFloat(), AVATAR_PX.toFloat())
        if (isOrganization) canvas.drawRoundRect(rect, AVATAR_PX * 0.22f, AVATAR_PX * 0.22f, bg) else canvas.drawOval(rect, bg)
        val fg = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0xFFF5F1EB.toInt()
            textSize = AVATAR_PX * 0.42f
            textAlign = Paint.Align.CENTER
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        }
        val baseline = AVATAR_PX / 2f - (fg.descent() + fg.ascent()) / 2f
        canvas.drawText(initials, AVATAR_PX / 2f, baseline, fg)
        return bitmap
    }

    companion object {
        const val KEY_REPLY_TEXT = "life.chat.reply"
        const val CHANNEL_MESSAGES = "messages"
        const val CHANNEL_MESSAGES_QUIET = "messages-quiet"
        const val CHAT_TAG = "chat/"
        const val RESULT_TAG = "chat-result/"
        private const val MAX_MESSAGES = 6
        private const val AVATAR_PX = 144
    }
}

/** Registers and returns the Android notification channel for incoming messages (`messages` or `messages-quiet`). */
internal fun chatChannel(manager: NotificationManager, isQuiet: Boolean): String {
    val id = if (isQuiet) SystemChatNotices.CHANNEL_MESSAGES_QUIET else SystemChatNotices.CHANNEL_MESSAGES
    val name = if (isQuiet) "Messages, quietly" else "Messages"
    val importance = if (isQuiet) NotificationManager.IMPORTANCE_LOW else NotificationManager.IMPORTANCE_HIGH
    manager.createNotificationChannel(NotificationChannel(id, name, importance))
    return id
}
