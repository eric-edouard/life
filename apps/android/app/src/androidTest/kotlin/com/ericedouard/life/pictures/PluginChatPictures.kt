package com.ericedouard.life.pictures

import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import com.ericedouard.life.App
import com.ericedouard.life.MainActivity
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import com.ericedouard.life.pluginchat.PluginChatModel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import mockwebserver3.MockResponse
import okio.Buffer
import org.junit.Test
import java.io.File

/** Plugin chat: empty, typing, picture & PDF waiting, refused file, thinking, named lookup, answer, failed, budget, open picker, delete, deleting, unavailable. */
class PluginChatPictures : Pictures() {
    @Test fun pillOpen() = picture(
        "plugin-chat-pill",
        "Life chat pill open with Side chat",
        "The session pill open: Life, its button to more model settings, and Side chat underneath.",
        Light,
        Dark,
        life = { withPluginChat(emptyState()) },
    ) {
        tapSpoken(MAIN_MODEL)
        tapIcon("More model settings")
        see("Which AI runs Life?")
        back()
        tapSpoken(MAIN_MODEL)
        seeIcon("More model settings")
        see(PLUGIN_NAME)
    }

    @Test fun emptyChat() = picture(
        "plugin-chat-empty",
        "Plugin chat (empty)",
        "Back button, Example 4 Flash 1214 model pill, three switches, and shared Message or hold to talk composer.",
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
        seeSpoken("Message or hold to talk")
    }

    @Test fun typing() = picture(
        "plugin-chat-typing",
        "Plugin chat (typing)",
        "Draft typed in the shared composer with Send active.",
        Light,
        Dark,
        life = { withPluginChat(emptyState()) },
    ) {
        openPluginChat()
        write("Compare Thursday and Friday.")
        seeIcon("Send")
    }

    @Test fun filesWaiting() = picture(
        "plugin-chat-files-waiting",
        "Plugin chat (picture and PDF waiting)",
        "A photo and a PDF waiting in the shared attachment tray over the composer.",
        Light,
        Dark,
        life = { withPluginChat(emptyState()) },
    ) {
        openPluginChat()
        attachWaitingFiles()
        seeIcon("Hill.jpg")
        seeIcon("Quote.pdf")
    }

    @Test fun refusedFile() = picture(
        "plugin-chat-refused-file",
        "Plugin chat (refused file)",
        "A refused file send gives the words and file back with the server sentence.",
        Light,
        Dark,
        life = {
            withPluginChat(
                stateJson = emptyState(),
                sendRefusal = "This PDF has no readable text.",
            )
        },
    ) {
        openPluginChat()
        attachWaitingFiles()
        write("Check this file")
        tapIcon("Send")
        see("This PDF has no readable text.")
        seeIcon("Quote.pdf")
    }

    @Test fun thinking() = picture(
        "plugin-chat-thinking",
        "Plugin chat (thinking)",
        "Waiting before an answer with the shared Thinking step line and Stop button.",
        Light,
        Dark,
        life = { withPluginChat(thinkingState()) },
    ) {
        openPluginChat()
        see("Thinking…")
        seeIcon("Stop")
    }

    @Test fun namedLookup() = picture(
        "plugin-chat-lookup",
        "Plugin chat (named lookup)",
        "Waiting before an answer with a named lookup step from the server.",
        Light,
        Dark,
        life = { withPluginChat(lookupState()) },
    ) {
        openPluginChat()
        see("Searching your calendar")
        seeIcon("Stop")
    }

    @Test fun finishedAnswer() = picture(
        "plugin-chat-conversation",
        "Plugin chat (finished answer)",
        "Owner bubble with sent picture and PDF and settled Markdown reply.",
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
                stateJson = thinkingState(),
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

    @Test fun budgetOpen() = picture(
        "plugin-chat-budget",
        "Plugin chat (budget open)",
        "The top pill open: Budget with $7.50 left at the right, its bar three quarters full, and Change model.",
        Light,
        Dark,
        LargeText,
        life = { withPluginChat(finishedState(budget = """{"fraction": 0.75, "text": "$7.50 left"}""")) },
    ) {
        openPluginChat()
        tapSpoken("Model: $MODEL_NAME")
        seeSpoken("Budget, $7.50 left")
        see("Change model")
    }

    @Test fun budgetNearlyEmpty() = picture(
        "plugin-chat-budget-low",
        "Plugin chat (budget nearly empty)",
        "The top pill open with $0.30 left and a bar nearly empty.",
        Light,
        Dark,
        life = { withPluginChat(finishedState(budget = """{"fraction": 0.03, "text": "$0.30 left"}""")) },
    ) {
        openPluginChat()
        tapSpoken("Model: $MODEL_NAME")
        seeSpoken("Budget, $0.30 left")
    }

    @Test fun pickerFromBudget() = picture(
        "plugin-chat-picker-from-budget",
        "Plugin chat (model picker opened under the budget)",
        "Change model under the budget opens the same picker, and the budget is closed behind it.",
        Light,
        life = { withPluginChat(finishedState(budget = """{"fraction": 0.75, "text": "$7.50 left"}""")) },
    ) {
        openPluginChat()
        tapSpoken("Model: $MODEL_NAME")
        tap("Change model")
        seeSpoken("Example Text")
    }

    @Test fun pickerOpen() = picture(
        "plugin-chat-picker",
        "Plugin chat (model picker open)",
        "Model families with detail and No pictures label, plus variants for the chosen family.",
        Light,
        Dark,
        LargeText,
        life = { withPluginChat(emptyState()) },
    ) {
        openPluginChat()
        tapSpoken("Model: $MODEL_NAME")
        seeSpoken("Example 4 Flash")
        seeSpoken("Example Text")
        seeSpoken("No pictures")
        seeSpoken("Standard")
        seeSpoken("Fastest")
    }

    @Test fun deletePrompt() = picture(
        "plugin-chat-delete-prompt",
        "Plugin chat (Delete this chat?)",
        "Bottom sheet asking Delete this chat? with Delete and Keep actions.",
        Light,
        Dark,
        life = { withPluginChat(finishedState(budget = """{"fraction": 0.75, "text": "$7.50 left"}""")) },
    ) {
        openPluginChat()
        see("four hours of work into a two hour gap")
        tapSpoken("Model: $MODEL_NAME")
        seeSpoken("Budget, $7.50 left")
        tapIcon("Back")
        see("Delete this chat?")
        waitUntilGone("Budget, $7.50 left")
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

    private fun attachWaitingFiles() {
        val inst = InstrumentationRegistry.getInstrumentation()
        inst.runOnMainSync {
            val activity = ActivityLifecycleMonitorRegistry.getInstance()
                .getActivitiesInStage(Stage.RESUMED)
                .filterIsInstance<MainActivity>()
                .first()
            val app = ViewModelProvider(activity)[App::class.java]
            val dir = File(activity.cacheDir, PluginChatModel.PENDING_DIR).apply { mkdirs() }
            val photo = File(dir, "pic-hill").apply { writeBytes(MadeUpFiles.photo) }
            val pdf = File(dir, "pic-quote").apply { writeText("%PDF-1.4 sample quote") }
            app.pluginChat.addPendingFiles(
                listOf(
                    PluginChatModel.PendingFile("pic-hill", "Hill.jpg", "image/jpeg", photo.length(), photo),
                    PluginChatModel.PendingFile("pic-quote", "Quote.pdf", "application/pdf", pdf.length(), pdf),
                ),
            )
        }
    }

    private fun withPluginChat(
        stateJson: String,
        streamingReply: String? = null,
        sendRefusal: String? = null,
    ): MadeUpLife {
        val compact = stateJson.lines().joinToString("") { it.trim() }
        val ndjson = buildString {
            append("""{"chat":$compact}""").append('\n')
            if (streamingReply != null) {
                append("""{"reply":${JsonPrimitive(streamingReply)}}""").append('\n')
            }
        }
        return MadeUpLife(
            says = mapOf("read_life_conversation" to threadWithMainSession(), "read_settings" to MadeUpLife.settings(MadeUpLife.READY_AI)),
            pluginChat = { request ->
                when {
                    request.url.encodedPath == "/plugin-chat" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/json")
                        .body(compact)
                        .build()
                    request.url.encodedPath == "/plugin-chat/stream" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/x-ndjson")
                        .body(ndjson)
                        .build()
                    request.url.encodedPath == "/plugin-chat/send" && sendRefusal != null -> MockResponse.Builder()
                        .code(400)
                        .addHeader("content-type", "text/plain")
                        .body(sendRefusal)
                        .build()
                    request.url.encodedPath == "/plugin-chat/files/att_photo" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "image/jpeg")
                        .body(Buffer().write(MadeUpFiles.photo))
                        .build()
                    request.url.encodedPath == "/plugin-chat/files/att_pdf" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/pdf")
                        .body("%PDF-1.4 sample")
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

    private fun modelsJson(): String = """
        [
          {"id": "$MODEL_ID", "name": "$MODEL_NAME", "detail": "$MODEL_DETAIL", "family": "$MODEL_ID", "takesPictures": true},
          {"id": "$MODEL_ID:fastest", "name": "$MODEL_NAME", "detail": "$MODEL_DETAIL", "variant": "Fastest", "family": "$MODEL_ID", "takesPictures": true},
          {"id": "$MODEL_ID:cheapest", "name": "$MODEL_NAME", "detail": "$MODEL_DETAIL", "variant": "Cheapest", "family": "$MODEL_ID", "takesPictures": true},
          {"id": "example/text-preview", "name": "Example Text", "detail": "Preview", "family": "example/text-preview", "takesPictures": false}
        ]
    """.trimIndent()

    private fun currentModelJson(): String =
        """{"id": "$MODEL_ID", "name": "$MODEL_NAME", "detail": "$MODEL_DETAIL", "family": "$MODEL_ID", "takesPictures": true}"""

    private fun emptyState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": ${currentModelJson()},
          "models": ${modelsJson()},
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

    private fun finishedState(budget: String = "null"): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": ${currentModelJson()},
          "models": ${modelsJson()},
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
              "ended": "done",
              "files": [
                {"id": "att_photo", "name": "Hill.jpg", "type": "image/jpeg", "size": 48000},
                {"id": "att_pdf", "name": "Quote.pdf", "type": "application/pdf", "size": 4200}
              ]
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
          "budget": $budget,
          "deletion": null,
          "unavailable": null
        }
    """.trimIndent()

    private fun thinkingState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": ${currentModelJson()},
          "models": ${modelsJson()},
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
          "step": null,
          "deletion": null,
          "unavailable": null
        }
    """.trimIndent()

    private fun lookupState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": ${currentModelJson()},
          "models": ${modelsJson()},
          "switches": {
            "continueConversation": false,
            "knowsSituation": true,
            "accessToLife": true
          },
          "messages": [
            {
              "id": "m1",
              "by": "owner",
              "text": "What is on my Thursday calendar?",
              "at": "2026-12-17T09:35:00Z",
              "ended": "done"
            }
          ],
          "isReplying": true,
          "step": {"verb": "Searching", "what": "your calendar"},
          "deletion": null,
          "unavailable": null
        }
    """.trimIndent()

    private fun failedState(): String = """
        {
          "name": "$PLUGIN_NAME",
          "model": ${currentModelJson()},
          "models": ${modelsJson()},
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
          "model": ${currentModelJson()},
          "models": ${modelsJson()},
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
          "model": ${currentModelJson()},
          "models": ${modelsJson()},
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
        const val MODEL_ID = "example/flash-1214"
        const val MODEL_NAME = "Example 4 Flash"
        const val MODEL_DETAIL = "1214"
    }
}
