package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import java.io.File
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.networks.DraftAlerts
import com.ericedouard.life.settings.networks.MessagingNetwork
import com.ericedouard.life.settings.networks.NetworkReach
import com.ericedouard.life.settings.networks.NetworksModel
import com.ericedouard.life.settings.networks.allAppsAtomicMap
import com.ericedouard.life.settings.networks.groupNotificationsNote
import com.ericedouard.life.settings.networks.messageNotificationsSummary
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What each network says of itself, and how his pick for its drafts ends, end to end against a made-up Life. */
class MessagingNetworksTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val sent: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    /** What Life holds; its answer to a pick, null: lost; whether it keeps one. */
    @Volatile private var held = "on"
    @Volatile private var answer: String? = fixture("change_local_chat_state_source")
    @Volatile private var isRefused = false
    @Volatile private var keeps = true
    @Volatile private var reads = true
    /** Runs as Life gets a pick, before it answers. */
    @Volatile private var onPick: () -> Unit = {}

    @After fun stop() = life.close()

    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name.json").readText()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val isPick = params["name"]!!.jsonPrimitive.content == "change_local_chat_state"
            if (isPick) {
                val arguments = params["arguments"]!!.jsonObject
                sent += arguments
                onPick()
                if (keeps) held = arguments["notify"]!!.jsonPrimitive.content
            }
            val text = if (isPick) answer else """{"networkReach":[{"source":"whatsapp","label":"WhatsApp","state":"ready","notify":"$held"}]}""".takeIf { reads }
            if (text == null) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":${isPick && isRefused},"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private val client by lazy { MCPClient(store, http = { LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build() }) }
    private fun api() = store.held?.let { LifeAPI(client, it.pairingId) }

    private suspend fun CoroutineScope.model(): NetworksModel {
        store.held = life.pair()
        return NetworksModel(::api, this).also { it.refresh() }
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }
    private val NetworksModel.now get() = alerts(reaches!!.single())

    @Test fun aPickShowsAtOnceAndNamesOnlyItsNetwork() = runBlocking<Unit> {
        val model = model()
        assertEquals(DraftAlerts.On, model.now)
        val release = CountDownLatch(1)
        onPick = { release.await(5, TimeUnit.SECONDS) }
        try {
            model.pick("whatsapp", DraftAlerts.Quiet)
            assertEquals(DraftAlerts.Quiet, model.now)
        } finally {
            release.countDown()
        }
        settled()
        assertEquals(DraftAlerts.Quiet, model.now)
        assertNull(model.refusal("whatsapp"))
        assertEquals(listOf(json("""{"source":"whatsapp","notify":"quiet"}""")), sent.toList<Any>())
    }

    @Test fun aRefusalPutsTheOldOneBackAndSaysWhy() = runBlocking<Unit> {
        val model = model()
        keeps = false
        isRefused = true
        answer = "Not done."
        model.pick("whatsapp", DraftAlerts.Off)
        settled()
        assertEquals(DraftAlerts.On, model.now)
        assertEquals("Not done.", model.refusal("whatsapp"))
    }

    @Test fun aLostAnswerIsSettledByWhatLifeHoldsAndSentOnce() = runBlocking<Unit> {
        val model = model()
        answer = null
        model.pick("whatsapp", DraftAlerts.Quiet)
        settled()
        assertEquals(DraftAlerts.Quiet, model.now)
        assertNull(model.refusal("whatsapp"))
        reads = false
        model.pick("whatsapp", DraftAlerts.Off)
        settled()
        assertNull("nobody knows", model.now)
        assertEquals(SettingsModel.UNKNOWN, model.refusal("whatsapp"))
        reads = true
        model.refresh()
        assertEquals(DraftAlerts.Off, model.now)
        assertNull(model.refusal("whatsapp"))
        assertEquals(2, sent.size)
    }

    @Test fun anotherPairingStartsAfresh() = runBlocking<Unit> {
        val model = model()
        store.held = life.pair()
        model.pick("whatsapp", DraftAlerts.Off)
        settled()
        assertEquals(0, sent.size)
        assertNull(model.reaches)
    }

    private fun reach(state: NetworkReach.State, reads: Boolean = false) = NetworkReach("line", "LINE", state, reads = reads)
    private fun line(setup: Integration.Setup?, needsSignIn: Boolean? = null, state: Integration.State = Integration.State.Unknown) =
        Integration("network:line", "LINE", "messaging", needsSignIn = needsSignIn, state = state, setup = setup, why = "Why")

    @Test fun onlyOneThatStoppedNeedsHim() {
        fun said(reach: NetworkReach?, line: Integration?) = MessagingNetwork("line", "LINE", reach, line).let { it.connection to it.isFlagged }
        val signedOut = reach(NetworkReach.State.SignedOut)
        assertEquals("Signed in" to false, said(reach(NetworkReach.State.Ready), line(Integration.Setup.Connected)))
        assertEquals("Signed out" to true, said(signedOut, line(Integration.Setup.SignInAgain, needsSignIn = true)))
        assertEquals("Signed out" to true, said(signedOut, null))
        assertEquals("Read only" to false, said(reach(NetworkReach.State.Down, reads = true), null))
        assertEquals("Disconnected" to true, said(reach(NetworkReach.State.Down), null))
        assertEquals("he turned it off", "Off" to false, said(signedOut, line(Integration.Setup.Off, needsSignIn = true)))
        assertEquals("Setup not finished" to false, said(null, line(Integration.Setup.Finish, needsSignIn = true)))
        assertEquals("Not connected" to false, said(null, line(Integration.Setup.NeedsKeys, needsSignIn = true)))
        assertEquals("Not connected" to false, said(null, line(null, state = Integration.State.Off)))
        assertEquals("Unknown" to false, said(null, line(null)))
    }

    @Test fun aNetworkIsSignedInToHereOnlyWhereThePhoneCan() {
        fun canSignIn(line: Integration?) = MessagingNetwork("line", "LINE", integration = line).canSignInHere
        val offered = line(Integration.Setup.Offered, state = Integration.State.Off).copy(canAddFromPhone = true)
        assertTrue("never added", canSignIn(offered))
        assertTrue("signed out", canSignIn(line(Integration.Setup.SignInAgain, needsSignIn = true).copy(canReconnectFromPhone = true)))
        assertFalse("its keys are the computer's", canSignIn(line(Integration.Setup.NeedsKeys, needsSignIn = true)))
        assertFalse("turned off", canSignIn(line(Integration.Setup.Off)))
        assertFalse("not read", canSignIn(null))
        val blocked = Integration.Requirement(kind = "permission", check = "full_disk_access", done = false)
        assertFalse("access comes first", canSignIn(offered.copy(requirements = listOf(blocked))))
    }

    @Test fun iMessageNeedsAccessOnlyOnceARefusalIsRead() {
        val refused = Integration.Requirement(kind = "permission", check = "full_disk_access", done = false)
        fun connection(state: Integration.State, requirement: Integration.Requirement) = MessagingNetwork(
            "imessage", "iMessage",
            integration = Integration("source:imessage", "iMessage", "sources", state = state, requirements = listOf(requirement), holds = "12 messages"),
        ).connection
        assertEquals("Needs access", connection(Integration.State.WaitingOnUser, refused))
        assertEquals("Connecting", connection(Integration.State.Connecting, refused.copy(isUnread = true)))
    }

    @Test fun theComputersStepShowsOnlyWhereThisPhoneCant() {
        val step = MacStep("network:line", "LINE setup", section = "messaging", status = MacStep.Status.Needed, canOpen = false)
        val view = SettingsView(sections = emptyList(), settings = emptyList(), macSteps = listOf(step))
        fun shown(line: Integration?) = MessagingNetwork("line", "LINE", integration = line).computerStep(view)
        val offered = line(Integration.Setup.Offered, state = Integration.State.Off).copy(canAddFromPhone = true)
        assertNull("Connect stands alone", shown(offered))
        assertEquals("its keys are the computer's", step, shown(line(Integration.Setup.NeedsKeys)))
        val blocked = Integration.Requirement(kind = "permission", check = "full_disk_access", done = false)
        assertEquals("access comes first", step, shown(offered.copy(requirements = listOf(blocked))))
    }

    @Test fun connectSaysWhatItDoesBeforeHisTap() {
        fun network(line: Integration?) = MessagingNetwork("line", "LINE", integration = line)
        val gain = "Life can then read your LINE chats, and send what you approve."
        val installs = "Your computer installs what messaging needs first. It can take a few minutes."
        val offered = line(Integration.Setup.Offered, state = Integration.State.Off).copy(canAddFromPhone = true)
        assertEquals("$gain $installs", network(offered).beforeConnect)
        assertTrue(network(offered).installsFirst)
        val unfinished = line(Integration.Setup.Finish, needsSignIn = true).copy(canReconnectFromPhone = true)
        assertEquals("already installed", gain, network(unfinished).beforeConnect)
        assertFalse(network(unfinished).installsFirst)
        assertEquals("$gain $installs", network(unfinished.copy(isHomeserverMissing = true)).beforeConnect)
        val signedOut = line(Integration.Setup.SignInAgain, needsSignIn = true).copy(canReconnectFromPhone = true, isHomeserverMissing = true)
        for (silent in listOf(signedOut, line(Integration.Setup.NeedsKeys), line(Integration.Setup.Off), null)) {
            assertNull(network(silent).beforeConnect)
            assertFalse(network(silent).installsFirst)
        }
    }

    @Test fun oneHeTurnedOffIsNoProblemOfSettings() {
        val view = SettingsView(sections = emptyList(), settings = emptyList())
        fun alerts(setup: Integration.Setup) = SettingsAlert.inOrder(
            SettingsFacts(view, listOf(line(setup, needsSignIn = true).copy(canReconnectFromPhone = true, holds = "12 messages"))), now = 0,
        )
        assertEquals("LINE is signed out", alerts(Integration.Setup.SignInAgain).single().title)
        for (setup in listOf(Integration.Setup.Off, Integration.Setup.Offered, Integration.Setup.NeedsKeys)) assertEquals(emptyList<SettingsAlert>(), alerts(setup))
    }

    @Test fun lifesOwnAnswersRead() {
        val integrations: List<Integration> = LifeAPI.json.decodeFromString(fixture("read_integrations"))
        val telegram = MessagingNetwork.all(emptyList(), integrations).single()
        assertEquals("Not connected", telegram.connection)
        assertEquals("Add your key from my.telegram.org.", telegram.note)
        assertFalse(telegram.isFlagged)
        val list = LifeAPI.json.parseToJsonElement(fixture("read_chat_list")).jsonObject["networkReach"]!!
        val whatsapp: NetworkReach = LifeAPI.json.decodeFromJsonElement(NetworkReach.serializer(), list.jsonArray.single())
        assertTrue(whatsapp.takes.readReceipts)
        assertNull(whatsapp.notify)
        assertEquals("1 network", MessagingNetwork.summary(listOf(whatsapp), integrations))
    }

    @Test fun networkDetailLinesMatchSection1_3Table() {
        val ready = MessagingNetwork("whatsapp", "WhatsApp", reach(NetworkReach.State.Ready))
        assertEquals("Notifies you of messages and drafts", ready.detail(DraftAlerts.On, messagesOn = true))
        assertEquals("Notifies you of messages. Drafts arrive quietly", ready.detail(DraftAlerts.Quiet, messagesOn = true))
        assertEquals("Notifies you of messages only", ready.detail(DraftAlerts.Off, messagesOn = true))
        assertEquals("Notifies you of drafts only", ready.detail(DraftAlerts.On, messagesOn = false))
        assertEquals("Drafts arrive quietly", ready.detail(DraftAlerts.Quiet, messagesOn = false))
        assertEquals("No notifications", ready.detail(DraftAlerts.Off, messagesOn = false))
        assertEquals("Signed out", MessagingNetwork("whatsapp", "WhatsApp", reach(NetworkReach.State.SignedOut)).detail(DraftAlerts.On, messagesOn = true))
    }

    @Test fun messageNotificationsSummaryAndAtomicAllAppsMap() {
        val reaches = listOf(
            NetworkReach("whatsapp", "WhatsApp", NetworkReach.State.Ready),
            NetworkReach("line", "LINE", NetworkReach.State.Ready),
        )
        val setting = Setting(
            key = SettingsMap.MESSAGE_NOTIFICATIONS,
            given = "Message notifications",
            section = "messaging",
            isChanged = false,
        )
        assertEquals("Unknown", messageNotificationsSummary(null, setting, buildJsonObject {}))
        assertEquals("Unknown", messageNotificationsSummary(reaches, setting, null))
        assertEquals("Off", messageNotificationsSummary(reaches, setting, buildJsonObject {}))
        assertEquals(
            "On for 1 of 2 apps",
            messageNotificationsSummary(reaches, setting, buildJsonObject { put("whatsapp", true) }),
        )
        assertEquals(
            "On for all apps",
            messageNotificationsSummary(reaches, setting, buildJsonObject { put("whatsapp", true); put("line", true) }),
        )

        val atomicOn = allAppsAtomicMap(reaches, buildJsonObject { put("telegram", false) }, turnOn = true)
        assertEquals(JsonPrimitive(true), atomicOn["whatsapp"])
        assertEquals(JsonPrimitive(true), atomicOn["line"])
        assertEquals(JsonPrimitive(false), atomicOn["telegram"])

        assertEquals("Every message in a group notifies you.", groupNotificationsNote("all"))
        assertEquals("Group messages arrive with no sound.", groupNotificationsNote("quiet"))
        assertEquals("Groups don’t notify you, unless you turn one on.", groupNotificationsNote("off"))
    }
}
