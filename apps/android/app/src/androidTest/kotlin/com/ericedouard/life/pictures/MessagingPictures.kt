package com.ericedouard.life.pictures

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.Base64

class MessagingPictures : Pictures() {
    @Test fun chats() = picture(
        "chats", "Messaging", "His chats, pinned first: pictures, a group, two networks on one person, a draft, muted and unread ones, and what is wrong with a network.",
        Light, Dark, LargeText, Wide, life = ::withChats,
    ) {
        tap("Messaging")
        see("Inês Carvalho")
    }

    @Test fun filtered() = picture(
        "chats-filtered", "Messaging, one network picked", "Telegram picked over the list: its chats alone, whichever network a person wrote on last.",
        Light, LargeText, life = ::withChats,
    ) {
        tap("Messaging")
        see("Inês Carvalho")
        tap("Telegram")
        see("Building 12, second staircase and garage")
    }

    @Test fun nothingOnThatNetwork() = picture("chats-filtered-none", "Messaging, one network picked", "No chat on the network he picked.", life = { life(MadeUpChats.oneChat) }) {
        tap("Messaging")
        see("Marta Lindqvist")
        tap("Telegram")
        see("No chats on Telegram yet")
    }

    @Test fun typing() = picture(
        "chats-typing", "Messaging", "Two of them are typing: by name in a group, without one alone.",
        life = { withChats(MadeUpLife.CHAT_CHANGES to MadeUpChats.typing) },
    ) {
        tap("Messaging")
        see("Rui is typing")
    }

    @Test fun olderChats() = picture("chats-older", "Messaging, scrolled down", "Older chats, a bare number, and the way to the archived ones.", life = ::withChats) {
        tap("Messaging")
        see("Inês Carvalho")
        scrollTo("Archived (1)")
    }

    @Test fun archived() = picture("chats-archived", "Messaging, archived chats", "The chats he archived in Life, on their own page.", life = ::withChats) {
        tap("Messaging")
        see("Inês Carvalho")
        scrollTo("Archived (1)")
        tap("Archived (1)")
        see("Padel on Sundays")
    }

    @Test fun noNetwork() = picture("chats-no-network", "Messaging", "No network connected yet.", life = { life(MadeUpLife.fixture("read_chat_list_no_source")!!) }) {
        tap("Messaging")
        see("Connect your chats")
    }

    @Test fun outOfReach() = picture("chats-out-of-reach", "Messaging", "The computer went out of reach: the chats read last stay.", life = ::withChats) {
        tap("Messaging")
        see("Inês Carvalho")
        loseTheComputer()
        see("Your computer isn’t answering")
        see("Inês Carvalho")
    }

    private fun withChats(vararg more: Pair<String, String>) = life(
        MadeUpChats.list, MadeUpLife.ARCHIVED_CHATS to MadeUpChats.archived, "read_people_and_organization_pictures" to MadeUpChats.pictures, *more,
    )

    private fun life(chats: String, vararg more: Pair<String, String>) =
        MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread, "read_chat_list" to chats) + more)
}

/** Nobody here exists. */
private object MadeUpChats {
    private val INES = "a".repeat(32)
    private val THEO = "b".repeat(32)
    private val BAKERY = "c".repeat(32)

    val list = list(
        archivedCount = 1,
        chat("Inês Carvalho", "09:31", "Perfect, 13:30 at Café Moinho. I’ll book the table outside if the rain waits", picture = one(INES), pinned = 1, unread = 2, networks = listOf("whatsapp", "telegram")),
        chat("Família", "09:12", "Who picks up Theo from swimming tonight?", from = "Rui", isGroup = true, picture = stack(INES, THEO, more = 2), pinned = 2, unread = 14),
        chat("Marta Lindqvist", "08:55", "Friday between 9 and 11, will you be home?", draft = "Yes, I’m home until noon. The boiler is in the kitchen, second door", network = "imessage"),
        chat("Oficina Azul", "2026-12-16T17:20", "Voice message", kind = "voice", isOrganization = true),
        chat("Padaria do Largo", "2026-12-16T09:05", "Your order is ready", isOrganization = true, picture = one(BAKERY), network = "messenger", isMarkedUnread = true),
        chat("Theo", "2026-12-15T20:44", "Photo", kind = "photo", isFromMe = true, picture = one(THEO)),
        chat("Building 12, second staircase and garage", "2026-12-14T11:00", "The lift is repaired, thank you all for your patience", from = "Álvaro", isGroup = true, unread = 1204, isMuted = true, network = "telegram"),
        chat("Nadia Okafor", "2026-12-12T18:30", "Thanks!", network = "linkedin", isFromMe = true),
        chat("+351 900 000 001", "2026-12-08T10:12", "Your parcel arrives tomorrow", network = "whatsapp"),
        chat("Yuki", "2026-11-30T08:00", "See you in spring 🌸", network = "line"),
        chat("Studio Norte", "2025-12-20T08:00", "Happy holidays from all of us", network = "instagram", isOrganization = true),
    )

    val oneChat = list(archivedCount = 0, chat("Marta Lindqvist", "08:55", "Friday between 9 and 11, will you be home?"))

    val typing = buildJsonObject {
        put("cursor", "made-up")
        putJsonArray("events") {
            for ((chat, name) in listOf("chat:whatsapp|Família" to "Rui", "chat:telegram|Inês Carvalho" to "Inês")) addJsonObject {
                putJsonObject("data") {
                    put("chat", chat)
                    put("changes", JsonArray(listOf(JsonPrimitive("typing"))))
                    put("typing", JsonArray(listOf(JsonPrimitive(name))))
                }
            }
        }
    }.toString()

    val archived = list(archivedCount = 1, chat("Padel on Sundays", "2026-12-06T21:10", "Court 3 at ten?", from = "Bruno", isGroup = true))

    val pictures = buildJsonObject {
        putJsonArray("missing") {}
        putJsonArray("pictures") {
            listOf(INES to (0xFFE2A76F to 0xFF7A3B69), THEO to (0xFF6FB7E2 to 0xFF1F4E5F), BAKERY to (0xFFF0D9A8 to 0xFFB5651D)).forEach { (id, colours) ->
                addJsonObject {
                    put("id", id)
                    put("mime", "image/jpeg")
                    put("data", drawn(colours.first.toInt(), colours.second.toInt()))
                }
            }
        }
    }.toString()

    private fun drawn(from: Int, to: Int): String {
        val picture = Bitmap.createBitmap(216, 216, Bitmap.Config.ARGB_8888)
        Canvas(picture).apply {
            drawPaint(Paint().apply { shader = LinearGradient(0f, 0f, 216f, 216f, from, to, Shader.TileMode.CLAMP) })
            val light = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(180, 255, 255, 255) }
            drawCircle(108f, 86f, 38f, light)
            drawCircle(108f, 206f, 76f, light)
        }
        return Base64.getEncoder().encodeToString(ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray())
    }

    private fun one(id: String) = buildJsonObject { put("id", id) }
    private fun stack(vararg ids: String, more: Int) = buildJsonObject {
        put("stack", JsonArray(ids.map(::JsonPrimitive)))
        put("more", more)
    }

    private fun list(archivedCount: Int, vararg chats: JsonObject) = buildJsonObject {
        put("version", "made-up")
        put("chats", JsonArray(chats.toList()))
        put("earlier", JsonNull)
        put("unreadChats", 3)
        put("archivedCount", archivedCount)
        putJsonArray("networkReach") {
            for ((source, label, state) in listOf(
                Triple("whatsapp", "WhatsApp", "ready"), Triple("telegram", "Telegram", "ready"), Triple("instagram", "Instagram", "signed_out"),
                Triple("linkedin", "LinkedIn", "ready"),
            )) addJsonObject {
                put("source", source)
                put("label", label)
                put("state", state)
                put("reads", state == "signed_out")
            }
        }
    }.toString()

    /** `at`: an hour of the made-up day, or another day's. */
    private fun chat(
        name: String, at: String, words: String, from: String? = null, kind: String = "text", isFromMe: Boolean = false, isGroup: Boolean = false,
        isOrganization: Boolean = false, picture: JsonObject? = null, pinned: Int? = null, unread: Int = 0, isMarkedUnread: Boolean = false,
        isMuted: Boolean = false, draft: String? = null, network: String = "whatsapp", networks: List<String>? = null,
    ) = buildJsonObject {
        val moment = if ('T' in at) "$at:00.000Z" else "2026-12-17T$at:00.000Z"
        put("ref", if (networks == null) "chat:$network|$name" else null)
        put("person", if (networks == null) null else "person:$name")
        put("source", networks?.first() ?: network)
        put("name", name)
        put("partyKind", if (isGroup) null else if (isOrganization) "organization" else "person")
        put("picture", picture ?: JsonNull)
        put("isGroup", isGroup)
        put("unread", unread)
        putJsonObject("last") {
            put("at", moment)
            put("fromMe", isFromMe)
            put("kind", kind)
            put("preview", words)
            put("senderName", from)
        }
        putJsonObject("marks") {
            put("pinned", pinned)
            put("mutedUntil", if (isMuted) "always" else null)
            put("markedUnread", isMarkedUnread)
        }
        if (networks != null) putJsonArray("merged") {
            networks.forEachIndexed { index, source ->
                addJsonObject {
                    put("ref", "chat:$source|$name")
                    putJsonObject("last") { put("at", if (index == 0) moment else "2026-12-10T08:00:00.000Z") }
                }
            }
        }
        if (draft != null) putJsonObject("draft") { put("preview", draft) }
    }
}
