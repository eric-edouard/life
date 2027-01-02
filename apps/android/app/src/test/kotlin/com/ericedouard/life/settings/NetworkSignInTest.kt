package com.ericedouard.life.settings

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.networks.answerNetworkSignIn
import com.ericedouard.life.settings.networks.appOf
import com.ericedouard.life.settings.networks.startNetworkSignIn
import com.ericedouard.life.ui.qrSquares
import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.io.File
import java.util.Collections
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.networks.NetworkSignIn
import com.ericedouard.life.settings.networks.SignInStep

/** The iPhone's `NetworkReconnectTests`, end to end against a made-up Life. */
class NetworkSignInTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val sent: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    /** Life's answers in order; null is a lost one, `!` starts a refusal. */
    private val answers = ConcurrentLinkedQueue<Array<String?>>()
    /** Runs as Life gets a call, before it answers. */
    @Volatile private var onCall: () -> Unit = {}
    private var signedIn = 0
    private val page = Any()

    @After fun stop() = life.close()

    private fun fixture(name: String) = File("../../../fixtures/wire/life/reconnect_messaging_network_$name.json").readText()
    private fun next(vararg texts: String?) = texts.forEach { answers += arrayOf(it) }

    init {
        life.mcp = { exchange, body ->
            sent += Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject["arguments"]!!.jsonObject
            onCall()
            val text = answers.remove()[0]
            if (text == null) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":${text.startsWith("!")},"content":[{"type":"text","text":${Json.encodeToString(text.removePrefix("!"))}}]}}""")
        }
    }

    private val client by lazy { MCPClient(store, http = { LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build() }) }
    private fun api() = store.held?.let { LifeAPI(client, it.pairingId) }

    private suspend fun CoroutineScope.model(): NetworkSignIn {
        store.held = life.pair()
        return NetworkSignIn(::api, this) { signedIn++ }
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }
    private fun NetworkSignIn.type(id: String, words: String) = typed.getValue(id).setTextAndPlaceCursorAtEnd(words)
    private val start = json("""{"network":"whatsapp"}""")
    private val wait = json("""{"network":"whatsapp","loginId":"WA1","stepId":"pair-code","type":"display_and_wait"}""")

    @Test fun aPhoneNumberThenItsCodeSignsIn() = runBlocking<Unit> {
        val model = model()
        next(fixture("step"))
        val release = CountDownLatch(1)
        onCall = { release.await(5, TimeUnit.SECONDS) }
        try {
            model.open("whatsapp", page)
            assertEquals(NetworkSignIn.Phase.Starting, model.phase)
        } finally {
            release.countDown()
        }
        settled()
        val step = (model.phase as NetworkSignIn.Phase.Form).step
        assertEquals("qr", step.fallbackFlow)
        assertEquals(SignInStep.Field.Kind.Phone, step.fields.single().kind)
        model.submit()
        settled()
        assertEquals("nothing typed, nothing sent", listOf(start), sent.toList<Any>())

        next(fixture("display"), fixture("waiting"), fixture("done"))
        model.type("phone", "+33600000001")
        model.submit()
        assertTrue("it left the fields as it was sent", model.typed.isEmpty())
        model.submit()
        settled()
        assertEquals(NetworkSignIn.Phase.Done, model.phase)
        assertEquals(1, signedIn)
        val typed = json("""{"network":"whatsapp","loginId":"WA1","stepId":"phone-input","type":"user_input","answers":{"phone":"+33600000001"}}""")
        assertEquals(listOf(start, typed, wait, wait), sent.toList<Any>())
    }

    @Test fun whatHeTypedIsNeverSentAgainByItself() = runBlocking<Unit> {
        val model = model()
        next(fixture("step"), null)
        model.open("whatsapp", page)
        settled()
        model.type("phone", "+33600000001")
        model.submit()
        settled()
        assertTrue(model.phase is NetworkSignIn.Phase.Failed)
        model.cameBack()
        settled()
        assertEquals(2, sent.size)
        next(fixture("step"))
        model.tryAgain()
        settled()
        assertEquals("it starts over, asking anew", start, sent.last())
        assertEquals("", model.typed.getValue("phone").text.toString())
    }

    @Test fun aWaitThatBrokeGoesOnAsHeComesBack() = runBlocking<Unit> {
        val model = model()
        next(fixture("display"), null, null)
        model.open("whatsapp", page)
        settled()
        val failed = model.phase as NetworkSignIn.Phase.Failed
        assertEquals("pair-code", failed.wait?.stepId)
        assertEquals(listOf(start, wait, wait), sent.toList<Any>())
        next(fixture("done"))
        model.cameBack()
        settled()
        assertEquals(NetworkSignIn.Phase.Done, model.phase)
        assertEquals(wait, sent.last())
    }

    @Test fun aRefusalSaysWhyInItsOwnWords() = runBlocking<Unit> {
        val model = model()
        next("!Not done: Telegram needs its setup keys on your computer first.")
        model.open("telegram", page)
        settled()
        assertEquals(NetworkSignIn.Phase.Failed("Telegram needs its setup keys on your computer first."), model.phase)
    }

    @Test fun leavingForgetsWhatHeTypedAndAnotherWayStartsOver() = runBlocking<Unit> {
        val model = model()
        next(fixture("step"))
        model.open("whatsapp", page)
        settled()
        model.type("phone", "+33600000001")
        model.open("whatsapp", page)
        assertEquals("a turned screen loses nothing", "+33600000001", model.typed.getValue("phone").text.toString())
        next(fixture("done"))
        model.start("qr")
        assertTrue(model.typed.isEmpty())
        settled()
        assertEquals(json("""{"network":"whatsapp","flow":"qr"}"""), sent.last())
        model.stop(page)
        assertEquals(NetworkSignIn.Phase.Idle, model.phase)
        assertEquals(2, sent.size)
    }

    @Test fun anOldPageClosingLateStopsNothingOfTheNewOne() = runBlocking<Unit> {
        val model = model()
        next(fixture("step"), fixture("step"))
        model.open("whatsapp", page)
        val next = Any()
        model.open("whatsapp", next)
        model.stop(page)
        settled()
        assertTrue(model.phase is NetworkSignIn.Phase.Form)
        assertEquals("it went on, and was not started twice", 1, sent.size)
        model.open("line", page)
        model.stop(next)
        settled()
        assertTrue(model.phase is NetworkSignIn.Phase.Form)
        model.stop(page)
        assertEquals(NetworkSignIn.Phase.Idle, model.phase)
    }

    /** Life takes a call only once it knows the phone: refused with a 401, the password was never taken, and goes once under the new token. */
    @Test fun aPasswordMetByASpentTokenIsTakenOnce() = runBlocking<Unit> {
        val model = model()
        next("""{"status":"step","step":{"loginId":"T1","stepId":"password","type":"user_input","fields":[{"id":"password","name":"Password","type":"password"}]}}""")
        model.open("telegram", page)
        settled()
        model.type("password", "made-up")
        life.accessToken = "access-2"
        next(fixture("done"))
        model.submit()
        settled()
        assertEquals(NetworkSignIn.Phase.Done, model.phase)
        assertEquals(1, life.refreshes)
        assertEquals(1, life.bodies.count { "made-up" in it })
        assertTrue(model.typed.isEmpty())
    }

    /** Android tells an app of another only when its manifest names it: else one on the phone is said not to be. */
    @Test fun eachMessengerItOpensIsNamedInTheManifest() {
        val named = Regex("""<package android:name="([^"]+)"""").findAll(File("src/main/AndroidManifest.xml").readText()).map { it.groupValues[1] }.toSet()
        assertTrue(named.containsAll(listOf("whatsapp", "telegram", "line").map { appOf(it) }))
    }

    /** The network's own keys are typed at the computer, whatever this app's version: never an update. */
    @Test fun aStepOfTheComputersIsFinishedThere() = runBlocking<Unit> {
        val model = model()
        next("""{"status":"step","step":{"loginId":"T1","stepId":"app_keys","type":"app_keys","fields":[{"id":"apiId","name":"api_id"}]}}""")
        model.open("telegram", page)
        settled()
        assertEquals(NetworkSignIn.Phase.Failed("Finish this sign-in on your computer."), model.phase)
    }

    /** His computer only passes on a step it knows. Updates opens over the page, and coming back asks nothing again. */
    @Test fun aStepThisAppDoesNotKnowNeedsThisAppUpdated() = runBlocking<Unit> {
        val model = model()
        next("""{"status":"step","step":{"loginId":"T1","stepId":"s","type":"from_the_future"}}""")
        model.open("telegram", page)
        settled()
        val older = NetworkSignIn.Phase.NeedsUpdate("Update Life on this phone to finish this sign-in.")
        assertEquals(older, model.phase)
        model.stop(page)
        model.open("telegram", Any())
        model.cameBack()
        settled()
        assertEquals(older, model.phase)
        assertEquals("only his tap asks again", 1, sent.size)
        next(fixture("done"))
        model.tryAgain()
        settled()
        assertEquals(NetworkSignIn.Phase.Done, model.phase)
    }

    @Test fun theQrCodeDrawnReadsAsWhatLifeSent() {
        val said = "tg://login?token=refreshed"
        val squares = qrSquares(said)!!
        val read = QRCodeReader().decode(
            BinaryBitmap(HybridBinarizer(RGBLuminanceSource(squares.width * 8, squares.height * 8, IntArray(squares.width * squares.height * 64) {
                val (x, y) = it % (squares.width * 8) / 8 to it / (squares.width * 8) / 8
                if (squares.get(x, y)) 0xFF000000.toInt() else 0xFFFFFFFF.toInt()
            }))),
        )
        assertEquals(said, read.text)
        assertNull("too long for one", qrSquares("x".repeat(5_000)))
    }

    @Test fun aSecretIsTakenForOne() {
        fun kind(id: String, type: String?) = SignInStep.Field(id, id, type).kind
        assertEquals(SignInStep.Field.Kind.Secret, kind("password", null))
        assertEquals(SignInStep.Field.Kind.Secret, kind("x", "Password"))
        assertEquals(SignInStep.Field.Kind.Email, kind("email", "email"))
        assertEquals(SignInStep.Field.Kind.Text, kind("x", "domain"))
        assertFalse("its words come from the phone here", SignInStep("L", "S", display = SignInStep.Display(SignInStep.Display.Kind.Code)).words("whatsapp") == null)
    }

    @Test fun networkSignInRefusesWithoutMacLink() = runBlocking<Unit> {
        val paired = life.pair()
        store.held = paired
        val untrusted = MCPClient(
            store,
            trustsLoopback = false,
            http = { LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build() },
        )
        val untrustedApi = LifeAPI(untrusted, paired.pairingId)

        val startError = runCatching { untrustedApi.startNetworkSignIn("whatsapp", null) }.exceptionOrNull()
        assertTrue(startError is LifeError.Failed)
        assertEquals(MCPClient.NOT_ENCRYPTED, (startError as LifeError.Failed).message)
        assertFalse(startError.hasGone)

        val answerError = runCatching {
            untrustedApi.answerNetworkSignIn("whatsapp", SignInStep("WA1", "phone-input"), mapOf("phone" to "+33600000001"))
        }.exceptionOrNull()
        assertTrue(answerError is LifeError.Failed)
        assertEquals(MCPClient.NOT_ENCRYPTED, (answerError as LifeError.Failed).message)
        assertFalse(answerError.hasGone)

        assertTrue("no sign-in request leaves without a Mac link", sent.isEmpty())
    }
}
