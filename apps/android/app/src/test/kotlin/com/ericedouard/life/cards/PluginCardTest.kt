package com.ericedouard.life.cards

import com.ericedouard.life.R
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.PluginCard
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.thread.ThreadRequestPresentation
import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneOffset

class PluginCardTest {
    private val clock = HisClock(ZoneOffset.UTC, is24Hour = true)

    private fun cardJson(pluginJson: String? = null): String = buildString {
        append(
            """
            {
              "ref": "dec_plugin_1",
              "cardVersion": "v1",
              "group": "agent question",
              "title": "Add Gemini Live",
              "question": "Add Gemini Live?",
              "asker": "owner",
              "context": "plugin:gemini-live permissions:live_voice,network",
              "options": [
                {"id": "allow", "label": "Add plugin"},
                {"id": "deny", "label": "Don’t add", "icon": "no"}
              ],
              "recommended": "allow",
              "clips": [],
              "likelyPeople": [],
              "links": []
            """.trimIndent(),
        )
        if (pluginJson != null) {
            append(",\"plugin\":")
            append(pluginJson)
        }
        append("}")
    }

    @Test fun decodesKnownPluginCardAndAccentPair() {
        val raw = cardJson(
            """
            {
              "id": "gemini-live",
              "name": "Gemini Live",
              "description": "Talk with Life out loud.",
              "appearance": {"symbol": "wave", "accent": {"light": "#1A73E8", "dark": "#8AB4F8"}},
              "facts": [
                {"icon": "microphone", "title": "Hears you", "detail": "Only while you talk with it"},
                {"icon": "chat", "title": "Sees your Life chat", "detail": "Recent messages, and names close to one you say"},
                {"icon": "network", "title": "Sends this to Google", "detail": "With your own key"},
                {"icon": "computer", "title": "Runs on your computer", "detail": "Add only plugins you trust"}
              ]
            }
            """.trimIndent(),
        )
        val card = wireJson.decodeFromString<RequestForOwner>(raw)
        val plugin = card.plugin
        assertNotNull(plugin)
        assertEquals("gemini-live", plugin!!.id)
        assertEquals("Gemini Live", plugin.name)
        assertEquals("Talk with Life out loud.", plugin.description)
        assertEquals("wave", plugin.appearance?.symbol)
        assertEquals(0xFF1A73E8L, plugin.appearance?.resolveArgb(isDark = false))
        assertEquals(0xFF8AB4F8L, plugin.appearance?.resolveArgb(isDark = true))
        assertEquals(4, plugin.facts.size)
        assertEquals(PluginCard.Fact.Icon.MICROPHONE, plugin.facts[0].icon)
        assertEquals(R.drawable.ic_mic, pluginFactIconDrawable(plugin.facts[0].icon))
        assertEquals(R.drawable.ic_chat, pluginFactIconDrawable(plugin.facts[1].icon))
        assertEquals(R.drawable.ic_open, pluginFactIconDrawable(plugin.facts[2].icon))
        assertEquals(R.drawable.ic_computer, pluginFactIconDrawable(plugin.facts[3].icon))
    }

    @Test fun unknownFactIconDecodesToNeutralGlyphAndNeverFailsCard() {
        val raw = cardJson(
            """
            {
              "id": "future-plugin",
              "name": "Future Plugin",
              "facts": [
                {"icon": "hologram_beam", "title": "Does something new"}
              ]
            }
            """.trimIndent(),
        )
        val card = wireJson.decodeFromString<RequestForOwner>(raw)
        val plugin = card.plugin!!
        assertNull(plugin.description)
        assertNull(plugin.appearance)
        assertEquals(1, plugin.facts.size)
        assertEquals(PluginCard.Fact.Icon.UNKNOWN, plugin.facts[0].icon)
        assertNull(plugin.facts[0].detail)
        assertEquals(R.drawable.ic_sparkle, pluginFactIconDrawable(plugin.facts[0].icon))
    }

    @Test fun malformedAppearanceNeverFailsCard() {
        val raw = cardJson(
            """
            {
              "id": "odd-plugin",
              "name": "Odd Plugin",
              "appearance": {"symbol": "wave", "accent": {"light": 123, "dark": "bad"}},
              "facts": [{"icon": "tool", "title": "Gives Life new tools"}]
            }
            """.trimIndent(),
        )
        val card = wireJson.decodeFromString<RequestForOwner>(raw)
        val plugin = card.plugin!!
        assertEquals("wave", plugin.appearance?.symbol)
        assertNull(plugin.appearance?.resolveArgb(isDark = false))
        assertNull(plugin.appearance?.resolveArgb(isDark = true))
    }

    @Test fun pluginPresentationAppliesOnlyWhenPluginIsSet() {
        val pluginCard = wireJson.decodeFromString<RequestForOwner>(
            cardJson("""{"id":"gemini-live","name":"Gemini Live","asks":"add","facts":[{"icon":"microphone","title":"Hears you"}]}"""),
        )
        val ordinaryCard = wireJson.decodeFromString<RequestForOwner>(cardJson(pluginJson = null))

        val pluginItem = RequestThreadItem(
            ref = pluginCard.ref,
            state = RequestThreadItem.State.NEEDS_YOU,
            isOpen = true,
            card = pluginCard,
        )
        val ordinaryItem = RequestThreadItem(
            ref = ordinaryCard.ref,
            state = RequestThreadItem.State.NEEDS_YOU,
            isOpen = true,
            card = ordinaryCard,
        )

        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(pluginItem, pluginItem.ref))
        assertEquals(
            ThreadRequestPresentation.Verb.REVIEW,
            ThreadRequestPresentation.verb(pluginItem, ThreadRequestPresentation.Row),
        )
        assertTrue(ThreadRequestPresentation.evaluate(ordinaryItem, ordinaryItem.ref) is ThreadRequestPresentation.InlineAction)
    }

    @Test fun settledPluginRowReportsAddedOrNotAdded() {
        val plugin = PluginCard(
            id = "gemini-live",
            name = "Gemini Live",
            asks = PluginCard.Asks.ADD,
            facts = listOf(PluginCard.Fact(PluginCard.Fact.Icon.MICROPHONE, "Hears you")),
        )
        val added = RequestThreadItem(
            ref = "dec_p1",
            state = RequestThreadItem.State.SETTLED,
            isOpen = false,
            closed = RequestThreadItem.Closed(
                title = "Add Gemini Live",
                answer = RequestThreadItem.Closed.Answer(options = listOf("allow")),
                plugin = plugin,
            ),
        )
        val denied = RequestThreadItem(
            ref = "dec_p2",
            state = RequestThreadItem.State.SETTLED,
            isOpen = false,
            closed = RequestThreadItem.Closed(
                title = "Add Gemini Live",
                answer = RequestThreadItem.Closed.Answer(options = listOf("deny")),
                plugin = plugin,
            ),
        )
        val ordinary = RequestThreadItem(
            ref = "dec_plain",
            state = RequestThreadItem.State.SETTLED,
            isOpen = false,
            closed = RequestThreadItem.Closed(
                title = "Plain choice",
                answer = RequestThreadItem.Closed.Answer(options = listOf("allow")),
            ),
        )

        assertEquals("Added" to true, pluginSettledStatus(added))
        assertEquals("Added", closedLine(added, null, null, clock).words)
        assertEquals("Not added" to false, pluginSettledStatus(denied))
        assertEquals("Not added", closedLine(denied, null, null, clock).words)
        val turnOn = plugin.copy(asks = PluginCard.Asks.TURN_ON)
        val turnedOn = added.copy(closed = added.closed!!.copy(plugin = turnOn))
        val keptOff = denied.copy(closed = denied.closed!!.copy(plugin = turnOn))
        assertEquals("Turned on" to true, pluginSettledStatus(turnedOn))
        assertEquals("Kept off" to false, pluginSettledStatus(keptOff))
        assertNull(pluginSettledStatus(ordinary))
        assertEquals("Settled", closedLine(ordinary, null, null, clock).words)

        val openCard = wireJson.decodeFromString<RequestForOwner>(
            cardJson("""{"id":"gemini-live","name":"Gemini Live","asks":"add","facts":[{"icon":"microphone","title":"Hears you"}]}"""),
        )
        val ok = ActionState.Succeeded(
            proof = ActionProof.Answered(AnswerResult(ref = openCard.ref, kind = "answered")),
            steps = emptyList(),
        )
        assertEquals("✓ Added", doneTickLabel(ok, AnswerRequest(ref = openCard.ref, options = listOf("allow"), cardVersion = "v1"), openCard))
        val turnOnCard = wireJson.decodeFromString<RequestForOwner>(
            cardJson("""{"id":"gemini-live","name":"Gemini Live","asks":"turnOn","facts":[]}"""),
        )
        assertEquals(PluginCard.Asks.TURN_ON, turnOnCard.plugin?.asks)
        assertEquals("✓ Turned on", doneTickLabel(ok, AnswerRequest(ref = turnOnCard.ref, options = listOf("allow"), cardVersion = "v1"), turnOnCard))
        assertEquals("✓ Not added", doneTickLabel(ok, AnswerRequest(ref = openCard.ref, options = listOf("deny"), cardVersion = "v1"), openCard))
    }
}
