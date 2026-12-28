package com.ericedouard.life.messaging

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import com.ericedouard.life.answers.DraftReader
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ChatFormattingTest {
    @Serializable
    private data class FixtureFile(val cases: List<FixtureCase>)

    @Serializable
    private data class FixtureSpan(
        val text: String,
        val styles: List<String>,
        val href: String? = null,
    )

    @Serializable
    private data class FixtureCase(
        val id: String,
        val syntax: String,
        val features: List<String>,
        val input: String,
        val plain: String,
        val spans: List<FixtureSpan> = emptyList(),
    )

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun sharedFixtureCasesMatchSpecAndRenderedSpans() {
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

            // Verify rendered AnnotatedString spans match the fixture's expected styles and link annotations
            val rendered = buildFormattedAnnotatedString(
                text = c.input,
                supported = c.features.toSet(),
                syntax = syntax,
                linkColour = Color.Blue,
                mentionColour = Color.Blue,
                mutedColour = Color.Gray,
                ink = Color.Black,
                mentions = emptyList(),
                showLinkDestinations = false,
                openLink = {},
            )
            for (expected in c.spans) {
                for (style in expected.styles) {
                    when (style) {
                        "bold" -> assertTrue(
                            "${c.id}: missing bold span for ${expected.text}",
                            rendered.spanStyles.any { it.item.fontWeight == FontWeight.Bold && rendered.text.substring(it.start, it.end) == expected.text },
                        )
                        "italic" -> assertTrue(
                            "${c.id}: missing italic span for ${expected.text}",
                            rendered.spanStyles.any { it.item.fontStyle == FontStyle.Italic && rendered.text.substring(it.start, it.end) == expected.text },
                        )
                        "strikethrough" -> assertTrue(
                            "${c.id}: missing strike span for ${expected.text}",
                            rendered.spanStyles.any { it.item.textDecoration == TextDecoration.LineThrough && rendered.text.substring(it.start, it.end) == expected.text },
                        )
                        "underline" -> assertTrue(
                            "${c.id}: missing underline span for ${expected.text}",
                            rendered.spanStyles.any { it.item.textDecoration == TextDecoration.Underline && rendered.text.substring(it.start, it.end) == expected.text },
                        )
                        "inline_code" -> assertTrue(
                            "${c.id}: missing code span for ${expected.text}",
                            rendered.spanStyles.any { it.item.fontFamily == FontFamily.Monospace && rendered.text.substring(it.start, it.end) == expected.text },
                        )
                        "link" -> assertTrue(
                            "${c.id}: missing link annotation for ${expected.text}",
                            rendered.getLinkAnnotations(0, rendered.length).any {
                                (it.item as? LinkAnnotation.Clickable)?.tag == expected.href &&
                                    rendered.text.substring(it.start, it.end) == expected.text
                            },
                        )
                    }
                }
            }
            if (c.spans.none { "link" in it.styles }) {
                // Unsafe, matrix.to, and misleading links must NEVER produce clickable Markdown link annotations
                if (c.id == "unsafe-and-matrix-to-links-blocked" || c.id == "misleading-link-label-degrades") {
                    assertTrue(
                        "${c.id}: unexpected link annotation for blocked/misleading href",
                        rendered.getLinkAnnotations(0, rendered.length).none {
                            val tag = (it.item as? LinkAnnotation.Clickable)?.tag.orEmpty()
                            tag.startsWith("javascript:") || "matrix.to" in tag || tag == "https://other.org/a" && rendered.text.substring(it.start, it.end) == "example.com"
                        },
                    )
                }
            }
        }
    }

    @Test
    fun approvalDraftsRevealFullLinkDestinationsAndFastPathSkipsPlainMessages() {
        val rendered = buildFormattedAnnotatedString(
            text = "See [docs](https://example.com/secret?x=1) and [example.com](https://example.com/phish)",
            supported = setOf("inline_link"),
            syntax = ChatFormatting.Syntax.MARKDOWN,
            linkColour = Color.Blue,
            mentionColour = Color.Blue,
            mutedColour = Color.Gray,
            ink = Color.Black,
            mentions = emptyList(),
            showLinkDestinations = true,
            openLink = {},
        )
        assertTrue(rendered.text.contains("docs (https://example.com/secret?x=1)"))
        assertTrue(rendered.text.contains("example.com (https://example.com/phish)"))

        // Unsupported punctuation & unsupported fenced code blocks stay visible alongside supported formatting
        val mixed = buildFormattedAnnotatedString(
            text = "**yes** <u>literal</u> ||stay||\n\n```js\nconst x = 1;\n```",
            supported = setOf("bold"),
            syntax = ChatFormatting.Syntax.WHATSAPP,
            linkColour = Color.Blue,
            mentionColour = Color.Blue,
            mutedColour = Color.Gray,
            ink = Color.Black,
            mentions = emptyList(),
            showLinkDestinations = true,
            openLink = {},
        )
        assertEquals("yes <u>literal</u> ||stay||\n\n```js\nconst x = 1;\n```", mixed.text)
        assertTrue(mixed.spanStyles.any { it.item.fontWeight == FontWeight.Bold && mixed.text.substring(it.start, it.end) == "yes" })

        // Outer formatting delimiter spanning a URL containing the same delimiter does NOT close inside the URL
        val outerUrl = buildFormattedAnnotatedString(
            text = "*See https://example.org/a*/@Sam here* hi",
            supported = setOf("bold"),
            syntax = ChatFormatting.Syntax.WHATSAPP,
            linkColour = Color.Blue,
            mentionColour = Color.Blue,
            mutedColour = Color.Gray,
            ink = Color.Black,
            mentions = emptyList(),
            showLinkDestinations = false,
            openLink = {},
        )
        assertEquals("See https://example.org/a*/@Sam here hi", outerUrl.text)
        assertTrue(
            outerUrl.spanStyles.any {
                it.item.fontWeight == FontWeight.Bold &&
                    outerUrl.text.substring(it.start, it.end) == "See https://example.org/a*/@Sam here"
            },
        )

        // Leading underscore before URL protects internal `_`, and trailing closing delimiter after URL still closes formatting
        val leadingUnderUrl = buildFormattedAnnotatedString(
            text = "_https://example.org/a_/@Sam here_ hi",
            supported = setOf("italic"),
            syntax = ChatFormatting.Syntax.WHATSAPP,
            linkColour = Color.Blue,
            mentionColour = Color.Blue,
            mutedColour = Color.Gray,
            ink = Color.Black,
            mentions = emptyList(),
            showLinkDestinations = false,
            openLink = {},
        )
        assertEquals("https://example.org/a_/@Sam here hi", leadingUnderUrl.text)
        assertTrue(
            leadingUnderUrl.spanStyles.any {
                it.item.fontStyle == FontStyle.Italic &&
                    leadingUnderUrl.text.substring(it.start, it.end) == "https://example.org/a_/@Sam here"
            },
        )

        val trailingBoldUrl = buildFormattedAnnotatedString(
            text = "**See https://example.org/a** hi",
            supported = setOf("bold"),
            syntax = ChatFormatting.Syntax.MARKDOWN,
            linkColour = Color.Blue,
            mentionColour = Color.Blue,
            mutedColour = Color.Gray,
            ink = Color.Black,
            mentions = emptyList(),
            showLinkDestinations = false,
            openLink = {},
        )
        assertEquals("See https://example.org/a hi", trailingBoldUrl.text)
        assertTrue(
            trailingBoldUrl.spanStyles.any {
                it.item.fontWeight == FontWeight.Bold &&
                    trailingBoldUrl.text.substring(it.start, it.end) == "See https://example.org/a"
            },
        )

        // Misleading domains regardless of TLD (.com, .store, .zip) are rejected
        assertTrue(ChatFormatting.isMisleadingLinkLabel("example.com", "https://other.org/a"))
        assertTrue(ChatFormatting.isMisleadingLinkLabel("example.store", "https://other.org/a"))
        assertTrue(ChatFormatting.isMisleadingLinkLabel("example.zip", "https://other.org/a"))
        assertFalse(ChatFormatting.isMisleadingLinkLabel("example.com", "https://example.com/a"))

        // Zero-allocation fast path skips plain sentences (including periods/decimals) and catches syntax markers
        assertFalse(ChatFormatting.mayContainFormatting("See you at 7pm tonight!"))
        assertFalse(ChatFormatting.mayContainFormatting("See you tomorrow. Version 2.5 is ready."))
        assertFalse(ChatFormatting.mayContainFormatting("1.5 hours left."))
        assertTrue(ChatFormatting.mayContainFormatting("1. First item"))
        assertTrue(ChatFormatting.mayContainFormatting("Intro\n12. Twelfth item"))
        assertTrue(ChatFormatting.mayContainFormatting("*bold*"))

        // Bounded LRU AnnotatedString cache reuses built spans across LazyColumn recycles
        val first = buildFormattedAnnotatedStringCached(
            text = "*Recycle* check with _italic_ and `code`",
            supported = setOf("bold", "italic", "inline_code"),
            syntax = ChatFormatting.Syntax.WHATSAPP,
            linkColour = Color.Blue,
            mentionColour = Color.Blue,
            mutedColour = Color.Gray,
            ink = Color.Black,
            mentions = emptyList(),
            showLinkDestinations = false,
            openLink = {},
        )
        val second = buildFormattedAnnotatedStringCached(
            text = "*Recycle* check with _italic_ and `code`",
            supported = setOf("bold", "italic", "inline_code"),
            syntax = ChatFormatting.Syntax.WHATSAPP,
            linkColour = Color.Blue,
            mentionColour = Color.Blue,
            mutedColour = Color.Gray,
            ink = Color.Black,
            mentions = emptyList(),
            showLinkDestinations = false,
            openLink = {},
        )
        assertSame(first, second)

        // 500-message warm recycle pass stays well inside 120fps frame budget (8.3ms/frame)
        val samples = (0 until 100).map { i ->
            when (i % 4) {
                0 -> "See you at ${i}pm tomorrow. Sounds good."
                1 -> "*Update #$i*: check _this_ and `code_$i` please."
                2 -> "1. Item $i\n2. Next *bold* item"
                else -> "> Quote $i\nReply with ~strike~"
            }
        }
        val features = setOf("bold", "italic", "strikethrough", "inline_code", "blockquote", "ordered_list")
        for (msg in samples) {
            buildFormattedAnnotatedStringCached(msg, features, ChatFormatting.Syntax.WHATSAPP, Color.Blue, Color.Blue, Color.Gray, Color.Black, emptyList(), false, {})
        }
        val startNs = System.nanoTime()
        repeat(5) {
            for (msg in samples) {
                buildFormattedAnnotatedStringCached(msg, features, ChatFormatting.Syntax.WHATSAPP, Color.Blue, Color.Blue, Color.Gray, Color.Black, emptyList(), false, {})
            }
        }
        val warmMs = (System.nanoTime() - startNs) / 1_000_000L
        assertTrue("500 warm cached recycles took ${warmMs}ms (expected < 100ms)", warmMs < 100L)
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

        val draft = json.decodeFromString(
            DraftReader,
            """{"to":"Sam","channel":"whatsapp","text":"*Hello*","formatting":["bold","italic"]}""",
        )
        assertEquals(listOf("bold", "italic"), draft.formatting)
        assertTrue(draft.isShownWhole(setOf("to", "channel", "text")))

        assertFalse(ChatFormatting.isSafeOutboundUrl("javascript:alert(1)"))
        assertFalse(ChatFormatting.isSafeOutboundUrl("https://matrix.to/#/@wa_ana:life.local"))
        assertTrue(ChatFormatting.isSafeOutboundUrl("https://example.com/path"))
    }
}
