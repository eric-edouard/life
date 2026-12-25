package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.ChatMarksChange
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.connector.ReadTo
import java.util.UUID
import kotlinx.serialization.Serializable

/**
 * People, chats, and matters currently hidden in Life (`SettingsView.HiddenInLife`, #5468).
 * Never shown on parent Settings or Privacy screens; only inside `Settings > Privacy > Hidden`.
 */
@Serializable
data class HiddenInLife(
    val people: List<Person> = emptyList(),
    val chats: List<Chat> = emptyList(),
    val matters: List<Matter> = emptyList(),
    val affectedMatters: List<String> = emptyList(),
) {
    @Serializable data class Picture(val id: String)

    @Serializable data class Person(
        val ref: String,
        val name: String,
        val partyKind: String? = null,
        val picture: Picture? = null,
        val waitingCount: Int = 0,
    )

    @Serializable data class Chat(
        val ref: String,
        val name: String,
        val source: String,
        val isGroup: Boolean = false,
        val partyKind: String? = null,
        val picture: Picture? = null,
        val waitingCount: Int = 0,
    )

    @Serializable data class Matter(
        val id: String,
        val name: String,
        val waitingCount: Int = 0,
    )

    val isEmpty: Boolean get() = people.isEmpty() && chats.isEmpty() && matters.isEmpty() && affectedMatters.isEmpty()
    val personRefs: Set<String> get() = people.mapTo(mutableSetOf()) { it.ref }
    val chatRefs: Set<String> get() = chats.mapTo(mutableSetOf()) { it.ref }
    val matterIDs: Set<String> get() = matters.mapTo(mutableSetOf()) { it.id }
    val allHiddenMatterIDs: Set<String> get() = matterIDs + affectedMatters

    /** Prefers live `hiddenInLife` from `read_settings` over a cached row/page mark (`SettingsView.HiddenInLife.isChatHidden`). */
    fun isChatHidden(chatRef: String, loadedMark: Boolean): Boolean = chatRef in chatRefs || (isEmpty && loadedMark)

    companion object {
        fun isChatHidden(hidden: HiddenInLife?, chatRef: String, loadedMark: Boolean): Boolean =
            if (hidden != null) chatRef in hidden.chatRefs else loadedMark
    }
}

/** A resolved person, single chat, or Matter toggled by Hide/Show in Life (#5468). */
sealed interface HiddenInLifeTarget {
    val name: String
    val scope: ChatMarksChange.Scope

    data class Person(val ref: String, override val name: String) : HiddenInLifeTarget {
        override val scope get() = ChatMarksChange.Scope.Person(ref)
    }

    data class Chat(val ref: String, override val name: String) : HiddenInLifeTarget {
        override val scope get() = ChatMarksChange.Scope.Chats(listOf(ReadTo(ref, message = null)))
    }

    data class Matter(val id: String, override val name: String) : HiddenInLifeTarget {
        override val scope get() = ChatMarksChange.Scope.Matter(id)
    }
}

/** Aligned Hide/Show action: `isHidden` always describes the exact `target` toggled. */
data class ChatRowHiddenAction(val target: HiddenInLifeTarget, val isHidden: Boolean)

/**
 * Resolves a chat row's Hide/Show action (#5468), preferring live `hidden` over cached `marks.hiddenInLife`.
 * Single-chat rows hidden only via their person target `.Person` so unhiding actually works.
 */
fun ChatRow.hiddenInLifeAction(hidden: HiddenInLife?): ChatRowHiddenAction? {
    val chatRef = ref
    val personRef = person?.takeIf { it.isNotEmpty() && it != "person:me" }
    if (chatRef != null) {
        if (HiddenInLife.isChatHidden(hidden, chatRef, marks.hiddenInLife)) {
            return ChatRowHiddenAction(HiddenInLifeTarget.Chat(chatRef, name), isHidden = true)
        }
        if (personRef != null && hidden?.personRefs?.contains(personRef) == true) {
            return ChatRowHiddenAction(HiddenInLifeTarget.Person(personRef, name), isHidden = true)
        }
        return ChatRowHiddenAction(HiddenInLifeTarget.Chat(chatRef, name), isHidden = false)
    }
    if (personRef != null) {
        return ChatRowHiddenAction(
            HiddenInLifeTarget.Person(personRef, name),
            isHidden = hidden?.personRefs?.contains(personRef) ?: marks.hiddenInLife,
        )
    }
    return null
}

/** Resolves a chat page's Hide/Show action for `ChatInfo` (#5468). */
fun PageChat.hiddenInLifeAction(hidden: HiddenInLife?): ChatRowHiddenAction? {
    val chatRef = ref
    val personRef = (person ?: personNotify?.person)?.takeIf { it.isNotEmpty() && it != "person:me" }
    if (chatRef != null) {
        if (HiddenInLife.isChatHidden(hidden, chatRef, marks.hiddenInLife)) {
            return ChatRowHiddenAction(HiddenInLifeTarget.Chat(chatRef, name), isHidden = true)
        }
        if (personRef != null && hidden?.personRefs?.contains(personRef) == true) {
            return ChatRowHiddenAction(HiddenInLifeTarget.Person(personRef, name), isHidden = true)
        }
        return ChatRowHiddenAction(HiddenInLifeTarget.Chat(chatRef, name), isHidden = false)
    }
    if (personRef != null) {
        val fallback = personNotify?.hiddenInLife ?: marks.hiddenInLife
        return ChatRowHiddenAction(
            HiddenInLifeTarget.Person(personRef, name),
            isHidden = hidden?.personRefs?.contains(personRef) ?: fallback,
        )
    }
    return null
}

/**
 * Coordinates temporary "Show hidden for now" reveal, epoch fencing of background reads, and cache purges
 * when leaving Settings or backgrounding the app (#5468).
 */
class HiddenRevealController(
    private val onPurge: (clearDetails: Boolean) -> Unit = {},
) {
    data class ReadTicket(val epoch: Long, val includeHidden: Boolean)

    var showsHiddenInLife by mutableStateOf(false)
        private set

    var epoch by mutableLongStateOf(0L)
        private set

    private val activeViews = mutableSetOf<String>()

    /** Captures the current reveal mode & epoch before issuing a read. */
    fun beginRead(): ReadTicket = ReadTicket(epoch = epoch, includeHidden = showsHiddenInLife)

    /** True only if no purge/reset occurred and reveal mode did not change while the read was in flight. */
    fun isReadCurrent(ticket: ReadTicket): Boolean =
        ticket.epoch == epoch && ticket.includeHidden == showsHiddenInLife

    /** Disk caches may only be written for non-revealed, current-epoch reads. */
    fun shouldPersistCache(ticket: ReadTicket): Boolean =
        !ticket.includeHidden && isReadCurrent(ticket)

    fun beginView(): String = UUID.randomUUID().toString().also { activeViews += it }

    fun endView(id: String): Boolean {
        if (!activeViews.remove(id)) return false
        if (activeViews.isEmpty() && !showsHiddenInLife) {
            epoch += 1L
            onPurge(true)
        }
        return true
    }

    /** Turns temporary reveal on or off; turning off immediately bumps epoch and purges caches. */
    fun setRevealing(show: Boolean): Boolean {
        if (showsHiddenInLife == show) return false
        showsHiddenInLife = show
        if (!show) {
            epoch += 1L
            onPurge(true)
        }
        return true
    }

    /** Called after a Hide write: fences pre-hide in-flight reads and clears list/cache state without closing detail pages. */
    fun afterHide() {
        epoch += 1L
        onPurge(false)
    }

    /** Ends temporary reveal & purges caches when leaving Settings. */
    fun onLeftSettings(): Boolean {
        if (!showsHiddenInLife && activeViews.isEmpty()) return false
        showsHiddenInLife = false
        activeViews.clear()
        epoch += 1L
        onPurge(true)
        return true
    }

    /** Ends temporary reveal & purges caches when the app backgrounds. */
    fun resetForBackground(): Boolean {
        if (!showsHiddenInLife && activeViews.isEmpty()) return false
        showsHiddenInLife = false
        activeViews.clear()
        epoch += 1L
        onPurge(true)
        return true
    }
}
