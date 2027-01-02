package com.ericedouard.life.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.CalendarContract
import com.ericedouard.life.connector.MainScreenIntent
import com.ericedouard.life.R
import com.ericedouard.life.answers.Appointment
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.shell.ScreenLink
import com.ericedouard.life.thread.ThreadActionReceiver
import com.ericedouard.life.thread.ThreadActionTap

/** One per loudness, so each is his to change in Android's settings, Do Not Disturb included. */
internal fun cardChannel(manager: NotificationManager, level: PushLevel): String {
    val (name, importance) = when (level) {
        PushLevel.NONE, PushLevel.PASSIVE -> "Needs you, quietly" to NotificationManager.IMPORTANCE_LOW
        PushLevel.ACTIVE -> "Needs you" to NotificationManager.IMPORTANCE_DEFAULT
        PushLevel.TIME_SENSITIVE -> "Needs you now" to NotificationManager.IMPORTANCE_HIGH
    }
    return "card-${level.wire}".also { manager.createNotificationChannel(NotificationChannel(it, name, importance)) }
}

/** The notifications made of a push's fixed words alone, each until its real ones come or it is over, plus rich
 * appointment notifications (C114). */
interface StandIns {
    data class Shown(val kind: PushKind, val pushId: String?, val postedAt: Long)

    fun post(push: Push)

    /** Posts a resolved calendar appointment notification (C114) with Calendar & Remove actions. */
    fun postAppointment(push: Push, appointment: Appointment) {}

    /** Takes down those `isOne` names. True: at least one stood, so he already heard of it. */
    fun take(isOne: (Shown) -> Boolean): Boolean

    /** Cancels every stand-in and appointment notification (called on unpair / pairing change). */
    fun clear() {}
}

/** `StandIns` in Android's shade. Deep-links each push kind to its real destination (C114, C115, C116). */
class SystemStandIns(
    private val context: Context,
    private val wording: NotificationWordingStore? = null,
    private val sounds: NotificationSounds? = null,
    private val pairing: () -> LifeCredentials? = { null },
) : StandIns {
    private val manager = context.getSystemService(NotificationManager::class.java)

    override fun post(push: Push) {
        val credentials = pairing()
        val template = credentials?.let {
            wording?.read(push.kind.wire, it.endpoint.origin, it.endpoint.clientId)
        }
        val title = template?.titleOf(push.kind.title) ?: push.kind.title
        val body = template?.bodyOf(push.kind.body) ?: push.kind.body
        val link = linkFor(push, credentials)
        val open = MainScreenIntent.view(context, link)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val notification = Notification.Builder(context, channel(push))
            .setSmallIcon(R.drawable.ic_mark).setAutoCancel(true).setLocalOnly(true)
            // Google may bring one push twice.
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentTitle(title).setContentText(body)
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
        // Its answer may come under another ask's: "On it." never stands for good.
        if (push.kind == PushKind.HEARD) notification.setTimeoutAfter(HEARD_MILLIS)
        manager.notify("$TAG${push.kind.wire}/${push.pushId.orEmpty()}", 0, notification.build())
    }

    override fun postAppointment(push: Push, appointment: Appointment) {
        val credentials = pairing() ?: return
        val template = wording?.read(PushKind.APPOINTMENT.wire, credentials.endpoint.origin, credentials.endpoint.clientId)
        val title = template?.titleOf("Added to your calendar") ?: "Added to your calendar"
        val body = template?.bodyOf(appointment.line()) ?: appointment.line()
        val tag = "$TAG${PushKind.APPOINTMENT.wire}/${push.pushId.orEmpty()}"
        val stamp = listOf(
            "ref" to appointment.appointment,
            "life" to credentials.endpoint.origin,
            "client" to credentials.endpoint.clientId,
        )
        val openLink = "life://open?" + stamp.joinToString("&") { (k, v) -> "$k=${Uri.encode(v)}" }
        val open = MainScreenIntent.view(context, openLink)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val builder = Notification.Builder(context, sounding(newsChannel(), push))
            .setSmallIcon(R.drawable.ic_mark).setAutoCancel(true).setLocalOnly(true)
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(Notification.Builder(context, newsChannel()).setSmallIcon(R.drawable.ic_mark).setContentTitle("Life").build())
            .setContentTitle(title).setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
        appointment.calendarStartMillis()?.let { startMillis ->
            val calIntent = Intent(Intent.ACTION_VIEW)
                .setData(CalendarContract.CONTENT_URI.buildUpon().appendPath("time").appendPath(startMillis.toString()).build())
            builder.addAction(
                Notification.Action.Builder(null, "Calendar", PendingIntent.getActivity(context, 0, calIntent, PendingIntent.FLAG_IMMUTABLE)).build(),
            )
        }
        val removeTap = ThreadActionTap(credentials.pairingId, ThreadActionTap.Kind.REMOVE_APPOINTMENT, appointment.appointment, tag)
        val removeIntent = Intent(context, ThreadActionReceiver::class.java).setData(removeTap.uri)
        builder.addAction(
            Notification.Action.Builder(null, "Remove", PendingIntent.getBroadcast(context, 0, removeIntent, PendingIntent.FLAG_IMMUTABLE))
                .setAuthenticationRequired(true).build(),
        )
        manager.notify(tag, 0, builder.build())
    }

    override fun take(isOne: (StandIns.Shown) -> Boolean): Boolean {
        val gone = manager.activeNotifications.filter { active ->
            val (wire, pushId) = active.tag?.takeIf { it.startsWith(TAG) }?.removePrefix(TAG)?.split('/') ?: return@filter false
            val kind = PushKind.entries.firstOrNull { it.wire == wire } ?: return@filter false
            isOne(StandIns.Shown(kind, pushId.ifEmpty { null }, active.postTime))
        }
        gone.forEach { manager.cancel(it.tag, it.id) }
        return gone.isNotEmpty()
    }

    override fun clear() {
        manager.activeNotifications.filter { it.tag?.startsWith(TAG) == true }.forEach { manager.cancel(it.tag, it.id) }
    }

    private fun linkFor(push: Push, credentials: LifeCredentials?): String = when (push.kind) {
        // C116: open Updates directly inside Settings.
        PushKind.COMPUTER_UPDATE -> "life://open?screen=settings/computer/updates"
        // C3: deep-link host-move push directly into the pairing scanner (zero Settings hunt).
        PushKind.HOST_MOVING -> "life://open?screen=pair-new-computer"
        // C115: open thread stamped with the issuing pairing for the matched alert.
        PushKind.EXACT_ALERT -> if (credentials != null && push.pushId != null) {
            "life://open?screen=thread&pushId=${Uri.encode(push.pushId)}&life=${Uri.encode(credentials.endpoint.origin)}&client=${Uri.encode(credentials.endpoint.clientId)}"
        } else {
            ScreenLink.THREAD_LINK
        }
        PushKind.CHAT_MESSAGE -> "life://open?screen=messaging"
        else -> ScreenLink.THREAD_LINK
    }

    private fun channel(push: Push): String = sounding(ordinaryChannel(push), push)

    /** Shown with no read of Life: a sound already here, or the ordinary one. */
    private fun sounding(ordinary: String, push: Push): String =
        if (push.level == PushLevel.PASSIVE) ordinary else sounds?.channel(ordinary, sounds.soundOf(own = null, push.kind.wire)) ?: ordinary

    private fun ordinaryChannel(push: Push): String = when (push.kind.about) {
        PushKind.About.Card -> cardChannel(manager, push.level ?: PushLevel.ACTIVE)
        PushKind.About.Answer, PushKind.About.Ask -> threadChannel(manager, isQuiet = push.level == PushLevel.PASSIVE)
        PushKind.About.Other -> newsChannel()
    }

    private fun newsChannel(): String =
        "news".also { manager.createNotificationChannel(NotificationChannel(it, "Other news", NotificationManager.IMPORTANCE_DEFAULT)) }

    private companion object {
        const val TAG = "push/"
        const val HEARD_MILLIS = 10 * 60_000L
    }
}
