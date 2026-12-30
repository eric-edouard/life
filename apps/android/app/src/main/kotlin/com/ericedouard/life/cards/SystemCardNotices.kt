package com.ericedouard.life.cards

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.RectF
import android.net.Uri
import android.text.StaticLayout
import android.text.TextPaint
import android.text.format.DateFormat
import android.util.TypedValue
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.answers.CardNotification
import com.ericedouard.life.answers.DraftReadyNotification
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.SaidOutcome
import com.ericedouard.life.answers.payCode
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.push.NotificationSounds
import com.ericedouard.life.push.NotificationWordingStore
import com.ericedouard.life.push.PushKind
import com.ericedouard.life.push.StandIns
import com.ericedouard.life.ui.qrSquares
import java.time.ZoneId
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * The cards' notifications in Android's shade: a tap opens the card, a button answers it (`CardTapReceiver`). The one with
 * buttons never makes a sound nor pops up, whatever its channel: a banner cuts the words to one line and still draws
 * every button under them, its own layout given or not. What alerts is a second one beside it, with no button, gone in seconds.
 */
class SystemCardNotices(
    private val context: Context,
    private val standIns: StandIns,
    private val wording: NotificationWordingStore? = null,
    private val sounds: NotificationSounds? = null,
    private val faceBitmap: (Party) -> Bitmap? = { null },
    private val pairing: () -> LifeCredentials?,
) : CardNotices {
    private val manager = context.getSystemService(NotificationManager::class.java)

    fun clock() = HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(context))

    override fun post(ask: RequestThreadItem, alerts: Boolean) {
        val card = ask.card ?: return
        val level = ask.pushLevel ?: return
        val credentials = pairing() ?: return
        val isDraftReady = CardNotification.isDraftReady(card)
        val template = if (isDraftReady) {
            wording?.read(PushKind.CARD.wire, credentials.endpoint.origin, credentials.endpoint.clientId, isDraftReady = true)
        } else null
        val usualTitle = CardNotification.title(card)
        val title = CardNotification.displayTitle(card, template?.titleOf(usualTitle))
        val body = CardNotification.body(card)
        val isWhole = fits(body)
        val summary = CardNotification.summary(card, isWhole)
        val openIntent = open(card.ref, credentials)
        val stack = STACK + (card.matter?.id ?: "life-requests-for-owner")
        val qrBitmap = card.payCode?.takeIf { isWhole }?.let { renderQrBitmap(it.payload) }
        // Keep BigTextStyle even for payment QR cards so expanded multi-line details (IBAN, amount, recipient) stay visible.
        val style: Notification.Style = Notification.BigTextStyle().bigText(body).apply {
            if (summary != null) setSummaryText(summary)
        }
        val post = builder(level, stack, openIntent)
            .setContentTitle(title)
            .setSubText(CardNotification.subtitle(card, clock()).ifEmpty { null })
            .setContentText(body)
            .setStyle(style)
        // C165: show QR bitmap as large icon for payment cards, else cached face picture for the single party.
        if (qrBitmap != null) {
            post.setLargeIcon(qrBitmap)
        } else {
            CardNotification.concernedParty(card)?.let { party ->
                faceBitmap(party)?.let { raw ->
                    shapedFace(raw, isOrganization = party.kind == Party.Kind.ORGANIZATION)?.let(post::setLargeIcon)
                }
            }
        }
        ask.at?.let { post.setWhen(it.toEpochMilli()).setShowWhen(true) }
        post.extras.putString(VERSION, card.cardVersion)
        post.extras.putString(PUSH_ID, card.pushId)
        CardNotification.draftReadyKept(card)?.let { kept ->
            post.extras.putString(
                DraftReadyNotification.KEPT_KEY,
                """{"digest":"${kept.digest}","isSendable":${kept.isSendable && isWhole}}""",
            )
        }
        for (action in CardNotification.actions(card, isWhole = isWhole).take(MOST_ACTIONS)) {
            post.addAction(button(action, CardTap(credentials.pairingId, card.ref, card.cardVersion, action.id), openIntent))
        }
        // Its push was heard already, in fixed words.
        val isHeard = standIns.take { it.kind == PushKind.CARD && it.pushId == card.pushId }
        show(card.ref, stack, post)
        if (alerts && !isHeard && level > PushLevel.PASSIVE) {
            val sound = sounds?.soundOf(card.sound, PushKind.CARD.wire, isDraftReady)
            manager.notify(
                ALERT + card.ref, 0,
                builder(sounds?.channel(channel(level), sound) ?: channel(level), openIntent).setContentTitle(title).setContentText(body).setTimeoutAfter(ALERT_MILLIS).build(),
            )
        }
    }

    override fun say(ref: String, outcome: SaidOutcome, isUnderWay: Boolean) {
        val credentials = pairing() ?: return
        val stack = active().firstOrNull { it.tag == CARD + ref }?.notification?.group ?: (STACK + "life-requests-for-owner")
        val post = builder(PushLevel.PASSIVE, stack, open(ref, credentials)).setContentTitle(outcome.word).setContentText(outcome.line)
            .setStyle(Notification.BigTextStyle().bigText(outcome.line))
        if (isUnderWay) post.extras.putString(VERSION, CardNotices.UNDER_WAY)
        manager.cancel(ALERT + ref, 0)
        show(ref, stack, post)
    }

    override fun asking(): Map<String, String> = active().mapNotNull { shown ->
        val version = shown.notification.extras.getString(VERSION)
        if (version == null || !shown.tag.startsWith(CARD)) null else shown.tag.removePrefix(CARD) to version
    }.toMap()

    override fun draftReadyKept(ref: String): DraftReadyNotification.Kept? =
        parseDraftReadyKept(active().firstOrNull { it.tag == CARD + ref }?.notification?.extras?.getString(DraftReadyNotification.KEPT_KEY))

    override fun remove(refs: Set<String>) {
        val (gone, left) = active().filter { it.tag.startsWith(CARD) }.partition { it.tag.removePrefix(CARD) in refs }
        for (ref in refs) {
            manager.cancel(CARD + ref, 0)
            manager.cancel(ALERT + ref, 0)
        }
        (gone.map { it.notification.group }.toSet() - left.map { it.notification.group }.toSet()).forEach { manager.cancel(it, 0) }
    }

    override fun removePushed(pushIds: Set<String>) =
        remove(active().filter { it.tag.startsWith(CARD) && it.notification.extras.getString(PUSH_ID) in pushIds }.map { it.tag.removePrefix(CARD) }.toSet())

    override fun clear() = active().forEach { manager.cancel(it.tag, 0) }

    private fun active() = manager.activeNotifications.filter { shown -> listOf(CARD, STACK, ALERT).any { shown.tag?.startsWith(it) == true } }

    /** With the head Android stacks a matter's cards under; alone, the card shows by itself. */
    private fun show(ref: String, stack: String, post: Notification.Builder) {
        val thread = PendingIntent.getActivity(context, 0, view("life://open?screen=thread"), PendingIntent.FLAG_IMMUTABLE)
        manager.notify(stack, 0, builder(PushLevel.PASSIVE, stack, thread).setGroupSummary(true).setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN).build())
        manager.notify(CARD + ref, 0, post.build())
    }

    /** In a stack: its head alone may alert, and never does. */
    private fun builder(level: PushLevel, stack: String, open: PendingIntent) =
        builder(channel(level), open).setGroup(stack).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)

    /** Android itself passes none on to a watch, which could go by Google. An app he lets read his notifications still sees them. */
    private fun builder(channel: String, open: PendingIntent) = Notification.Builder(context, channel)
        .setSmallIcon(R.drawable.ic_mark).setContentIntent(open).setAutoCancel(true).setLocalOnly(true)
        // What a lock screen that hides sensitive content shows: none of the card's words, and no button.
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setPublicVersion(Notification.Builder(context, channel).setSmallIcon(R.drawable.ic_mark).setContentTitle("A card from Life").build())

    private fun channel(level: PushLevel) = cardChannel(manager, level)

    private fun button(action: CardNotification.Action, tap: CardTap, openIntent: PendingIntent): Notification.Action {
        if (action.id == CardNotification.FIX) {
            return Notification.Action.Builder(null, action.label, openIntent).build()
        }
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
        val width = px(TypedValue.COMPLEX_UNIT_DIP, screen - 112f).toInt()
        val drawn = StaticLayout.Builder.obtain(body, 0, body.length, paint, width).build()
        return drawn.lineCount <= MOST_LINES && drawn.height <= px(TypedValue.COMPLEX_UNIT_DIP, 180f)
    }

    /** Black-on-white payment QR for `BigPictureStyle` (dark mode safe). */
    private fun renderQrBitmap(payload: String): Bitmap? {
        val matrix = qrSquares(payload) ?: return null
        val quiet = 4
        val scale = 8
        val width = (matrix.width + quiet * 2) * scale
        val height = (matrix.height + quiet * 2) * scale
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        val paint = Paint().apply { color = Color.BLACK }
        for (y in 0 until matrix.height) {
            for (x in 0 until matrix.width) {
                if (matrix[x, y]) {
                    val left = ((x + quiet) * scale).toFloat()
                    val top = ((y + quiet) * scale).toFloat()
                    canvas.drawRect(left, top, left + scale, top + scale, paint)
                }
            }
        }
        return bitmap
    }

    /** Person faces are clipped round; organization faces keep rounded corners (`Face.outline` parity). */
    private fun shapedFace(source: Bitmap, isOrganization: Boolean): Bitmap? {
        val side = minOf(source.width, source.height, FACE_PIXELS)
        if (side <= 0) return null
        val output = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val rect = RectF(0f, 0f, side.toFloat(), side.toFloat())
        if (isOrganization) {
            val radius = side * 0.22f
            canvas.drawRoundRect(rect, radius, radius, paint)
        } else {
            canvas.drawOval(rect, paint)
        }
        paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
        val cropSide = minOf(source.width, source.height)
        val srcLeft = (source.width - cropSide) / 2
        val srcTop = (source.height - cropSide) / 2
        canvas.drawBitmap(source, Rect(srcLeft, srcTop, srcLeft + cropSide, srcTop + cropSide), Rect(0, 0, side, side), paint)
        return output
    }

    companion object {
        const val WORDS = "words"
        private const val CARD = "card/"
        private const val STACK = "cards/"
        private const val ALERT = "card-alert/"
        /** Past the time a banner stays. */
        private const val ALERT_MILLIS = 7_000L
        private const val VERSION = "life.cardVersion"
        private const val PUSH_ID = "life.pushId"
        private const val MOST_LINES = 8
        private const val MOST_ACTIONS = 3
        private const val FACE_PIXELS = 216
    }
}

/** One per loudness, so each is his to change in Android's settings, Do Not Disturb included. */
internal fun cardChannel(manager: NotificationManager, level: PushLevel): String {
    val (name, importance) = when (level) {
        PushLevel.NONE, PushLevel.PASSIVE -> "Needs you, quietly" to NotificationManager.IMPORTANCE_LOW
        PushLevel.ACTIVE -> "Needs you" to NotificationManager.IMPORTANCE_DEFAULT
        PushLevel.TIME_SENSITIVE -> "Needs you now" to NotificationManager.IMPORTANCE_HIGH
    }
    return "card-${level.wire}".also { manager.createNotificationChannel(NotificationChannel(it, name, importance)) }
}

/** All a tap is, in its intent's address: two taps never share one, so none is ever answered with another's version. */
val CardTap.uri: Uri
    get() = Uri.Builder().scheme("life-card").authority("tap").appendPath(pairingId).appendPath(ref).appendPath(version).appendPath(action).build()

fun CardTap.Companion.of(uri: Uri): CardTap? =
    uri.pathSegments.takeIf { uri.scheme == "life-card" && it.size == 4 }?.let { (pairingId, ref, version, action) -> CardTap(pairingId, ref, version, action) }

internal fun parseDraftReadyKept(raw: String?): DraftReadyNotification.Kept? {
    if (raw.isNullOrBlank()) return null
    val obj = runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return null
    val digest = obj["digest"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: return null
    val isSendable = obj["isSendable"]?.jsonPrimitive?.booleanOrNull ?: return null
    return DraftReadyNotification.Kept(digest = digest, isSendable = isSendable)
}
