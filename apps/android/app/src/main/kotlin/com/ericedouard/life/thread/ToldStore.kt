package com.ericedouard.life.thread

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.cards.isUnlockedSoon
import com.ericedouard.life.connector.ReminderAnswer
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.pendant.attempt
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.serialization.json.Json

/** The thread's notifications on this phone (`SystemThreadNotices`). */
interface ThreadNotices {
    /** `alerts`: it makes its sound, or pops up. */
    fun post(news: Told.News, alerts: Boolean)

    /** Takes the answers down, never a reminder: he may not have seen it. */
    fun clearAnswers()
    fun remove(tag: String)

    /** His Done or Later on the reminder `tag` could not be saved: said in its place, under its title. */
    fun notAnswered(tag: String)

    /** A thread/appointment notification action (`Stop`, `Remove`) failed: replaces it in place with `why`. */
    fun actionFailed(tag: String, why: String) = notAnswered(tag)

    /** Takes all of them down. */
    fun clear()
}

/** `Told` on disk, among what belongs to the pairing (`PairingStore.OF_PAIRING`). Everything runs under the pairing's
 * lock, so a page read under an earlier pairing never counts, or shows, under a newer one. */
class ToldStore(private val prefs: SharedPreferences, private val pairing: PairingStore, private val notices: ThreadNotices) {
    /** Reminders whose tap is under way: a second one does nothing. */
    private val answering = mutableSetOf<String>()

    /** The service read `page`: posts what he was not told, nothing on a first look. */
    fun notify(pairingId: String, page: ThreadPage) = tell(pairingId, page) { before ->
        post(before, page, before?.newsOf(page).orEmpty())
    }

    /** A pushed exchange (`read_life_conversation(pushId)`), including `#5207` `told_now` and `#5494` failure titles.
     * Returns true when a notification was posted or the entry was already told. */
    fun notifyPush(pairingId: String, kind: String, page: ThreadPage): Boolean = synchronized(prefs) {
        if (pairing.load()?.pairingId != pairingId) return false
        val before = prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<Told>(it) }.getOrNull() } ?: Told()
        val preview = ThreadNotification.of(kind, page) ?: return false
        val entry = page.entries.firstOrNull { it.id == preview.entryId }
        val key = Told.pushKey(preview, entry)
        if (preview.kind != "thread.heard" && key in before.entries) return true
        val news = before.newsOfPush(kind, page) ?: return false
        notices.post(news, alerts = true)
        if (news.kind != "thread.heard") {
            val now = before.after(page).withSeen(key)
            if (now != before) prefs.edit(commit = true) { putString(NAME, Json.encodeToString(now)) }
        }
        true
    }

    /** The screen in front shows `page`: he was told all of it. */
    fun shown(pairingId: String, page: ThreadPage) = tell(pairingId, page) { before ->
        notices.clearAnswers()
        post(before, page, emptyList())
    }

    /** Reminder `id` was answered on this phone: its notification has nothing left to ask. */
    fun answered(id: String) = notices.remove(Told.tagOf(id))

    /** Marks a locally fired ring `(id, revision, ring)` told before it sounds so `Told.ringsOf` never duplicates it. */
    fun markRingTold(pairingId: String, ring: com.ericedouard.life.connector.Reminder): Unit = synchronized(prefs) {
        if (pairing.load()?.pairingId != pairingId) return
        val raw = prefs.getString(NAME, null) ?: return
        val before = runCatching { Json.decodeFromString<Told>(raw) }.getOrNull() ?: return
        val now = before.withRingTold(ring)
        if (now != before) prefs.edit(commit = true) { putString(NAME, Json.encodeToString(now)) }
    }

    /** His `tap` on a reminder's notification, saved once and only on the unlocked phone: Android's own shade asks for it, but an app
     * he lets read his notifications can press their buttons without. The notification goes once Life holds his answer. Used from the app's main thread. */
    suspend fun answer(tap: ReminderTap, isLocked: () -> Boolean, pause: suspend (Long) -> Unit = { delay(it) }, save: suspend (ReminderAnswer) -> Boolean) {
        val id = tap.answer.id
        if (!answering.add(id)) return
        try {
            if (isUnlockedSoon(isLocked, pause) && attempt { save(tap.answer) }.getOrDefault(false)) return answered(id)
            synchronized(prefs) {
                if (pairing.load()?.pairingId == tap.pairingId) notices.notAnswered(Told.tagOf(id))
            }
        } finally {
            answering -= id
        }
    }

    /** He replied to it. */
    fun dismiss(tag: String) = notices.remove(tag)

    /** `answers` and the reminders that ring. Posted before they are kept: a stop in between posts them again under the same tag, never loses
     * them. Of what comes together, after an outage, one rings: a reminder first. */
    private fun post(before: Told?, page: ThreadPage, answers: List<Told.News>) {
        Told.answeredIn(page).forEach(::answered)
        val rings = before?.ringsOf(page, Instant.now()).orEmpty()
        val loudest = rings.lastOrNull { news -> news.reminder?.let { before?.hasRung(it) } == false } ?: answers.lastOrNull()
        (answers + rings).forEach { notices.post(it, alerts = it == loudest) }
    }

    private fun tell(pairingId: String, page: ThreadPage, act: (Told?) -> Unit): Unit = synchronized(prefs) {
        if (pairing.load()?.pairingId != pairingId) return
        val before = prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<Told>(it) }.getOrNull() }
        act(before)
        val now = before?.after(page) ?: Told.of(page)
        if (now != before) prefs.edit(commit = true) { putString(NAME, Json.encodeToString(now)) }
    }

    companion object {
        const val NAME = "told"
    }
}
