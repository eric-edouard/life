package com.ericedouard.life.answers

import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.cards.AppointmentChange
import com.ericedouard.life.people.PersonNow
import com.ericedouard.life.push.PushKind
import com.ericedouard.life.search.PhoneSearchHit
import com.ericedouard.life.search.PhoneSearchReply
import com.ericedouard.life.settings.DestinationAccess
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingControl
import com.ericedouard.life.settings.agents.RegisteredAgent
import com.ericedouard.life.settings.agents.RegisteredAgents
import com.ericedouard.life.settings.networks.DraftAlerts
import com.ericedouard.life.settings.networks.NetworkReach
import com.ericedouard.life.settings.phone.ComputerLoad
import com.ericedouard.life.settings.Yesterday
import com.ericedouard.life.thread.AskRequest
import com.ericedouard.life.thread.PressAsk
import com.ericedouard.life.thread.PressTurn
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Life's real cards and answers (`fixtures/wire/life/`, written by its server tests): a drift in the wire fails here. */
class FixturesTest {
    private val files = File("../../../fixtures/wire/life").list()!!.filter { it.endsWith(".json") }.sorted()
    private fun read(file: String) = wireJson.parseToJsonElement(fixture(file))

    private fun objects(e: JsonElement): List<JsonObject> = when (e) {
        is JsonObject -> listOf(e) + e.values.flatMap(::objects)
        is JsonArray -> e.flatMap(::objects)
        else -> emptyList()
    }

    private inline fun <reified T : Enum<T>> serializedWires(vararg exclude: T): Set<String> =
        enumValues<T>()
            .filterNot { it in exclude }
            .map { wireJson.encodeToJsonElement(it).jsonPrimitive.content }
            .toSet() - "unknown"

    /** Wherever a fixture holds a whole card, nested ones too. */
    @Test fun everyCardDecodes() {
        val seen = mutableSetOf<String>()
        for (file in files) for (o in objects(read(file)).filter { it.keys.containsAll(listOf("cardVersion", "group", "question", "options", "links")) }) {
            val card = runCatching { wireJson.decodeFromJsonElement<RequestForOwner>(o) }
                .getOrElse { throw AssertionError("$file ${o["ref"]}", it) }
            assertTrue("$file ${card.ref}", card.group != RequestForOwnerGroup.UNKNOWN && card.options.none { it.role == RequestForOwner.Option.Role.UNKNOWN })
            // A draft it could not read whole would be a card with nothing to see.
            assertEquals("$file ${card.ref}", o["draft"] is JsonObject, card.draft != null)
            seen += file
        }
        assertTrue(
            seen.toString(),
            seen.containsAll(listOf("ask_request_parts.json", "read_pending_owner_requests.json", "read_pending_owner_requests_fix.json", "read_matter.json")),
        )
    }

    @Test fun everyAnswerDecodes() {
        val answers = files.filter { it.startsWith("answer_request_for_owner_") }
        assertTrue(answers.size >= 12)
        for (file in answers) {
            val result = decoded<AnswerResult>(fixture(file))
            assertTrue(file, result.ref.isNotEmpty() && result.send?.state != AnswerResult.SendState.UNKNOWN)
        }
    }

    @Test fun continuedRuntimeApprovalDoesNotOfferAnotherContinuation() {
        val item = read("read_life_conversation_continued.json").jsonObject.getValue("items").jsonArray.single()
        val ask = requireNotNull(RequestThreadItem.of(item.jsonObject))
        assertEquals(RequestThreadItem.State.OUTDATED, ask.state)
        assertEquals("req-1", ask.closed?.runtimeApproval?.requestId)
        assertNotNull(ask.closed?.continuedAt)
        assertFalse(ask.canContinueRuntimeApproval)
    }

    @Test fun everyAskOfTheThreadDecodes() {
        for (file in files.filter { it.startsWith("read_life_conversation") }) {
            for (o in objects(read(file)).filter { it["kind"]?.toString() == "\"ask\"" && "requestForOwner" in it }) {
                val item = RequestThreadItem.of(o)!!
                assertTrue(file, item.state != RequestThreadItem.State.UNKNOWN)
                if (item.isOpen) assertNotNull(file, item.card) else assertNotNull(file, item.closed)
            }
        }
    }

    @Test fun everyDraftOfAChatPageDecodes() {
        val pages = files.filter { it.startsWith("read_messaging_chat_page") }.filter { it.drafts.isNotEmpty() }
        assertTrue(pages.size >= 6)
        for (file in pages) for ((card, wire) in draftsOf(file).zip(file.drafts)) {
            assertTrue(file, card.requestForOwner.isNotEmpty() && card.cardVersion.isNotEmpty())
            assertEquals(file, wire["draft"] is JsonObject, card.draft != null)
        }
    }
    private val String.drafts get() = (read(this).jsonObject["drafts"] as? JsonArray).orEmpty().map { it.jsonObject }

    @Test fun everyNeedDecodes() {
        val needs = decoded<List<Need>>(fixture("ask_needs.json"))
        assertEquals(Need.Kind.entries.toSet() - Need.Kind.UNKNOWN, needs.map { it.kind }.toSet())
    }

    /** Android's answer-block catalog matches the server's; typed asks send it and press asks omit it. */
    @Test fun answerBlockCatalogMatchesServer() {
        val constants = read("server_enums.json").jsonObject.getValue("constants").jsonObject
        val serverCatalog = constants.getValue("LifeBlock.catalog").jsonPrimitive.int
        assertEquals(serverCatalog, LifeBlock.CATALOG)

        val typed = wireJson.encodeToJsonElement(AskRequest(catalog = LifeBlock.CATALOG, words = "hi")).jsonObject
        assertEquals(serverCatalog, typed.getValue("catalog").jsonPrimitive.int)

        val press = wireJson.encodeToJsonElement(
            AskRequest(press = PressAsk(id = "p1", at = "2026-12-30T00:00:00Z", turns = listOf(PressTurn("owner", "hi")))),
        ).jsonObject
        assertFalse("press ask must omit catalog", "catalog" in press)
    }

    /** Every key of `server_enums.json` is either compared with its Kotlin enum or listed as not decoded by Android. */
    @Test fun lifesEnumsAreTheServers() {
        val server = read("server_enums.json").jsonObject.getValue("enums").jsonObject
        val phone = mapOf<String, Set<String>>(
            "AgentChangeResult.State" to AgentChangeResult.State.entries.map { it.wire }.toSet() - "unknown",
            "AgentStatus" to serializedWires<RegisteredAgent.Status>(),
            "AnswerIcon" to AnswerIcon.entries.map { it.wire }.toSet() - "unknown",
            "AnswerResult.SendState" to AnswerResult.SendState.entries.map { it.wire }.toSet() - "unknown",
            "AppointmentChange.Result" to AppointmentChange.Result.entries.map { it.wire }.toSet() - "unknown",
            "ChatNotify" to DraftAlerts.entries.map { it.wire }.toSet(),
            "ComputerLoad.Level" to serializedWires<ComputerLoad.Level>(),
            "DestinationAccess.State" to serializedWires<DestinationAccess.State>(),
            "FileKind" to Draft.FileKind.entries.map { it.wire }.toSet() - "unknown",
            "Integration.Setup" to serializedWires<Integration.Setup>(),
            "Integration.State" to serializedWires<Integration.State>(),
            "MacStep.Status" to serializedWires<MacStep.Status>(),
            "NetworkReach.State" to serializedWires<NetworkReach.State>(),
            "Party.Kind" to Party.Kind.entries.map { it.wire }.toSet() - "unknown",
            "PersonNow.Top.Row.Kind" to serializedWires<PersonNow.Top.Row.Kind>(),
            "PhoneSearchHit.Kind" to PhoneSearchHit.Kind.entries.map { it.wire }.toSet() - "unknown",
            "PhoneSearchReply.Tier" to PhoneSearchReply.Tier.entries.map { it.wire }.toSet() - "unknown",
            "RegisteredAgent.RuntimeSwitch.Phase" to serializedWires<RegisteredAgent.Move.Phase>(),
            "RegisteredAgents.AgentServiceState" to serializedWires<RegisteredAgents.Service>(),
            "RegisteredAgents.Helper" to serializedWires<RegisteredAgents.Helper>(),
            // `looking` is the phone's own, while the answer runs.
            "RequestForOwner.DoneSeen.State" to (RequestForOwner.DoneSeen.State.entries - RequestForOwner.DoneSeen.State.LOOKING).map { it.wire }.toSet() - "unknown",
            "RequestForOwner.DoneSeenBy" to RequestForOwner.DoneSeenBy.entries.map { it.wire }.toSet() - "unknown",
            "RequestForOwner.LifeLink.Kind" to RequestForOwner.LifeLink.Kind.entries.map { it.wire }.toSet() - "unknown",
            "RequestForOwner.Need.Kind" to Need.Kind.entries.map { it.wire }.toSet() - "unknown",
            "RequestForOwner.Need.Scheme" to Need.Scheme.entries.map { it.wire }.toSet() - "unknown",
            "RequestForOwner.Option.Ends" to RequestForOwner.Option.Ends.entries.map { it.wire }.toSet() - "unknown",
            "RequestForOwner.Option.Takes" to RequestForOwner.Option.Takes.entries.map { it.wire }.toSet() - "unknown",
            "RequestForOwner.Revision.State" to RequestForOwner.Revision.State.entries.map { it.wire }.toSet() - "unknown",
            "RequestForOwnerGroup" to RequestForOwnerGroup.entries.map { it.wire }.toSet() - "unknown",
            "SettingControl" to serializedWires<SettingControl.Kind>(),
            "YesterdayNotifications.Notification.AtLevel.Result" to serializedWires<Yesterday.Result>(),
            "YesterdayNotifications.Notification.Result" to serializedWires(Yesterday.Result.Earlier),
        )
        val notDecodedByAndroid = setOf(
            "AIAccountChanged.Result",
            "AIAccountsOverview.Source",
            "AIAccountsOverview.SwitchStatus",
            "AccountPlanUsage.Unavailable",
            "AccountPlanUsage.Window.Kind",
            "Author",
            "Automation.Level",
            "ChatChanged.Change",
            "ChatDraftBy",
            "ChatFile.Kind",
            "ChatMessage.Delivery",
            "ChatMessage.Kind",
            "ClosenessLevel",
            "Integration.Group",
            "LatestPage.Item.Said.By",
            "MainSessionErrorCode",
            "MainSessionFailureAction",
            "Matter.Closed.Ending",
            "Matter.Closed.Proof",
            "Matter.Control",
            "Matter.Lifecycle",
            "Matter.Work.Lease",
            "MatterRow.StepKind",
            "MatterStatus",
            "MatterStep.Ended",
            "PersonNow.Detail.Kind",
            "ProjectStatus",
            "RegisteredAgent.Role",
            "Setting.Rule",
            "Sticker.Format",
            "ThreadWireEntry.About.Kind",
            "ThreadWireEntry.Handed.Kind",
            "UnreadFrom",
            "WakeLine.Broken",
        )
        val overlap = phone.keys intersect notDecodedByAndroid
        assertTrue("enum listed in both compared and notDecodedByAndroid: $overlap", overlap.isEmpty())
        val accounted = phone.keys + notDecodedByAndroid
        assertEquals("server_enums.json keys must each be compared or listed as not decoded", server.keys, accounted)

        for ((name, words) in phone) {
            val sent = server.getValue(name).jsonArray.map { it.jsonPrimitive.content }.toSet() - "unknown"
            assertEquals(name, sent, words)
        }
    }

    /** Android's push kinds match `apps/push-relay/push.ts`, excluding Apple-only `voice.ready`. */
    @Test fun pushKindsMatchPushRelay() {
        val text = File("../../../apps/push-relay/push.ts").readText()
        val block = text.substringAfter("export const Push = z.discriminatedUnion(\"kind\", [").substringBefore("]);")
        val kindRegex = Regex("""(?:alertSchemaOf|z\.literal)\("([^"]+)"\)""")
        val serverKinds = kindRegex.findAll(block).map { it.groupValues[1] }.toSet() - "voice.ready"
        val androidKinds = PushKind.entries.map { it.wire }.toSet()
        assertEquals(serverKinds, androidKinds)
    }
}
