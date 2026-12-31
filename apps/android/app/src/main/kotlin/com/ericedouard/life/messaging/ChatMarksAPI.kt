package com.ericedouard.life.messaging

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError

/** One chat, and how far he read it: a message of its own; null: that is not known, or not what is asked. */
data class ReadTo(val chat: String, val message: String?)

/** The read receipt one chat's network gets: only `readReceipt` makes one. */
data class ReadReceipt(val chat: String, val message: String)

/** Whether his read receipts, typing indicator, or file attachments are enabled (`signals` for owner switches, `takes` for chat capability). */
@Serializable data class Receipts(val readReceipts: Boolean = false, val typing: Boolean = false, val file: Boolean = false)

/** The receipt of `chat` on the newest `message` from someone else; null unless his switch and the chat both say yes. */
fun readReceipt(chat: String, message: String?, signals: Receipts?, takes: Receipts?): ReadReceipt? =
    message?.takeIf { signals?.readReceipts == true && takes?.readReceipts == true }?.let { ReadReceipt(chat, it) }

/** Same guard using full `ChatTakes`. */
fun readReceipt(chat: String, message: String?, signals: Receipts?, takes: ChatTakes?): ReadReceipt? =
    message?.takeIf { signals?.readReceipts == true && takes?.readReceipts == true }?.let { ReadReceipt(chat, it) }

/** One change of these chats' marks, Life's own (`change_local_chat_state`): the network hears nothing of it. */
suspend fun LifeAPI.changeChatMarks(chats: List<ReadTo>, field: String, value: JsonElement): String = changeLocalChatState {
    put("chats", JsonArray(chats.map { (chat, message) ->
        buildJsonObject {
            put("chat", chat)
            if (message != null) put("readInLifeThrough", message)
        }
    }))
    put(field, value)
}

/** How drafts of these chats notify (`on`, `quiet`, `off`; null: the default), confirmed by Life's answer. */
suspend fun LifeAPI.changeChatNotify(chats: List<ReadTo>, level: String?) = confirm(changeChatMarks(chats, "notify", JsonPrimitive(level)), level)

/** The same for a person, in every chat with them. */
suspend fun LifeAPI.changePersonNotify(person: String, level: String?) = confirm(
    changeLocalChatState {
        put("person", person)
        put("notify", level)
    },
    level,
)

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
@Serializable data class ChatMarksResult(val marks: List<Scope> = emptyList()) {
    @Serializable data class Scope(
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
suspend fun LifeAPI.changeNotificationSound(scope: ChatMarksChange.Scope, sound: String?) = confirm(
    call("change_local_chat_state", ChatMarksChange(scope, sound = JsonPrimitive(sound)).toArguments(), isChange = true),
) { it.sound == sound }

private suspend fun LifeAPI.changeLocalChatState(change: JsonObjectBuilder.() -> Unit): String =
    call("change_local_chat_state", buildJsonObject(change), isChange = true)

private fun confirm(answer: String, level: String?) = confirm(answer) { it.notify == level }

/** Life names every scope asked, with what it keeps now. */
private fun confirm(answer: String, isKept: (WireMarks.Scope) -> Boolean) {
    val kept = failingAsLifeError { LifeAPI.json.decodeFromString<WireMarks>(answer).marks }
    if (kept.isEmpty()) throw LifeError.Failed("Your computer didn’t confirm it.")
    if (!kept.all(isKept)) throw LifeError.Refused("Your computer kept the earlier choice.")
}

@Serializable private data class WireMarks(val marks: List<Scope> = emptyList()) {
    @Serializable data class Scope(val notify: String? = null, val sound: String? = null)
}

/** His read receipt (`act_in_chat`), which moves how far he read in Life with it. Life says no inside its answer too; one it skipped, or is
 * not sure of, is his read in Life all the same. */
suspend fun LifeAPI.sendReadReceipt(receipt: ReadReceipt) {
    val answer = call(
        "act_in_chat",
        JsonObject(mapOf("act" to JsonPrimitive("read"), "chat" to JsonPrimitive(receipt.chat), "message" to JsonPrimitive(receipt.message))),
        isChange = true,
    )
    failingAsLifeError { LifeAPI.json.decodeFromString<WireActAnswer>(answer) }.refused?.let { throw LifeError.Refused(it.removePrefix("Not done: ")) }
}

@Serializable private data class WireActAnswer(val refused: String? = null)

/** His typing indicator (`act_in_chat` `typing`). Best effort: fire and forget, never queued. */
suspend fun LifeAPI.sendTyping(chat: String, isTyping: Boolean) {
    call(
        "act_in_chat",
        JsonObject(mapOf("act" to JsonPrimitive("typing"), "chat" to JsonPrimitive(chat), "typing" to JsonPrimitive(isTyping))),
        isChange = true,
    )
}

/** Decodes all 4 outcomes of `act_in_chat`: `done`, `skipped`, `unsure`, `refused`. */
fun ChatActAnswer.toEnd(): ChatActEnd = when {
    refused != null -> ChatActEnd.NotDone(refused.removePrefix("Not done: "))
    unsure != null -> ChatActEnd.Unsure(unsure)
    skipped != null -> ChatActEnd.NotDone(skipped)
    done == true -> ChatActEnd.Done
    else -> ChatActEnd.Unsure("Your computer didn’t confirm it.")
}

/** Runs an owner-initiated `act_in_chat` (`unreact` or `unsend`), preserving all 4 wire outcomes honestly. */
suspend fun LifeAPI.actInChat(act: ChatAct): ChatActEnd {
    val args = buildJsonObject {
        put("act", act.act.wire)
        put("chat", act.chat.description)
        act.message?.let { put("message", it.description) }
        act.key?.let { put("key", it) }
        act.confirmed?.let { put("confirmed", it) }
        act.typing?.let { put("typing", it) }
    }
    return try {
        val reply = call("act_in_chat", args, isChange = true)
        failingAsLifeError { LifeAPI.json.decodeFromString<ChatActAnswer>(reply).toEnd() }
    } catch (e: LifeError) {
        when {
            e == LifeError.Unreachable -> ChatActEnd.OutOfReach
            e.isLost -> ChatActEnd.Unsure("Life didn’t confirm whether it worked.")
            else -> ChatActEnd.NotDone(e.reason)
        }
    }
}
