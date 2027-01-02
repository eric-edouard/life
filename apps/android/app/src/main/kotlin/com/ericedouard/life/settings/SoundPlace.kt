package com.ericedouard.life.settings

import com.ericedouard.life.connector.ChatMarksChange
import com.ericedouard.life.connector.ChatPicture
import com.ericedouard.life.connector.ReadTo
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/** The people, chats and messaging apps with a notification sound of their own: a sound's id, or `default`. */
@Serializable data class OwnSounds(
    val people: List<Person> = emptyList(),
    val chats: List<Chat> = emptyList(),
    /** By messaging app (`whatsapp`). */
    val sources: Map<String, String> = emptyMap(),
) {
    @Serializable data class Person(
        val ref: String, val name: String, val partyKind: String? = null, val picture: ChatPicture? = null, val sound: String,
    )

    @Serializable data class Chat(
        val ref: String, val name: String, val source: String, val isGroup: Boolean = false, val partyKind: String? = null,
        val picture: ChatPicture? = null, val sound: String,
    )
}

/** What a chosen notification sound is for: a kind of notification, a messaging app, a person or one chat (the iPhone's
 * `SoundPlace`). */
@Serializable sealed interface SoundPlace {
    val name: String

    /** By its name in `phone.notificationSounds`. */
    @Serializable data class Kind(val kind: String) : SoundPlace {
        override val name: String get() = kinds[kind] ?: kind
    }
    @Serializable data class Source(val source: String, override val name: String) : SoundPlace
    @Serializable data class Person(val ref: String, override val name: String) : SoundPlace
    @Serializable data class Chat(val ref: String, override val name: String) : SoundPlace

    /** One sound he can pick. */
    data class Option(
        /** What Life keeps: null clears the choice. */
        val sound: String?,
        val name: String, val detail: String? = null,
    ) {
        /** Whether it has a sound of its own to play: the system's can't be played from an app. */
        val isPlayable: Boolean get() = sound != null && sound != SYSTEM_DEFAULT
    }

    companion object {
        /** The system's own sound, chosen as such. */
        const val SYSTEM_DEFAULT = "default"
        internal const val DEFAULT_NAME = "Default"
        internal const val UNKNOWN_NAME = "Unknown"

        /** Every kind in the page's order; those only a pendant causes last. */
        private val kinds = linkedMapOf(
            "message" to "Messages", "request" to "Questions from Life", "draftReady" to "Drafts ready",
            "answer" to "Answers from Life", "failure" to "Something failed", "reminder" to "Reminders",
            "exactAlert" to "Reminders at a set time", "calendar" to "Appointments", "voiceWaiting" to "Recordings waiting",
        )

        fun kinds(hasPendant: Boolean): List<Kind> = kinds.keys.filter { hasPendant || it != "voiceWaiting" }.map(::Kind)
    }
}

/** What it plays with no choice of its own; null: the system's own sound. */
private val SoundPlace.fallback: String?
    get() = when (this) {
        SoundPlace.Kind("draftReady") -> "Questions from Life"
        SoundPlace.Kind("failure") -> "Answers from Life"
        is SoundPlace.Kind -> null
        is SoundPlace.Source -> "Messages"
        is SoundPlace.Person, is SoundPlace.Chat -> "other messages"
    }

/** The mark that holds it; null for a kind, which is a part of the setting. */
val SoundPlace.scope: ChatMarksChange.Scope?
    get() = when (this) {
        is SoundPlace.Kind -> null
        is SoundPlace.Source -> ChatMarksChange.Scope.Source(source)
        is SoundPlace.Person -> ChatMarksChange.Scope.Person(ref)
        is SoundPlace.Chat -> ChatMarksChange.Scope.Chats(listOf(ReadTo(ref, message = null)))
    }

/** What it names outside this phone; null for a kind. */
val SoundPlace.outsideRef: String?
    get() = when (this) {
        is SoundPlace.Kind -> null
        is SoundPlace.Source -> source
        is SoundPlace.Person -> ref
        is SoundPlace.Chat -> ref
    }

/** Its own choice: a sound's id, `default`, or null. `kinds` is `phone.notificationSounds` as its row shows it. */
fun SoundPlace.chosen(view: SettingsView?, kinds: JsonElement? = view?.setting(SettingsMap.NOTIFICATION_SOUNDS)?.value): String? =
    when (this) {
        // With nothing wider to follow, the default chosen and nothing chosen are one.
        is SoundPlace.Kind -> kinds?.parts?.get(kind)?.text?.takeUnless { fallback == null && it == SoundPlace.SYSTEM_DEFAULT }
        is SoundPlace.Source -> view?.ownSounds?.sources?.get(source)
        is SoundPlace.Person -> view?.ownSounds?.people?.firstOrNull { it.ref == ref }?.sound
        is SoundPlace.Chat -> view?.ownSounds?.chats?.firstOrNull { it.ref == ref }?.sound
    }

fun SoundPlace.options(view: SettingsView?): List<SoundPlace.Option> {
    val usual = "Your device’s usual sound"
    val first = fallback?.let {
        listOf(
            SoundPlace.Option(null, "Same as $it"),
            SoundPlace.Option(SoundPlace.SYSTEM_DEFAULT, SoundPlace.DEFAULT_NAME, usual),
        )
    } ?: listOf(SoundPlace.Option(null, SoundPlace.DEFAULT_NAME, usual))
    return first + view?.setting(SettingsMap.NOTIFICATION_SOUNDS)?.sounds.orEmpty().map { SoundPlace.Option(it.id, it.name) }
}

/** What it plays, in words. A sound this read doesn't name is unknown. */
fun SoundPlace.words(sound: String?, view: SettingsView?): String =
    options(view).firstOrNull { it.sound == sound }?.name ?: SoundPlace.UNKNOWN_NAME
