package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.sealedpage.SealedProxy
import com.ericedouard.life.settings.networks.NetworkSignIn
import com.ericedouard.life.settings.networks.SignInStep
import com.ericedouard.life.settings.networks.SiteSignInCatch
import com.ericedouard.life.settings.networks.SiteSignInGate
import com.ericedouard.life.settings.networks.SiteSignInPolicy
import com.ericedouard.life.settings.networks.SiteSignInProfile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.Collections
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit

/**
 * Pure JVM tests for Order C2 (B194, A145): navigation & site boundary, `SiteSignInCatch` (ported from
 * `BridgeSignInTests.swift`), isolated profile marker & crash recovery, `SealedProxy` suspend/resume handoff,
 * real `cookies` wire fixtures, pairing isolation, and `signsInOnItsSite` removal.
 */
class SiteSignInTest {
    @get:Rule val temp = TemporaryFolder()

    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val sent: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    private val answers = ConcurrentLinkedQueue<String>()
    private var signedIn = 0

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            sent += Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject["arguments"]!!.jsonObject
            val text = answers.remove()
            exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":false,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private val client by lazy {
        MCPClient(store, http = { LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build() })
    }
    private fun api() = store.held?.let { LifeAPI(client, it.pairingId) }
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    @Test fun publicHttpsAndSiteBoundaryAllowsStepSiteAndMetaFamilyAndRejectsOffSite() {
        val igStep = "https://www.instagram.com/accounts/login/"
        for (allowed in listOf(
            "https://www.instagram.com/accounts/login/",
            "https://instagram.com/direct/inbox/",
            "https://accountscenter.instagram.com/profiles/",
            "https://m.facebook.com/login/",
            "https://www.facebook.com/dialog/oauth",
            "https://www.messenger.com/login/",
            "https://auth.meta.com/challenge",
        )) {
            assertTrue("Expected allowed for Meta family: $allowed", SiteSignInPolicy.isAllowedMainFrame(allowed, igStep))
        }
        for (blocked in listOf(
            "https://www.linkedin.com/login",
            "https://accounts.google.com/",
            "https://instagram.com.evil.com/",
            "https://evil-instagram.com/",
            "http://www.instagram.com/accounts/login/",
            "https://user:pass@www.instagram.com/",
            "https://localhost/",
            "https://app.localhost/",
            "https://my.local/",
            "https://127.0.0.1/",
            "https://10.0.0.1/",
            "https://192.168.1.1/",
            "https://169.254.169.254/",
            "https://0.0.0.0/",
            "https://[::1]/",
            "file:///etc/hosts",
            "content://com.example/data",
            "javascript:alert(1)",
            "life://open",
            "about:blank",
        )) {
            assertFalse("Expected blocked for Meta family: $blocked", SiteSignInPolicy.isAllowedMainFrame(blocked, igStep))
        }

        val liStep = "https://www.linkedin.com/login"
        assertTrue(SiteSignInPolicy.isAllowedMainFrame("https://linkedin.com/feed/", liStep))
        assertTrue(SiteSignInPolicy.isAllowedMainFrame("https://checkpoint.linkedin.com/challenge", liStep))
        assertFalse(SiteSignInPolicy.isAllowedMainFrame("https://www.instagram.com/", liStep))
        assertFalse(SiteSignInPolicy.isAllowedMainFrame("https://evil-linkedin.com/", liStep))

        assertTrue(SiteSignInPolicy.prefersDesktopContent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"))
        assertFalse(SiteSignInPolicy.prefersDesktopContent("Mozilla/5.0 (Linux; Android 15; Mobile)"))
        assertFalse(SiteSignInPolicy.prefersDesktopContent(null))

        assertTrue(SiteSignInPolicy.isEmbeddedRefusal("https://www.example.com/auth", httpStatus = 403))
        assertTrue(SiteSignInPolicy.isEmbeddedRefusal("https://accounts.example.com/error?reason=disallowed_useragent"))
        assertFalse(SiteSignInPolicy.isEmbeddedRefusal("https://www.instagram.com/accounts/login/", httpStatus = 200))

        // Probe script & JSON parser handle localStorage + extractJs cleanly without throwing.
        val script = SiteSignInPolicy.probeScript(listOf("csrf"), "() => ({ session: 'ok' })", "__slot")
        assertTrue(script.contains("localStorage.getItem"))
        assertTrue(script.contains("__slot"))
        val parsed = SiteSignInPolicy.parseProbeResult("""{"localStorage":{"csrf":"c1","empty":""},"extracted":{"session":"s1","nil":null}}""")
        assertEquals(mapOf("csrf" to "c1"), parsed.localStorage)
        assertEquals(mapOf("session" to "s1"), parsed.extracted)
        assertEquals(SiteSignInPolicy.ProbeResult(), SiteSignInPolicy.parseProbeResult("null"))
        assertEquals(SiteSignInPolicy.ProbeResult(), SiteSignInPolicy.parseProbeResult("not-json"))
    }

    @Test fun siteSignInCatchHandlesCookiesStorageHeadersBodyExtractAndRedaction() {
        val step = SignInStep.Site(
            url = "https://www.example.com/login",
            fields = listOf(
                SignInStep.CookieField(
                    id = "session",
                    required = true,
                    sources = listOf(
                        SignInStep.CookieSource(SignInStep.CookieSource.Kind.Cookie, "sid", cookieDomain = ".example.com"),
                        SignInStep.CookieSource(SignInStep.CookieSource.Kind.RequestHeader, "x-session", requestUrlRegex = "api\\.example\\.com"),
                        SignInStep.CookieSource(SignInStep.CookieSource.Kind.RequestBody, "token", requestUrlRegex = "api\\.example\\.com"),
                        SignInStep.CookieSource(SignInStep.CookieSource.Kind.Special, "special_sid"),
                    ),
                ),
                SignInStep.CookieField(
                    id = "csrf",
                    required = false,
                    sources = listOf(SignInStep.CookieSource(SignInStep.CookieSource.Kind.LocalStorage, "csrf")),
                ),
            ),
        )

        val found = SiteSignInCatch()
        assertEquals(SiteSignInCatch.Answers.Waiting, found.answers(step))
        assertTrue(SiteSignInCatch.shouldCaptureRequest("https://api.example.com/feed", step))
        assertFalse(SiteSignInCatch.shouldCaptureRequest("https://www.example.com/login", step))

        // Cross-site cookie and blank values stay waiting.
        found.cookies = listOf(
            SiteSignInCatch.Cookie("sid", "evil.com", "wrong"),
            SiteSignInCatch.Cookie("sid", "www.example.com", ""),
        )
        found.localStorage = mapOf("csrf" to "")
        assertEquals(SiteSignInCatch.Answers.Waiting, found.answers(step))

        // Cookie header parsing + domain matching + localStorage resolution.
        found.cookies = SiteSignInCatch.parseCookieHeader("other=1; sid=s1; blank=", "www.example.com")
        found.localStorage = mapOf("csrf" to "c1")
        assertEquals(SiteSignInCatch.Answers.Ready(mapOf("session" to "s1", "csrf" to "c1")), found.answers(step))

        // Redacted toString() never leaks secret values.
        assertFalse(found.cookies.first { it.name == "sid" }.toString().contains("s1"))

        // Extracted value takes precedence, and request header/body fallbacks work.
        found.extracted = mapOf("session" to "e1")
        assertEquals(SiteSignInCatch.Answers.Ready(mapOf("session" to "e1", "csrf" to "c1")), found.answers(step))

        val fromHeader = SiteSignInCatch()
        fromHeader.requests += SiteSignInCatch.Request("https://api.example.com/feed", mapOf("X-Session" to "h1"))
        assertEquals(SiteSignInCatch.Answers.Ready(mapOf("session" to "h1")), fromHeader.answers(step))
        assertFalse(fromHeader.requests.single().toString().contains("h1"))

        val fromBody = SiteSignInCatch()
        fromBody.requests += SiteSignInCatch.Request("https://api.example.com/auth", emptyMap(), """{"token":"j1"}""")
        assertEquals(SiteSignInCatch.Answers.Ready(mapOf("session" to "j1")), fromBody.answers(step))
        assertEquals("f1", SiteSignInCatch.field("token", "a=1&token=f1"))
        assertNull(SiteSignInCatch.field("token", "a=1&token="))
        assertNull(SiteSignInCatch.field("token", """{"token":null}"""))
        assertFalse(SiteSignInCatch.matches("https://example.com", "(("))

        // Domain matching edge cases (ported from BridgeSignInTests).
        assertTrue(SiteSignInCatch.isDomain("www.example.com", "example.com"))
        assertTrue(SiteSignInCatch.isDomain(".example.com", "example.com"))
        assertFalse(SiteSignInCatch.isDomain("badexample.com", "example.com"))

        // Cookie query URLs include current URL, step host, and cookieDomain hosts.
        val queries = SiteSignInCatch.cookieQueryUrls("https://www.example.com/feed", step).map { it.first }
        assertTrue(queries.contains("https://www.example.com/feed"))
        assertTrue(queries.contains("https://example.com/"))
    }

    @Test fun siteSignInProfileMarksErasesAndRecoversAfterCrash() = runBlocking {
        val marker = File(temp.newFolder("profile"), SiteSignInProfile.MARKER_FILE)
        val events = mutableListOf<String>()
        var supported = true
        val backend = object : SiteSignInProfile.Backend {
            override fun isSupported() = supported
            override fun eraseProfile(profileName: String, onDone: () -> Unit) {
                events += "erase:$profileName:marker=${marker.exists()}"
                onDone()
            }
        }

        val profile = SiteSignInProfile(marker, backend, Dispatchers.Unconfined)
        // No marker on fresh start -> nothing erased.
        profile.eraseIfMarked()
        assertTrue(events.isEmpty())

        // Opening writes marker and erases prior data.
        assertTrue(profile.prepareForOpen())
        assertTrue(marker.exists())
        assertEquals(listOf("erase:${SiteSignInProfile.PROFILE_NAME}:marker=true"), events)

        // Closing erases BEFORE removing marker.
        profile.eraseOnClose()
        assertFalse(marker.exists())
        assertEquals(2, events.size)

        // Crash recovery: marker left behind after kill -> next Store startup erases and clears marker.
        marker.writeText("1")
        val afterRestart = SiteSignInProfile(marker, backend, Dispatchers.Unconfined)
        afterRestart.eraseIfMarked()
        assertFalse(marker.exists())
        assertEquals(3, events.size)

        // Without MULTI_PROFILE / DELETE_BROWSING_DATA, opening fails closed without writing marker.
        supported = false
        assertFalse(afterRestart.prepareForOpen())
        assertFalse(marker.exists())
    }

    @Test fun siteSignInGateCoordinatesWithSealedProxyAndRecoversOnCancel() = runBlocking {
        val events = mutableListOf<String>()
        val marker = File(temp.newFolder("gate"), SiteSignInProfile.MARKER_FILE)
        var holdErase = false
        var profileSupported = true

        val proxyBackend = object : SealedProxy.Backend {
            override fun isSupported() = true
            override fun setDeadProxy(onDone: () -> Unit) {
                events += "setDeadProxy"
                onDone()
            }
            override fun clearProxy(onDone: () -> Unit) {
                events += "clearProxy"
                onDone()
            }
        }
        val profileBackend = object : SiteSignInProfile.Backend {
            override fun isSupported() = profileSupported
            override fun eraseProfile(profileName: String, onDone: () -> Unit) {
                events += "eraseProfile"
                if (!holdErase) onDone()
            }
        }

        val proxy = SealedProxy(proxyBackend)
        val profile = SiteSignInProfile(marker, profileBackend, Dispatchers.Unconfined)
        val gate = SiteSignInGate(proxy, profile)

        // Arm T4's dead proxy and register an active sealed WebView.
        assertTrue(proxy.ensureArmed())
        proxy.registerActive { events += "sealedTeardown" }
        assertEquals(SealedProxy.State.Armed, proxy.state.value)

        // Acquiring C2 gate closes sealed WebView -> clears dead proxy -> erases sign-in profile.
        val session = Any()
        assertTrue(gate.acquire(session))
        assertEquals(SealedProxy.State.SuspendedForSignIn, proxy.state.value)
        assertEquals(listOf("setDeadProxy", "sealedTeardown", "clearProxy", "eraseProfile"), events)

        // Releasing erases profile BEFORE resuming SealedProxy to Idle.
        events.clear()
        gate.release(Any()) // Wrong session is a no-op.
        assertEquals(SealedProxy.State.SuspendedForSignIn, proxy.state.value)
        gate.release(session)
        assertEquals(SealedProxy.State.Idle, proxy.state.value)
        assertEquals(listOf("eraseProfile"), events)
        assertFalse(marker.exists())

        // Next sealed page re-arms dead proxy cleanly.
        assertTrue(proxy.ensureArmed())
        assertEquals(SealedProxy.State.Armed, proxy.state.value)

        // Cancellation mid-acquire still erases and resumes proxy so T4 is never left stuck suspended.
        events.clear()
        holdErase = true
        val job = launch { gate.acquire(Any()) }
        yield()
        assertEquals(SealedProxy.State.SuspendedForSignIn, proxy.state.value)
        holdErase = false
        job.cancelAndJoin()
        assertEquals(SealedProxy.State.Idle, proxy.state.value)
        assertFalse(marker.exists())

        // Unsupported profile leaves Armed proxy untouched.
        assertTrue(proxy.ensureArmed())
        profileSupported = false
        assertFalse(gate.acquire(Any()))
        assertEquals(SealedProxy.State.Armed, proxy.state.value)
    }

    @Test fun cancellingAcquireWhileClearProxySuspendsStillResumesSealedProxy() = runBlocking {
        val marker = File(temp.newFolder("gate-clear-cancel"), SiteSignInProfile.MARKER_FILE)
        var holdClearProxy = true
        var clearResumed = false
        var eraseCount = 0

        val proxyBackend = object : SealedProxy.Backend {
            override fun isSupported() = true
            override fun setDeadProxy(onDone: () -> Unit) = onDone()
            override fun clearProxy(onDone: () -> Unit) {
                if (!holdClearProxy) {
                    clearResumed = true
                    onDone()
                }
            }
        }
        val profileBackend = object : SiteSignInProfile.Backend {
            override fun isSupported() = true
            override fun eraseProfile(profileName: String, onDone: () -> Unit) {
                eraseCount++
                onDone()
            }
        }

        val proxy = SealedProxy(proxyBackend)
        val profile = SiteSignInProfile(marker, profileBackend, Dispatchers.Unconfined)
        val gate = SiteSignInGate(proxy, profile)
        assertTrue(proxy.ensureArmed())

        val job = launch { gate.acquire(Any()) }
        yield()
        assertEquals(SealedProxy.State.SuspendedForSignIn, proxy.state.value)
        holdClearProxy = false
        job.cancelAndJoin()
        assertEquals(SealedProxy.State.Idle, proxy.state.value)
        assertTrue("Expected eraseOnClose() to run on cancellation during clearProxy", eraseCount >= 1)
        assertFalse(marker.exists())
        assertFalse("clearProxy callback was never fired before cancel", clearResumed)
    }

    @Test fun networkSignInDecodesRealCookieFixturesSubmitsOnceAndBlocksPairingSwap() = runBlocking {
        // Real wire fixture 1: reconnect_messaging_network_cookies.json (Instagram).
        store.held = life.pair()
        val model = NetworkSignIn(::api, this) { signedIn++ }
        val page = Any()
        answers += fixture("reconnect_messaging_network_cookies.json")
        model.open("instagram", page)
        coroutineContext.job.children.forEach { it.join() }

        val sitePhase = model.phase as NetworkSignIn.Phase.Site
        assertFalse(sitePhase.isSending)
        val cookies = sitePhase.step.cookies!!
        assertEquals("https://www.instagram.com/accounts/login/", cookies.url)
        assertEquals(listOf("sessionid", "csrftoken"), cookies.fields.map { it.id })
        assertEquals(SignInStep.CookieSource.Kind.Cookie, cookies.fields.first().sources.single().type)

        // Captured answers leave ONCE via answerNetworkSignIn; a second submit while sending is ignored.
        answers += fixture("reconnect_messaging_network_done.json")
        model.submitSite(mapOf("sessionid" to "s-1", "csrftoken" to "c-1"))
        model.submitSite(mapOf("sessionid" to "s-2", "csrftoken" to "c-2"))
        coroutineContext.job.children.forEach { it.join() }
        assertEquals(NetworkSignIn.Phase.Done, model.phase)
        assertEquals(1, signedIn)
        assertEquals(2, sent.size)
        assertEquals(
            Json.parseToJsonElement(
                """{"network":"instagram","loginId":"IG1","stepId":"cookies","type":"cookies","answers":{"sessionid":"s-1","csrftoken":"c-1"}}""",
            ).jsonObject,
            sent.last(),
        )

        // Real wire fixture 2: network_sign_in_step_cookies.json (extractJs + special + request_header).
        sent.clear()
        answers += fixture("network_sign_in_step_cookies.json")
        model.open("linkedin", page)
        coroutineContext.job.children.forEach { it.join() }
        val step2 = (model.phase as NetworkSignIn.Phase.Site).step.cookies!!
        assertEquals(
            listOf(
                SignInStep.CookieSource.Kind.Cookie,
                SignInStep.CookieSource.Kind.Special,
                SignInStep.CookieSource.Kind.RequestHeader,
            ),
            step2.fields.single().sources.map { it.type },
        )

        // Pairing swap before submitSite MUST NOT send cookies to the new pairing!
        val beforeSwap = sent.size
        store.held = store.held!!.copy(pairingId = "other-computer-pairing")
        model.submitSite(mapOf("session" to "stolen-if-sent"))
        coroutineContext.job.children.forEach { it.join() }
        assertEquals("Cookies must never cross pairings", beforeSwap, sent.size)
        assertEquals(NetworkSignIn.Phase.Idle, model.phase)

        // failSite reports clear error from Phase.Site.
        answers += fixture("reconnect_messaging_network_cookies.json")
        model.open("instagram", page)
        coroutineContext.job.children.forEach { it.join() }
        model.failSite(SiteSignInPolicy.offSiteMessage("Instagram"))
        assertEquals(NetworkSignIn.Phase.Failed(SiteSignInPolicy.offSiteMessage("Instagram")), model.phase)

        // Non-https cookies URL fails closed.
        answers += """{"status":"step","step":{"loginId":"L","stepId":"s","type":"cookies","cookies":{"url":"http://evil.example/login","fields":[]}}}"""
        model.open("instagram", page)
        coroutineContext.job.children.forEach { it.join() }
        assertTrue(model.phase is NetworkSignIn.Phase.Failed)
    }

    @Test fun signedOutAlertsOpenPhoneSignInForSiteNetworksAndWebViewHasZeroJsBridge() {
        for ((source, app) in listOf("instagram" to "Instagram", "messenger" to "Messenger", "linkedin" to "LinkedIn")) {
            val alert = SettingsAlert.SignedOut(source, app, fromPhone = true)
            assertEquals("Sign in", alert.button)
            assertEquals(Landing.Page(SettingsPath.ReconnectNetwork(source, app)), alert.landing)
        }
        val viewSource = File("src/main/kotlin/com/ericedouard/life/settings/networks/NetworkSignInSiteView.kt").readText()
        val secureWindowSource = File("src/main/kotlin/com/ericedouard/life/ui/SecureWindow.kt").readText()
        assertFalse("Site sign-in WebView must never register a JS bridge", viewSource.contains("addJavascriptInterface"))
        assertTrue(viewSource.contains("SecureWindow.hold("))
        assertTrue(secureWindowSource.contains("FLAG_SECURE"))
        assertTrue(secureWindowSource.contains("WeakHashMap"))
        assertTrue(viewSource.contains("rememberUpdatedState"))
        assertTrue(viewSource.contains("addDocumentStartJavaScript"))
        assertTrue(viewSource.contains("safeBrowsingEnabled = false"))
        assertTrue(viewSource.contains("setSupportMultipleWindows(false)"))
        assertTrue(viewSource.contains("onConsoleMessage"))
    }
}
