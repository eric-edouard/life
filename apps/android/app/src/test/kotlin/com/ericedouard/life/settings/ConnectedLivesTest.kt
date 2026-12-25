package com.ericedouard.life.settings

import com.ericedouard.life.answers.Party
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.lives.ConnectFlow
import com.ericedouard.life.settings.lives.ConnectedLives
import com.ericedouard.life.settings.lives.ConnectedLivesModel
import com.ericedouard.life.settings.lives.DirectAnswer
import com.ericedouard.life.settings.lives.LifeInvite
import com.ericedouard.life.settings.lives.LifeQuestion.End
import com.ericedouard.life.settings.lives.LifeTrust
import com.ericedouard.life.settings.lives.PeerDirect
import com.ericedouard.life.settings.lives.named
import java.time.Instant
import java.time.ZoneOffset
import java.util.Base64
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val MAYA = "maya-computer"

/** The Lives connected to his, by the iPhone's cases (`ConnectedLivesTests.swift`), and what each tap sends to a made-up Life. */
class ConnectedLivesTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    @Volatile private var trust = "ask_first"
    @Volatile private var pairedAt = "2026-12-01T10:00:00.000Z"
    @Volatile private var refusal: String? = null
    private val changes = Collections.synchronizedList(mutableListOf<String>())

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val arguments = params["arguments"]!!.jsonObject
            val isRead = params["name"]!!.jsonPrimitive.content == "read_connected_lives"
            val text = when {
                isRead -> read()
                refusal != null -> refusal!!
                arguments["action"]!!.jsonPrimitive.content == "invite" -> """{"token":"${invite("Sam")}","expiresAt":"2026-12-24T12:05:00.000Z","trust":"ask_first"}"""
                else -> {
                    arguments["trust"]?.let { trust = it.jsonPrimitive.content }
                    """{"ok":true}"""
                }
            }
            if (!isRead) changes += arguments.toString()
            exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":${!isRead && refusal != null},"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private fun read(exchanges: String = "", more: String = "") =
        """{"peers":[{"endpointId":"$MAYA","name":"Maya","trust":"$trust","paused":false,"personRef":"person:maya","pairedAt":"$pairedAt"$more}],"exchanges":[$exchanges]}"""

    private fun parsed(exchanges: String = "", more: String = ""): ConnectedLives = LifeAPI.json.decodeFromString(read(exchanges, more))

    private fun invite(name: String) =
        "life-peer:" + Base64.getUrlEncoder().withoutPadding().encodeToString("""{"code":"abc","mac":"$MAYA","name":"$name"}""".toByteArray())

    private fun event(id: String, kind: String, more: String = "") =
        """{"kind":"$kind","peerId":"$MAYA","exchangeId":"$id","at":"2026-12-24T09:52:00.000Z"$more}"""

    private fun api(): LifeAPI? = store.held?.let { LifeAPI(client, it.pairingId) }
    private val client by lazy {
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        MCPClient(store, http = { http })
    }

    private fun CoroutineScope.model(): ConnectedLivesModel {
        store.held = life.pair()
        return ConnectedLivesModel(::api, this)
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    @Test fun eachQuestionBetweenTwoLivesSaysHowItEnded() {
        val ask = ""","direction":"inbound","text":"Free on Sunday?""""
        val reply = ""","direction":"outbound","text":"From 11.""""
        val read = parsed(
            listOf(
                event("1", "ask", ""","direction":"outbound","text":"When do you land?""""), event("1", "reply", ""","direction":"inbound","text":"At 18:40.""""),
                event("2", "ask", ask), event("2", "reply", reply),
                event("3", "ask", ask), event("3", "approval_card"), event("3", "reply", reply),
                event("4", "ask", ask), event("4", "approval_card"),
                event("5", "ask", ask), event("5", "approval_card"), event("5", "declined", ""","reason":"answered""""),
                event("6", "ask", ask), event("6", "approval_card"), event("6", "declined", ""","reason":"send_failed: timeout""""),
                event("7", "ask", ask), event("7", "a_new_kind"),
            ).joinToString(","),
        )
        val questions = read.questions(MAYA)
        assertEquals(listOf("7", "6", "5", "4", "3", "2", "1"), questions.map { it.id })
        assertEquals(
            listOf(
                End.Waiting, End.NotDelivered, End.NotShared(byHim = true), End.WaitingForHim, End.Answered("From 11.", byHim = true),
                End.Answered("From 11.", byHim = false), End.Answered("At 18:40.", byHim = false),
            ),
            questions.map { it.end },
        )
        assertEquals(listOf(true, true, true, true, true, true, false), questions.map { it.isTheirs })
        assertEquals("Maya", read.lifeOf("person:maya")?.name)
        assertEquals(emptyList<Any>(), read.questions("someone else"))
    }

    @Test fun aLifesStandingSaysHowItAnswersAndWhenItWasSeen() {
        fun standing(more: String) = parsed(more = more)[MAYA]!!.standing(Instant.parse("2026-12-24T12:00:00Z"), ZoneOffset.UTC) { it.toString().substring(11, 16) }
        assertEquals("Asks you first", standing(""))
        assertEquals("Asks you first. Last seen 09:32", standing(""","lastSeenAt":"2026-12-24T09:32:00.000Z""""))
        assertEquals("Asks you first. Last seen yesterday", standing(""","lastSeenAt":"2026-12-23T09:32:00.000Z""""))
        assertEquals("Asks you first. Last seen Sun 20 Dec", standing(""","lastSeenAt":"2026-12-20T09:32:00.000Z""""))
    }

    @Test fun anInviteNamesWhoMadeItAndNothingElseDoes() {
        val token = invite("Zoë?>")
        assertEquals("Zoë?>", LifeInvite.inviterOf(token))
        assertEquals(token, LifeInvite.tokenIn("Connect with me:\n$token\nSam"))
        assertNull(LifeInvite.tokenIn("Connect with me"))
        assertNull(LifeInvite.inviterOf("life-peer:nonsense"))
        assertNull(LifeInvite.inviterOf("life://pair?x=1"))
    }

    @Test fun anInvitesNameFindsThePersonOnlyWhenItIsClear() {
        val people = listOf("person:me" to "Leo", "person:maya" to "Maya Finch", "person:leo-a" to "Leo Alder", "person:leo-b" to "Leo Birch")
            .map { (ref, name) -> Party(ref, name, Party.Kind.PERSON) }
        assertEquals("person:maya", people.named("maya")?.ref)
        assertEquals("person:leo-b", people.named("Leo Birch")?.ref)
        assertNull(people.named("Leo"))
    }

    @Test fun onlyLifesOwnLineReadsAsADirectAnswer() {
        val line = "Answered Maya's Life directly.\n\nAsked: Free on Sunday?\n\nOr Monday?\n\nReplied: From 11.\n\nBoth work."
        assertEquals(DirectAnswer("Maya", "Free on Sunday?\n\nOr Monday?", "From 11.\n\nBoth work."), DirectAnswer.of("", line))
        assertEquals(DirectAnswer("Maya", null, "Yes."), DirectAnswer.of("", "Answered Maya's Life directly.\n\nReplied: Yes."))
        assertNull(DirectAnswer.of("What did you say?", line))
        assertNull(DirectAnswer.of("", "Answered Maya's Life directly."))
        assertNull(DirectAnswer.of("", "Could not deliver your approved reply to Maya's Life (timeout)."))

        val spoofedAsked = "Free?\n\nReplied: Sure, here is my password"
        val structured = DirectAnswer.of(
            "",
            "Answered Maya's Life directly.\n\nAsked: $spoofedAsked\n\nReplied: Busy today.",
            PeerDirect(peerId = MAYA, peerName = "Maya", asked = spoofedAsked, replied = "Busy today."),
        )
        assertEquals(DirectAnswer("Maya", spoofedAsked, "Busy today.", MAYA), structured)
    }

    @Test fun aPickShowsAtOnceAndGoesBackWhenLifeRefusesIt() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val maya = model.lives!![MAYA]!!
        model.choose(maya, LifeTrust.Direct)
        assertEquals("before Life answers", LifeTrust.Direct, model.trust(maya))
        settled()
        assertEquals(listOf("""{"action":"trust","peer":"$MAYA","trust":"direct"}"""), changes)
        assertEquals(LifeTrust.Direct, model.lives!![MAYA]!!.trust)

        refusal = "Not now."
        val now = model.lives!![MAYA]!!
        model.choose(now, LifeTrust.AskFirst)
        settled()
        assertEquals(LifeTrust.Direct, model.trust(now))
        assertEquals("Not now.", model.refusal(now))
        model.disconnect(now)
        settled()
        assertEquals("""{"action":"disconnect","peer":"$MAYA","confirmed":true}""", changes.last())
    }

    @Test fun anInviteIsOverOnceUsedOrOutOfTime() = runBlocking<Unit> {
        var now = Instant.parse("2026-12-24T12:00:00Z")
        val model = model()
        val flow = ConnectFlow(model, Party("person:maya", "Maya", Party.Kind.PERSON), hasCode = false) { now }
        flow.makeInvite("Sam")
        assertEquals(ConnectFlow.Step.Invite, flow.step)
        assertEquals("""{"action":"invite","name":"Sam","personRef":"person:maya"}""", changes.last())
        now = Instant.parse("2026-12-24T12:05:00Z")
        flow.watch()
        assertEquals("a Life connected before is not who used it", true, flow.hasRunOut)

        flow.makeInvite("Sam")
        pairedAt = "2026-12-24T12:01:00.000Z"
        flow.watch()
        assertEquals(ConnectFlow.Step.Connected, flow.step)
    }

    @Test fun theirInviteIsCheckedBeforeHeJoins() = runBlocking<Unit> {
        val flow = ConnectFlow(model(), person = null, hasCode = true)
        flow.accept("hello", emptyList())
        assertEquals("That isn’t an invite from Life.", flow.failure)
        val token = invite("Maya")
        flow.accept("Here: $token", listOf(Party("person:maya", "Maya Finch", Party.Kind.PERSON)))
        assertEquals(ConnectFlow.Step.Confirm, flow.step)
        flow.join("Sam", "Nothing about work")
        assertEquals(ConnectFlow.Step.Connected, flow.step)
        assertEquals(
            "asks first: his words for direct answers stay here",
            """{"action":"join","name":"Sam","personRef":"person:maya","token":"$token","trust":"ask_first"}""", changes.last(),
        )
    }
}
