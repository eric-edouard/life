package com.ericedouard.life.connector

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** One chat, and how far he read it: a message of its own; null: that is not known, or not what is asked. */
data class ReadTo(val chat: String, val message: String?)

/** A chat's own picture (`id`), or some of its people's (`stack`) with how many `more` they are. */
@Serializable
data class ChatPicture(val id: String? = null, val stack: List<String> = emptyList(), val more: Int = 0) {
    /** The conversation's own image id; null for participant stacks (even when only one person has a photo). */
    val oneID: String? get() = if (stack.isEmpty()) id else null
}

/** One change of these marks for `change_local_chat_state` (matches Swift `ChatMarksChange`, #5468). */
data class ChatMarksChange(
    val scope: Scope,
    val hiddenInLife: Boolean? = null,
    /** What its notifications play: a sound's id or `default`; `JsonNull` clears it, back to the wider choice. */
    val sound: JsonPrimitive? = null,
) {
    sealed interface Scope {
        data class Chats(val chats: List<ReadTo>) : Scope
        data class Person(val ref: String) : Scope
        /** A messaging app, by its source. */
        data class Source(val source: String) : Scope
        data class Matter(val id: String) : Scope
    }

    fun toArguments(): JsonObject = buildJsonObject {
        when (scope) {
            is Scope.Chats -> put("chats", JsonArray(scope.chats.map { (chat, message) ->
                buildJsonObject {
                    put("chat", chat)
                    if (message != null) put("readInLifeThrough", message)
                }
            }))
            is Scope.Person -> put("person", scope.ref)
            is Scope.Source -> put("source", scope.source)
            is Scope.Matter -> put("matter", scope.id)
        }
        hiddenInLife?.let { put("hiddenInLife", it) }
        sound?.let { put("sound", it) }
    }
}

/** `change_local_chat_state`'s answer: each scope's marks as they now stand (`ChatMarksResult`, #5468). */
@Serializable
data class ChatMarksResult(val marks: List<Scope> = emptyList()) {
    @Serializable
    data class Scope(
        val scope: String = "",
        val notify: String? = null,
        val hiddenInLife: Boolean? = null,
    )
}

/** Applies a Hide/Show visibility toggle via `change_local_chat_state`. */
suspend fun LifeAPI.changeHiddenInLife(change: ChatMarksChange): ChatMarksResult {
    val answer = call("change_local_chat_state", change.toArguments(), isChange = true)
    return failingAsLifeError { LifeAPI.json.decodeFromString<ChatMarksResult>(answer) }
}

/** What notifications of `scope` play (a sound's id or `default`; null: back to the wider choice), confirmed by Life's answer. */
suspend fun LifeAPI.changeNotificationSound(scope: ChatMarksChange.Scope, sound: String?) {
    val answer = call("change_local_chat_state", ChatMarksChange(scope, sound = JsonPrimitive(sound)).toArguments(), isChange = true)
    val kept = failingAsLifeError { LifeAPI.json.decodeFromString<WireSoundMarks>(answer).marks }
    if (kept.isEmpty()) throw LifeError.Failed("Your computer didn’t confirm it.")
    if (!kept.all { it.sound == sound }) throw LifeError.Refused("Your computer kept the earlier choice.")
}

@Serializable
private data class WireSoundMarks(val marks: List<Scope> = emptyList()) {
    @Serializable
    data class Scope(val sound: String? = null)
}
