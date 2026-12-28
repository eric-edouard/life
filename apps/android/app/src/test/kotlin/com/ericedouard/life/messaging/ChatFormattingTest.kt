package com.ericedouard.life.messaging

import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.Wire
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ChatFormattingTest {
    @Serializable
    private data class FixtureFile(val cases: List<FixtureCase>)

    @Serializable
    private data class FixtureCase(
        val id: String,
        val syntax: String,
        val features: List<String>,
        val input: String,
        val plain: String,
    )

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun sharedFixtureCasesMatchSpec() {
        // Resolve repo root from apps/android/app (Gradle working dir) or repo root
        val candidates = listOf(
            File("fixtures/messaging-formatting-cases.json"),
            File("../fixtures/messaging-formatting-cases.json"),
            File("../../fixtures/messaging-formatting-cases.json"),
            File("../../../fixtures/messaging-formatting-cases.json"),
        )
        val file = candidates.firstOrNull { it.isFile }
            ?: error("Could not locate fixtures/messaging-formatting-cases.json from ${File(".").absolutePath}")
        val fixture = json.decodeFromString<FixtureFile>(file.readText())
        assertTrue(fixture.cases.isNotEmpty())
        for (c in fixture.cases) {
            val syntax = if (c.syntax == "whatsapp") ChatFormatting.Syntax.WHATSAPP else ChatFormatting.Syntax.MARKDOWN
            assertEquals(c.id, c.plain, ChatFormatting.plainText(c.input, syntax))
        }
    }

    @Test
    fun chatTakesAndDraftDecodeOptionalFormattingAndKeepIsShownWhole() {
        val takes = json.decodeFromString<ChatTakes>(
            """{"file":true,"mentions":true,"reaction":true,"reply":true,"typing":false,"readReceipts":false,"edit":false,"unsend":false,"formatting":["bold","italic","unordered_list"]}""",
        )
        assertEquals(listOf("bold", "italic", "unordered_list"), takes.formatting)

        val plainTakes = json.decodeFromString<ChatTakes>(
            """{"file":true,"mentions":false,"reaction":false,"reply":false,"typing":false,"readReceipts":false,"edit":false,"unsend":false}""",
        )
        assertEquals(emptyList<String>(), plainTakes.formatting)

        val draft = Wire.json.decodeFromString(
            Draft.serializer(),
            """{"to":"Sam","channel":"whatsapp","text":"*Hello*","formatting":["bold","italic"],"${'$'}fields":["to","channel","text","formatting"]}""",
        )
        assertEquals(listOf("bold", "italic"), draft.formatting)
        assertTrue(draft.isShownWhole(setOf("to", "channel", "text")))

        // Unsafe and matrix.to links stay blocked
        assertFalse(ChatFormatting.isSafeOutboundUrl("javascript:alert(1)"))
        assertFalse(ChatFormatting.isSafeOutboundUrl("https://matrix.to/#/@wa_ana:life.local"))
        assertTrue(ChatFormatting.isSafeOutboundUrl("https://example.com/path"))
        assertTrue(ChatFormatting.isMisleadingLinkLabel("https://bank.example.com", "https://evil.example.org"))
    }
}
