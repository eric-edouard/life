package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import mockwebserver3.MockResponse
import org.junit.Test

/** Plugin chat: pill entry, empty switches, finished answer, streaming reply, failed reply, delete prompt, deleting, and unavailable kept chat. */
class PluginChatPictures : Pictures() {
    @Test fun pillOpen() = picture(
        "plugin-chat-pill",
        "Life chat pill open with Side chat",
        "Expanded session pill showing Change model and Side chat directly underneath.",
        Light,
        Dark,
        life = { withPluginChat(emptyState()) },
    ) {
        tapSpoken(MAIN_MODEL)
        see("Change model")
        see(PLUGIN_NAME)
    }

    @Test fun emptyChat() = picture(
        "plugin-chat-empty",
        "Plugin chat (empty)",
        "Back button, Example Large model pill, three switches, and Message Example composer.",
        Light,
        Dark,
        LargeText,
        Wide,
        life = { withPluginChat(emptyState()) },
    ) {
        openPluginChat()
        see("Continue our conversation")
        see("Knows my situation")
        see("Access to Life")
        seeSpoken("Message Example")
    }

    @Test fun finishedAnswer() = picture(
        "plugin-chat-conversation",
        "Plugin chat (finished answer)",
        "Owner bubble and settled Markdown reply with switches hidden.",
        Light,
        Dark,
        life = { withPluginChat(finishedState()) },
    ) {
        openPluginChat()
        see("Is my Thursday plan realistic?")
        see("four hours of work into a two hour gap")
        seeNo("Continue our conversation")
    }

    @Test fun replyingWithStop() = picture(
        "plugin-chat-replying",
        "Plugin chat (replying)",
        "Streamed reply text live on screen with the Stop button in the composer.",
        Light,
        Dark,
        life = {
            withPluginChat(
                stateJson = replyingState(),
                streamingReply = "Cut the status call. Neither side needs it and it frees an hour before lunch.",
            )
        },
    ) {
        openPluginChat()
        see("Cut the status call.")
        seeIcon("Stop")
    }

    @Test fun failedWithTryAgain() = picture(
        "plugin-chat-failed",
        "Plugin chat (failed answer)",
        "Plain failure reason in flag colour with a Try again pill.",
        Light,
        Dark,
        life = { withPluginChat(failedState()) },
    ) {
        openPluginChat()
        see("The model provider did not answer in time.")
        see("Try again")
    }

    @Test fun deletePrompt() = picture(
        "plugin-chat-delete-prompt",
        "Plugin chat (Delete this chat?)",
        "Bottom sheet asking Delete this chat? with Delete and Keep actions.",
        Light,
        Dark,
        life = { withPluginChat(finishedState()) },
    ) {
        openPluginChat()
        see("four hours of work into a two hour gap")
        tapIcon("Back")
        see("Delete this chat?")
        see("Delete")
        see("Keep")
    }

    @Test fun deleting() = picture(
        "plugin-chat-deleting",
        "Plugin chat (deleting)",
        "Centered Deleting… progress state replacing the chat messages.",
        Light,
        Dark,
        life = { withPluginChat(deletingState()) },
    ) {
        openPluginChat()
        see("Deleting…")
    }

    @Test fun unavailableKeptChat() = picture(
        "plugin-chat-unavailable",
        "Plugin chat (unavailable kept chat)",
        "Readable kept messages with the unavailable notice and Delete button.",
        Light,
        Dark,
        life = { withPluginChat(unavailableState()) },
    ) {
        openPluginChat()
        see("four hours of work into a two hour gap")
        see("This plugin is no longer installed.")
        see("Delete")
    }

    private fun Walk.openPluginChat() {
        tapSpoken(MAIN_MODEL)
        tap(PLUGIN_NAME)
        seeSpoken("Model: $MODEL_NAME")
    }

    private fun withPluginChat(stateJson: String, streamingReply: String? = null): MadeUpLife {
        val compact = stateJson.lines().joinToString("") { it.trim() }
        val ndjson = buildString {
            append("""{"chat":$compact}""").append('\n')
            if (streamingReply != null) {
                append("""{"reply":${JsonPrimitive(streamingReply)}}""").append('\n')
            }
        }
        return MadeUpLife(
            says = mapOf("read_life_conversation" to threadWithMainSession()),
            pluginChat = { request ->
                when (request.url.encodedPath) {
                    "/plugin-chat" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/json")
                        .body(compact)
                        .build()
                    "/plugin-chat/stream" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/x-ndjson")
                        .body(ndjson)
                        .build()
                    else -> MockResponse(code = 202)
                }
            },
        )
    }

    private fun threadWithMainSession(): String {
        val base = Json.parseToJsonElement(MadeUpDay.thread).jsonObject
        val session = Json.parseToJsonElement(
            """{"providerName":"","model":"$MAIN_MODEL","context":{"usedTokens":42000,"maxTokens":100000},"cache":{"state":"warm"}}""",
        )
        return JsonObject(base + ("mainSession" to session)).toString()
    }

    private fun emptyState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": {"id": "$MODEL_ID", "name": "$MODEL_NAME"},
          "models": [
            {"id": "$MODEL_ID", "name": "$MODEL_NAME"},
            {"id": "example-small", "name": "Example Small"}
          ],
          "switches": {
            "continueConversation": true,
            "knowsSituation": true,
            "accessToLife": false
          },
          "messages": [],
          "isReplying": false,
          "deletion": null,
          "unavailable": null
        }
    """.trimIndent()

    private fun finishedState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": {"id": "$MODEL_ID", "name": "$MODEL_NAME"},
          "models": [
            {"id": "$MODEL_ID", "name": "$MODEL_NAME"},
            {"id": "example-small", "name": "Example Small"}
          ],
          "switches": {
            "continueConversation": true,
            "knowsSituation": true,
            "accessToLife": false
          },
          "messages": [
            {
              "id": "m1",
              "by": "owner",
              "text": "Is my Thursday plan realistic?",
              "at": "2026-12-17T09:30:00Z",
              "ended": "done"
            },
            {
              "id": "m2",
              "by": "model",
              "text": "No. You booked four hours of work into a two hour gap, and you left no travel time between lunch and the dentist.",
              "at": "2026-12-17T09:30:06Z",
              "ended": "done"
            }
          ],
          "isReplying": false,
          "deletion": null,
          "unavailable": null
        }
    """.trimIndent()

    private fun replyingState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": {"id": "$MODEL_ID", "name": "$MODEL_NAME"},
          "models": [{"id": "$MODEL_ID", "name": "$MODEL_NAME"}],
          "switches": {
            "continueConversation": false,
            "knowsSituation": true,
            "accessToLife": false
          },
          "messages": [
            {
              "id": "m1",
              "by": "owner",
              "text": "What should I cut first?",
              "at": "2026-12-17T09:35:00Z",
              "ended": "done"
            }
          ],
          "isReplying": true,
          "deletion": null,
          "unavailable": null
        }
    """.trimIndent()

    private fun failedState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": {"id": "$MODEL_ID", "name": "$MODEL_NAME"},
          "models": [{"id": "$MODEL_ID", "name": "$MODEL_NAME"}],
          "switches": {
            "continueConversation": false,
            "knowsSituation": false,
            "accessToLife": false
          },
          "messages": [
            {
              "id": "m1",
              "by": "owner",
              "text": "Draft a short reply to Marta.",
              "at": "2026-12-17T09:36:00Z",
              "ended": "done"
            },
            {
              "id": "m2",
              "by": "model",
              "text": "",
              "at": "2026-12-17T09:36:08Z",
              "ended": "failed",
              "why": "The model provider did not answer in time."
            }
          ],
          "isReplying": false,
          "deletion": null,
          "unavailable": null
        }
    """.trimIndent()

    private fun deletingState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": {"id": "$MODEL_ID", "name": "$MODEL_NAME"},
          "models": [{"id": "$MODEL_ID", "name": "$MODEL_NAME"}],
          "switches": {
            "continueConversation": false,
            "knowsSituation": false,
            "accessToLife": false
          },
          "messages": [
            {
              "id": "m1",
              "by": "owner",
              "text": "Is my Thursday plan realistic?",
              "at": "2026-12-17T09:30:00Z",
              "ended": "done"
            }
          ],
          "isReplying": false,
          "deletion": "deleting",
          "unavailable": null
        }
    """.trimIndent()

    private fun unavailableState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": {"id": "$MODEL_ID", "name": "$MODEL_NAME"},
          "models": [{"id": "$MODEL_ID", "name": "$MODEL_NAME"}],
          "switches": {
            "continueConversation": true,
            "knowsSituation": true,
            "accessToLife": false
          },
          "messages": [
            {
              "id": "m1",
              "by": "owner",
              "text": "Is my Thursday plan realistic?",
              "at": "2026-12-17T09:30:00Z",
              "ended": "done"
            },
            {
              "id": "m2",
              "by": "model",
              "text": "No. You booked four hours of work into a two hour gap.",
              "at": "2026-12-17T09:30:06Z",
              "ended": "done"
            }
          ],
          "isReplying": false,
          "deletion": null,
          "unavailable": "This plugin is no longer installed. You can still read or delete this chat."
        }
    """.trimIndent()

    private companion object {
        const val MAIN_MODEL = "Example Main"
        const val PLUGIN_NAME = "Side chat"
        const val MODEL_ID = "example-large"
        const val MODEL_NAME = "Example Large"
    }
}
