package com.ericedouard.life.settings

import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.privacy.DataSource
import kotlinx.serialization.SerializationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

/** Pure JVM checks for plugin `IntegrationAppearance` hex parsing, serializer strictness, symbol mapping, and `DataSource` propagation. */
class IntegrationAppearanceTest {
    @Test fun parsesSolidAndPairHexAccentsSafely() {
        val solid = IntegrationAppearance.Accent.Solid("#7c3aed")
        assertEquals(0xFF7C3AEDL, solid.resolveArgb(isDark = false))
        assertEquals(0xFF7C3AEDL, solid.resolveArgb(isDark = true))

        val noHash = IntegrationAppearance.Accent.Solid("0F8F4C")
        assertEquals(0xFF0F8F4CL, noHash.resolveArgb(isDark = false))

        val pair = IntegrationAppearance.Accent.Pair(light = "#112233", dark = "#aabbcc")
        assertEquals(0xFF112233L, pair.resolveArgb(isDark = false))
        assertEquals(0xFFAABBCCL, pair.resolveArgb(isDark = true))

        // Invalid hex returns null without throwing.
        for (bad in listOf("", "#", "#123", "#1234567", "#gggggg", "+12345", "-12345", "not-a-hex")) {
            assertNull("expected null for $bad", parseHexArgb(bad))
            assertNull("expected null solid for $bad", IntegrationAppearance.Accent.Solid(bad).resolveArgb(isDark = false))
        }
        assertNull(IntegrationAppearance.Accent.Pair(light = "#112233", dark = "bad").resolveArgb(isDark = false))
        assertNull(IntegrationAppearance.Accent.Pair(light = "bad", dark = "#aabbcc").resolveArgb(isDark = true))
    }

    @Test fun accentSerializerRequiresStringPrimitivesForPair() {
        assertThrows(SerializationException::class.java) {
            LifeAPI.json.decodeFromString<IntegrationAppearance>("""{"accent":{"light":123456,"dark":"#aabbcc"}}""")
        }
        assertThrows(SerializationException::class.java) {
            LifeAPI.json.decodeFromString<IntegrationAppearance>("""{"accent":{"light":"#112233","dark":true}}""")
        }
    }

    @Test fun dataSourcePropagatesIntegrationAppearance() {
        val view = settingsOf(
            """
            {
              "sections": [],
              "settings": [
                {
                  "key": "sources",
                  "label": "Sources",
                  "section": "sources",
                  "value": ["obsidian", "notes"],
                  "isChanged": true,
                  "control": {"kind": "multi", "options": ["obsidian", "notes"]},
                  "choices": [
                    {"label": "Obsidian", "value": "obsidian"},
                    {"label": "Notes", "value": "notes"}
                  ]
                },
                {
                  "key": "memory.hiddenSources",
                  "label": "Hidden",
                  "section": "sources",
                  "value": [],
                  "isChanged": true,
                  "control": {"kind": "multi", "options": ["obsidian", "notes"]},
                  "choices": [
                    {"label": "Obsidian", "value": "obsidian"},
                    {"label": "Notes", "value": "notes"}
                  ]
                }
              ]
            }
            """.trimIndent(),
        )
        val appearance = IntegrationAppearance(
            accent = IntegrationAppearance.Accent.Pair(light = "#6d28d9", dark = "#a78bfa"),
            symbol = "note.text",
        )
        val integrations = listOf(
            Integration("source:obsidian", "Obsidian", "sources", state = Integration.State.Working, source = "obsidian", appearance = appearance),
            Integration("source:notes", "Notes", "sources", state = Integration.State.Working, source = "notes"),
        )
        val sources = DataSource.all(view, integrations) { it.value }!!
        assertEquals(appearance, sources.first { it.id == "obsidian" }.appearance)
        assertNull(sources.first { it.id == "notes" }.appearance)
    }

    @Test fun mapsKnownPluginSymbolsAndIgnoresUnknownOnes() {
        assertEquals(R.drawable.ic_doc, pluginSymbolDrawable("note.text"))
        assertEquals(R.drawable.ic_sparkle, pluginSymbolDrawable(" sparkles "))
        assertEquals(R.drawable.ic_chat, pluginSymbolDrawable("message"))
        assertEquals(R.drawable.ic_computer, pluginSymbolDrawable("chevron.left.forwardslash.chevron.right"))
        assertEquals(R.drawable.ic_lock, pluginSymbolDrawable("shield"))
        assertEquals(R.drawable.ic_mark, pluginSymbolDrawable("bell"))
        assertEquals(R.drawable.ic_open, pluginSymbolDrawable("link"))
        assertEquals(R.drawable.ic_open, pluginSymbolDrawable("globe"))
        assertEquals(R.drawable.ic_pinned, pluginSymbolDrawable("tag"))
        assertEquals(R.drawable.ic_doc, pluginSymbolDrawable("creditcard"))
        assertEquals(R.drawable.ic_stop, pluginSymbolDrawable("exclamationmark.triangle"))
        assertEquals(R.drawable.ic_tick, pluginSymbolDrawable("checkmark.seal"))
        assertNull(pluginSymbolDrawable("unknown.symbol"))
        assertNull(pluginSymbolDrawable("   "))
        assertNull(pluginSymbolDrawable(null))
    }
}
