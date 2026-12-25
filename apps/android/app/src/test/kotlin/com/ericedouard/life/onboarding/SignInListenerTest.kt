package com.ericedouard.life.onboarding

import com.ericedouard.life.connector.LifeError
import java.io.IOException
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URI
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Pure JVM port of iOS `SignInListenerTests.swift` plus `PhoneSignInRunner` handoff & pairing isolation tests. */
class SignInListenerTest {
    private fun freePort(): Int = ServerSocket(0).use { it.localPort }

    private fun pageUrl(port: Int, host: String = "127.0.0.1", state: String = "made-up"): String =
        "https://auth.example.test/authorize?redirect_uri=http%3A%2F%2F$host%3A$port%2Fcallback&state=$state"

    private fun getStatus(port: Int, target: String): Int {
        val conn = URI("http://127.0.0.1:$port$target").toURL().openConnection() as HttpURLConnection
        conn.connectTimeout = 2_000
        conn.readTimeout = 2_000
        conn.instanceFollowRedirects = false
        return try {
            conn.responseCode
        } finally {
            conn.disconnect()
        }
    }

    @Test fun onlyAnHttpsPageComingBackToThisDeviceIsCaught() {
        assertEquals(50_244, SignInPage.parse(pageUrl(50_244))?.port)
        assertEquals("localhost", SignInPage.parse(pageUrl(1455, host = "localhost"))?.host)
        val plusState = SignInPage.parse(pageUrl(50_244, state = "abc+def%2Bghi"))
        assertEquals("abc+def+ghi", plusState?.state)
        assertEquals(
            "http://127.0.0.1:50244/callback?state=abc+def%2Bghi&code=x+y",
            plusState?.callback("GET /callback?state=abc+def%2Bghi&code=x+y HTTP/1.1"),
        )
        for (refused in listOf(
            pageUrl(50_244).replace("https:", "http:"),
            pageUrl(50_244, host = "example.test"),
            pageUrl(50_244, state = ""),
            "https://auth.example.test/device",
            "https://auth.example.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A50244%2Fcallback%3Fextra%3D1&state=s",
        )) {
            assertNull(refused, SignInPage.parse(refused))
        }
    }

    @Test fun theMatchingRequestIsTakenOnceAfterEveryRefusal() = runBlocking {
        val port = freePort()
        val page = SignInPage.parse(pageUrl(port))!!
        val listener = SignInListener(page)
        listener.start()
        try {
            for (wrong in listOf(
                "/elsewhere?state=made-up&code=1",
                "/callback?code=1",
                "/callback?state=other&code=1",
                "/callback?state=made-up",
                "/callback?state=made-up&code=1&code=2",
            )) {
                assertEquals(wrong, 404, getStatus(port, wrong))
            }
            assertEquals(200, getStatus(port, "/callback?state=made-up&code=one-time"))
            assertEquals("http://127.0.0.1:$port/callback?state=made-up&code=one-time", listener.callback())
            try {
                getStatus(port, "/callback?state=made-up&code=again")
                fail("Second request must find nothing listening")
            } catch (_: IOException) {
                // Expected: listener closed immediately after accepting once.
            }
        } finally {
            listener.close()
        }
    }

    @Test fun aClosedPageTakesNothing() = runBlocking {
        val port = freePort()
        val listener = SignInListener(SignInPage.parse(pageUrl(port))!!)
        listener.start()
        listener.close()
        try {
            listener.callback()
            fail("Expected Closed failure")
        } catch (_: SignInListener.Failure.Closed) {
            // Expected.
        }
        try {
            getStatus(port, "/callback?state=made-up&code=1")
            fail("Closed listener must refuse connections")
        } catch (_: IOException) {
            // Expected.
        }
    }

    @Test fun aTakenPortIsSaid() {
        val port = freePort()
        val page = SignInPage.parse(pageUrl(port))!!
        val first = SignInListener(page)
        first.start()
        try {
            val second = SignInListener(page)
            try {
                second.start()
                fail("Expected PortTaken failure")
            } catch (_: SignInListener.Failure.PortTaken) {
                // Expected.
            }
        } finally {
            first.close()
        }
    }

    @Test fun runnerFinishesWhenPairingMatchesAndCancelsOnMismatch() = runBlocking {
        val url = pageUrl(freePort())
        var finished: String? = null
        val cancelled = mutableListOf<String>()
        val ok = PhoneSignInRunner(
            currentPairingId = { "pair-1" },
            startRemote = { _, _ -> ComputerSignInStart(flow = "f1", url = url) },
            finishRemote = { _, flow, cb -> finished = "$flow:$cb" },
            cancelRemote = { _, flow -> cancelled += flow },
            openBrowser = { true },
            awaitCallback = { _, open ->
                assertTrue(open())
                Result.success("http://127.0.0.1:1/callback?state=made-up&code=secret")
            },
        )
        assertEquals(PhoneSignInEnd.Done, ok.run(mapOf("what" to "agents", "account" to "codex")))
        assertNotNull(finished)
        assertTrue(cancelled.isEmpty())

        var active = "pair-1"
        var finishCalled = false
        val mismatched = PhoneSignInRunner(
            currentPairingId = { active },
            startRemote = { _, _ -> ComputerSignInStart(flow = "f2", url = url) },
            finishRemote = { _, _, _ -> finishCalled = true },
            cancelRemote = { _, flow -> cancelled += flow },
            openBrowser = { true },
            awaitCallback = { _, _ ->
                active = "pair-2"
                Result.success("http://127.0.0.1:1/callback?state=made-up&code=secret")
            },
        )
        val end = mismatched.run(mapOf("what" to "agents", "account" to "codex"))
        assertTrue(end is PhoneSignInEnd.Failed)
        assertFalse(finishCalled)
    }

    @Test fun runnerFallsBackToComputerWhenServerSaysAtComputerOrUrlInvalid() = runBlocking {
        val cancelled = mutableListOf<String>()
        val atComputer = PhoneSignInRunner(
            currentPairingId = { "pair-1" },
            startRemote = { _, _ -> ComputerSignInStart(atComputer = true) },
            finishRemote = { _, _, _ -> },
            cancelRemote = { _, flow -> cancelled += flow },
            openBrowser = { true },
        )
        assertEquals(PhoneSignInEnd.AtComputer, atComputer.run(mapOf("what" to "google", "address" to "a@example.test")))

        val invalid = PhoneSignInRunner(
            currentPairingId = { "pair-1" },
            startRemote = { _, _ -> ComputerSignInStart(flow = "f-bad", url = "http://not-https.example/auth") },
            finishRemote = { _, _, _ -> },
            cancelRemote = { _, flow -> cancelled += flow },
            openBrowser = { true },
        )
        assertEquals(PhoneSignInEnd.AtComputer, invalid.run(mapOf("what" to "google", "address" to "a@example.test")))
        assertEquals(listOf("f-bad"), cancelled)
    }

    @Test fun runnerFallsBackWhenBrowserUnavailableAndNeverLeaksCodeInErrors() = runBlocking {
        val url = pageUrl(freePort())
        val cancelled = mutableListOf<String>()
        val noBrowser = PhoneSignInRunner(
            currentPairingId = { "pair-1" },
            startRemote = { _, _ -> ComputerSignInStart(flow = "f-no-browser", url = url) },
            finishRemote = { _, _, _ -> },
            cancelRemote = { _, flow -> cancelled += flow },
            openBrowser = { false },
            awaitCallback = { _, _ -> Result.failure(PhoneSignInRunner.BrowserUnavailable) },
        )
        assertEquals(PhoneSignInEnd.AtComputer, noBrowser.run(mapOf("what" to "agents", "account" to "codex")))
        assertEquals(listOf("f-no-browser"), cancelled)

        val secretCode = "super-secret-oauth-code-999"
        val failed = PhoneSignInRunner(
            currentPairingId = { "pair-1" },
            startRemote = { _, _ -> ComputerSignInStart(flow = "f-fail", url = url) },
            finishRemote = { _, _, _ -> throw LifeError.Failed("rejected") },
            cancelRemote = { _, _ -> },
            openBrowser = { true },
            awaitCallback = { _, _ -> Result.success("http://127.0.0.1:1/callback?state=made-up&code=$secretCode") },
        )
        val end = failed.run(mapOf("what" to "agents", "account" to "codex")) as PhoneSignInEnd.Failed
        assertFalse(end.reason.contains(secretCode))
    }
}
