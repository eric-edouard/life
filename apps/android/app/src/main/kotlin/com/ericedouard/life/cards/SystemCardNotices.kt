package com.ericedouard.life.cards

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.text.StaticLayout
import android.text.TextPaint
import android.text.format.DateFormat
import android.util.TypedValue
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.answers.CardNotification
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.SaidOutcome
import com.ericedouard.life.connector.LifeCredentials
import java.time.ZoneId

/** The cards' notifications in Android's shade: a tap opens the card, a button answers it (`CardTapReceiver`). */
class SystemCardNotices(private val context: Context, private val pairing: () -> LifeCredentials?) : CardNotices {
    private val manager = context.getSystemService(NotificationManager::class.java)

    fun clock() = HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(context))

    override fun post(ask: RequestThreadItem, isUpdate: Boolean) {
        val card = ask.card ?: return
        val level = ask.pushLevel ?: return
        val credentials = pairing() ?: return
        val body = CardNotification.body(card)
        val stack = STACK + (card.matter?.id ?: "life-requests-for-owner")
        val post = builder(level, stack, open(card.ref, credentials))
            .setContentTitle(CardNotification.title(card))
            .setSubText(CardNotification.subtitle(card, clock()).ifEmpty { null })
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setOnlyAlertOnce(isUpdate)
        ask.at?.let { post.setWhen(it.toEpochMilli()).setShowWhen(true) }
        post.extras.putString(VERSION, card.cardVersion)
        for (action in CardNotification.actions(card, isWhole = fits(body))) {
            post.addAction(button(action, CardTap(credentials.pairingId, card.ref, card.cardVersion, action.id)))
        }
        show(card.ref, stack, post)
    }

    override fun say(ref: String, outcome: SaidOutcome) {
        val credentials = pairing() ?: return
        val stack = active().firstOrNull { it.tag == CARD + ref }?.notification?.group ?: (STACK + "life-requests-for-owner")
        show(
            ref, stack,
            builder(PushLevel.PASSIVE, stack, open(ref, credentials)).setContentTitle(outcome.word).setContentText(outcome.line)
                .setStyle(Notification.BigTextStyle().bigText(outcome.line)).setOnlyAlertOnce(true),
        )
    }

    override fun asking(): Map<String, String> = active().mapNotNull { shown ->
        val version = shown.notification.extras.getString(VERSION)
        if (version == null || !shown.tag.startsWith(CARD)) null else shown.tag.removePrefix(CARD) to version
    }.toMap()

    override fun remove(ref: String) {
        val shown = active()
        val stack = shown.firstOrNull { it.tag == CARD + ref }?.notification?.group
        manager.cancel(CARD + ref, 0)
        if (stack != null && shown.none { it.tag.startsWith(CARD) && it.tag != CARD + ref && it.notification.group == stack }) manager.cancel(stack, 0)
    }

    override fun clear() = active().forEach { manager.cancel(it.tag, 0) }

    private fun active() = manager.activeNotifications.filter { it.tag?.startsWith(CARD) == true || it.tag?.startsWith(STACK) == true }

    /** With the head Android stacks a matter's cards under; alone, the card shows by itself. */
    private fun show(ref: String, stack: String, post: Notification.Builder) {
        val thread = PendingIntent.getActivity(context, 0, view("life://open?screen=thread"), PendingIntent.FLAG_IMMUTABLE)
        manager.notify(stack, 0, builder(PushLevel.PASSIVE, stack, thread).setGroupSummary(true).setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN).build())
        manager.notify(CARD + ref, 0, post.build())
    }

    /** On this phone alone: a card's words never go to a watch, which could pass by Google. */
    private fun builder(level: PushLevel, stack: String, open: PendingIntent) = Notification.Builder(context, channel(level))
        .setSmallIcon(R.drawable.ic_mark).setContentIntent(open).setAutoCancel(true).setGroup(stack).setLocalOnly(true)
        // What a lock screen that hides sensitive content shows: none of the card's words, and no button.
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setPublicVersion(Notification.Builder(context, channel(level)).setSmallIcon(R.drawable.ic_mark).setContentTitle("A card from Life").build())

    /** One per loudness, so each is his to change in Android's settings, Do Not Disturb included. */
    private fun channel(level: PushLevel): String {
        val (name, importance) = when (level) {
            PushLevel.NONE, PushLevel.PASSIVE -> "Needs you, quietly" to NotificationManager.IMPORTANCE_LOW
            PushLevel.ACTIVE -> "Needs you" to NotificationManager.IMPORTANCE_DEFAULT
            PushLevel.TIME_SENSITIVE -> "Needs you now" to NotificationManager.IMPORTANCE_HIGH
        }
        return "card-${level.wire}".also { manager.createNotificationChannel(NotificationChannel(it, name, importance)) }
    }

    private fun button(action: CardNotification.Action, tap: CardTap): Notification.Action {
        val intent = Intent(context, CardTapReceiver::class.java).setData(tap.uri)
        val isReply = action.id == CardNotification.REPLY
        // Android writes his words into the intent, so that one alone may change.
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (isReply) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE
        val button = Notification.Action.Builder(null, action.label, PendingIntent.getBroadcast(context, 0, intent, flags))
            .setAuthenticationRequired(action.id != CardNotification.LATER)
            // Words Android would suggest are not his.
            .setAllowGeneratedReplies(false)
        if (isReply) button.addRemoteInput(RemoteInput.Builder(WORDS).setLabel("Your words").build())
        return button.build()
    }

    /** The card in the app, stamped with the pairing it is of. */
    private fun open(ref: String, credentials: LifeCredentials): PendingIntent {
        val stamp = listOf("ref" to ref, "life" to credentials.endpoint.origin, "client" to credentials.endpoint.clientId)
        val link = "life://open?" + stamp.joinToString("&") { (name, value) -> "$name=${Uri.encode(value)}" }
        return PendingIntent.getActivity(context, 0, view(link), PendingIntent.FLAG_IMMUTABLE)
    }

    private fun view(link: String) = Intent(Intent.ACTION_VIEW, link.toUri(), context, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)

    /** Whether Android's expanded notification shows all of `body`: past its room it cuts the words without a sign he
     * could rely on. Measured in his text size, in less room than any phone gives (a folded one too). */
    private fun fits(body: String): Boolean {
        val metrics = context.resources.displayMetrics
        fun px(unit: Int, value: Float) = TypedValue.applyDimension(unit, value, metrics)
        val paint = TextPaint().apply { textSize = px(TypedValue.COMPLEX_UNIT_SP, 14f) }
        val screen = context.resources.configuration.smallestScreenWidthDp.coerceIn(200, 360)
        val width = px(TypedValue.COMPLEX_UNIT_DIP, screen - 96f).toInt()
        val drawn = StaticLayout.Builder.obtain(body, 0, body.length, paint, width).build()
        return drawn.lineCount <= MOST_LINES && drawn.height <= px(TypedValue.COMPLEX_UNIT_DIP, 180f)
    }

    companion object {
        const val WORDS = "words"
        private const val CARD = "card/"
        private const val STACK = "cards/"
        private const val VERSION = "life.cardVersion"
        private const val MOST_LINES = 8
    }
}

/** All a tap is, in its intent's address: two taps never share one, so none is ever answered with another's version. */
val CardTap.uri: Uri
    get() = Uri.Builder().scheme("life-card").authority("tap").appendPath(pairingId).appendPath(ref).appendPath(version).appendPath(action).build()

fun CardTap.Companion.of(uri: Uri): CardTap? =
    uri.pathSegments.takeIf { uri.scheme == "life-card" && it.size == 4 }?.let { (pairingId, ref, version, action) -> CardTap(pairingId, ref, version, action) }
