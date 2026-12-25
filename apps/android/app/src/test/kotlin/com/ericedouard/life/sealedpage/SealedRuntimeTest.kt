package com.ericedouard.life.sealedpage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * Pure JVM tests for `SealedLinkGate`, `SealedLifecycle`, `SealedFallback`, `VisualHeightStore`,
 * and `SealedProxy` (Wall 1 + C2 site sign-in mutual exclusion).
 */
class SealedRuntimeTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun linkGateEnforcesRealTapFocusedHrefAllowlistAndSingleFire() {
        val gate = SealedLinkGate(tapWindowMs = 1_500L)
        val allowed = listOf("life:matter_aaaaaaaaaaaa", "msg:whatsapp|1")

        // Scripted click / location.href without a native tap is always blocked.
        assertNull(gate.consumeTapForNavigation("life:matter_aaaaaaaaaaaa", nowMs = 1_000L))

        // Disallowed schemes and life:// links are blocked even right after a real native tap.
        for (bad in listOf(
            "https://example.com",
            "http://127.0.0.1:8080",
            "javascript:alert(1)",
            "file:///etc/hosts",
            "content://com.example/a",
            "life://pair?code=1",
            "life://open?ref=matter_aaaaaaaaaaaa",
            "life:",
        )) {
            gate.recordNativeTap(nowMs = 2_000L)
            assertNull(bad, gate.consumeTapForNavigation(bad, nowMs = 2_050L))
        }

        // Expired native tap (> 1500 ms) is blocked.
        gate.recordNativeTap(nowMs = 3_000L)
        assertNull(gate.consumeTapForNavigation("life:matter_aaaaaaaaaaaa", nowMs = 4_501L))

        // Genuine tap on an allowed ref opens ONCE and decodes URL-escaped characters.
        gate.recordNativeTap(nowMs = 5_000L)
        val token = gate.consumeTapForNavigation("life:msg:whatsapp%7C1", nowMs = 5_100L)
        assertNotNull(token)
        // Second navigation from the same tap is immediately blocked (single-fire).
        assertNull(gate.consumeTapForNavigation("life:matter_aaaaaaaaaaaa", nowMs = 5_110L))
        // Resolving with exact matching focusedHref succeeds once.
        assertEquals(
            "msg:whatsapp|1",
            gate.resolveFocusedHref(token!!, "life:msg:whatsapp%7C1", "life:msg:whatsapp%7C1", allowed),
        )
        // Replaying the same token a second time returns null.
        assertNull(gate.resolveFocusedHref(token, "life:msg:whatsapp%7C1", "life:msg:whatsapp%7C1", allowed))

        // Tap on a non-link button whose JS calls location.href="life:..." fails focusedHref check.
        gate.recordNativeTap(nowMs = 6_000L)
        val buttonToken = requireNotNull(gate.consumeTapForNavigation("life:matter_aaaaaaaaaaaa", nowMs = 6_050L))
        assertNull(gate.resolveFocusedHref(buttonToken, "life:matter_aaaaaaaaaaaa", focusedHref = null, allowed))

        // Focused link points to a DIFFERENT address than requested navigation -> blocked.
        gate.recordNativeTap(nowMs = 7_000L)
        val mismatchToken = requireNotNull(gate.consumeTapForNavigation("life:matter_aaaaaaaaaaaa", nowMs = 7_050L))
        assertNull(
            gate.resolveFocusedHref(mismatchToken, "life:matter_aaaaaaaaaaaa", focusedHref = "life:msg:whatsapp%7C1", allowed),
        )

        // Genuine tap on a ref NOT listed by the server -> blocked.
        gate.recordNativeTap(nowMs = 8_000L)
        val unlistedToken = requireNotNull(gate.consumeTapForNavigation("life:matter_bbbbbbbbbbbb", nowMs = 8_050L))
        assertNull(
            gate.resolveFocusedHref(unlistedToken, "life:matter_bbbbbbbbbbbb", "life:matter_bbbbbbbbbbbb", allowed),
        )

        // Non-plain ref (contains spaces or ://) is always blocked even if somehow in allowlist.
        assertNull(SealedLinkGate.validatedLifeRef("life:hello%20world", listOf("hello world")))
        assertNull(SealedLinkGate.validatedLifeRef("life:https://evil.test", listOf("https://evil.test")))
    }

    @Test fun lifecycleSyncsHeightPaintReloadsOnceOnRendererDeathAndEnforcesWatchdog() {
        // Navigation before height waits for height.
        var navFirst = SealedLifecycle().resetForNewContent(hasCachedHeight = false)
        navFirst = navFirst.onPageFinished()
        assertFalse(navFirst.hasPainted)
        navFirst = navFirst.onHeightMeasured(300)
        assertTrue(navFirst.hasPainted)
        assertEquals(300, navFirst.heldHeightDp)

        // Height before navigation waits for navigation, keeping the latest height before paint.
        var heightFirst = SealedLifecycle().resetForNewContent(hasCachedHeight = false)
        heightFirst = heightFirst.onHeightMeasured(120).onHeightMeasured(600)
        assertFalse(heightFirst.hasPainted)
        heightFirst = heightFirst.onPageFinished()
        assertTrue(heightFirst.hasPainted)
        assertEquals(600, heightFirst.heldHeightDp)

        // Cached height allows immediate reveal on page finish.
        val cached = SealedLifecycle().resetForNewContent(hasCachedHeight = true).onPageFinished()
        assertTrue(cached.hasPainted)

        // Post-paint <4 dp jitter filter, while always allowing maxHeight boundary crossings.
        assertTrue(SealedLifecycle.shouldApplyPostPaintHeight(300, 302, hasPainted = false))
        assertFalse(SealedLifecycle.shouldApplyPostPaintHeight(300, 303, hasPainted = true))
        assertTrue(SealedLifecycle.shouldApplyPostPaintHeight(300, 304, hasPainted = true))
        assertTrue(
            SealedLifecycle.shouldApplyPostPaintHeight(
                VisualHeightStore.MAX_HEIGHT_DP - 2,
                VisualHeightStore.MAX_HEIGHT_DP,
                hasPainted = true,
            ),
        )

        // First renderer process death triggers one reload; stale watchdog for gen 0 ignored; second death falls back.
        var state = SealedLifecycle().onPreviewPainted()
        state = state.onRenderProcessGone()
        assertFalse(state.failed)
        assertFalse(state.hasPainted)
        assertEquals(1, state.reloadGeneration)
        state = state.onWatchdogTimeout(generation = 0)
        assertFalse(state.failed)

        state = state.onPreviewPainted().onRenderProcessGone()
        assertTrue(state.failed)

        // Hung page hits 10 s foreground watchdog and falls back.
        val hung = SealedLifecycle().onWatchdogTimeout(generation = 0)
        assertTrue(hung.failed)
        // Already painted page ignores watchdog.
        val painted = SealedLifecycle().onPreviewPainted().onWatchdogTimeout(generation = 0)
        assertFalse(painted.failed)
    }

    @Test fun fallbackRulesCoverVersionProxySignInTalkBackDigestAndErrors() {
        assertEquals(123, SealedFallback.parseChromiumMajor("123.0.6312.80"))
        assertEquals(122, SealedFallback.parseChromiumMajor("122.0.1"))
        assertEquals(134, SealedFallback.parseChromiumMajor("134.0.6998.135"))
        assertNull(SealedFallback.parseChromiumMajor(null))
        assertNull(SealedFallback.parseChromiumMajor(""))
        assertNull(SealedFallback.parseChromiumMajor("unknown"))

        assertFalse(
            SealedFallback.shouldFallback(
                webViewMajor = 123,
                proxySupported = true,
                proxySuspendedForSignIn = false,
                talkBackOn = false,
                digestValid = true,
                failed = false,
            ),
        )
        assertTrue(SealedFallback.shouldFallback(122, true, false, false, true, false))
        assertTrue(SealedFallback.shouldFallback(null, true, false, false, true, false))
        assertTrue(SealedFallback.shouldFallback(130, false, false, false, true, false))
        assertTrue(SealedFallback.shouldFallback(130, true, true, false, true, false))
        assertTrue(SealedFallback.shouldFallback(130, true, false, true, true, false))
        assertTrue(SealedFallback.shouldFallback(130, true, false, false, false, false))
        assertTrue(SealedFallback.shouldFallback(130, true, false, false, true, true))
    }

    @Test fun visualHeightStoreKeysByDigestWidthFontScaleEvictsLruAndSurvivesCorruptDisk() {
        val file = File(temp.newFolder("heights"), VisualHeightStore.FILE_NAME)
        val narrowKey = VisualHeightStore.key("aaaa1111", widthDp = 350, fontScale = 1.0f)
        val wideKey = VisualHeightStore.key("aaaa1111", widthDp = 700, fontScale = 1.0f)
        val largeFontKey = VisualHeightStore.key("aaaa1111", widthDp = 350, fontScale = 2.0f)
        assertEquals("aaaa1111:352:100", narrowKey)
        assertEquals("aaaa1111:704:100", wideKey)
        assertEquals("aaaa1111:352:200", largeFontKey)

        val writer = VisualHeightStore(file, capacity = 3)
        writer.store(310, narrowKey, "aaaa1111")
        writer.store(215, wideKey, "aaaa1111")
        // Clamps to 44..2400 dp.
        writer.store(10, "tiny:352:100", "tiny")
        assertEquals(VisualHeightStore.MIN_HEIGHT_DP, writer.exactHeight("tiny:352:100"))
        writer.store(99_999, "huge:352:100", "huge")
        assertEquals(VisualHeightStore.MAX_HEIGHT_DP, writer.exactHeight("huge:352:100"))
        writer.flush()

        val store2 = VisualHeightStore(file, capacity = 3)
        assertEquals(3, store2.count)
        assertNull("Evicted by LRU capacity 3", store2.exactHeight(narrowKey))
        assertEquals(215, store2.exactHeight(wideKey))
        // Different fontScale has null exactHeight but falls back via digest LRU.
        assertNull(store2.exactHeight(largeFontKey))
        assertEquals(215, store2.height(largeFontKey, "aaaa1111"))

        // Corrupt JSON on disk fails soft to empty store.
        file.writeText("not valid json")
        val corrupt = VisualHeightStore(file, capacity = 3)
        assertEquals(0, corrupt.count)
    }

    @Test fun sealedProxyWaitsForListenerAndCoordinatesWithC2SiteSignIn() {
        val events = mutableListOf<String>()
        var pendingSetDone: (() -> Unit)? = null
        var pendingClearDone: (() -> Unit)? = null
        val backend = object : SealedProxy.Backend {
            var supported = true
            override fun isSupported() = supported
            override fun setDeadProxy(onDone: () -> Unit) {
                events += "setDeadProxy"
                pendingSetDone = onDone
            }
            override fun clearProxy(onDone: () -> Unit) {
                events += "clearProxy"
                pendingClearDone = onDone
            }
        }

        val proxy = SealedProxy(backend)
        assertEquals(SealedProxy.State.Idle, proxy.state.value)

        // Two concurrent visuals share one setDeadProxy call and only resolve AFTER its listener runs.
        val results = mutableListOf<Boolean>()
        proxy.ensureArmed { results += it }
        proxy.ensureArmed { results += it }
        assertEquals(listOf("setDeadProxy"), events)
        assertTrue(results.isEmpty())
        assertEquals(SealedProxy.State.Arming, proxy.state.value)

        pendingSetDone!!.invoke()
        assertEquals(listOf(true, true), results)
        assertEquals(SealedProxy.State.Armed, proxy.state.value)

        // Active sealed WebViews must tear down BEFORE clearProxy runs for C2 site sign-in.
        val unregister1 = proxy.registerActive { events += "teardown-1" }
        proxy.registerActive { events += "teardown-2" }
        unregister1()

        var clearedForSignIn = false
        proxy.suspendForSiteSignIn { clearedForSignIn = true }
        assertEquals(SealedProxy.State.SuspendedForSignIn, proxy.state.value)
        assertEquals(listOf("setDeadProxy", "teardown-2", "clearProxy"), events)
        assertFalse(clearedForSignIn)

        // While suspended, new sealed loads are refused and newly registered views tear down immediately.
        var refusedDuringSignIn: Boolean? = null
        proxy.ensureArmed { refusedDuringSignIn = it }
        assertEquals(false, refusedDuringSignIn)
        var immediateTeardown = false
        proxy.registerActive { immediateTeardown = true }
        assertTrue(immediateTeardown)

        pendingClearDone!!.invoke()
        assertTrue(clearedForSignIn)

        // Once C2 site sign-in finishes, the next sealed page must re-arm and wait for listener before loading.
        proxy.resumeAfterSiteSignIn()
        assertEquals(SealedProxy.State.Idle, proxy.state.value)
        var rearmed: Boolean? = null
        proxy.ensureArmed { rearmed = it }
        assertNull(rearmed)
        assertEquals(SealedProxy.State.Arming, proxy.state.value)
        pendingSetDone!!.invoke()
        assertEquals(true, rearmed)
        assertEquals(SealedProxy.State.Armed, proxy.state.value)

        // Unsupported PROXY_OVERRIDE fails closed.
        backend.supported = false
        val unsupported = SealedProxy(backend)
        assertEquals(SealedProxy.State.Unsupported, unsupported.state.value)
        var unsupportedResult: Boolean? = null
        unsupported.ensureArmed { unsupportedResult = it }
        assertEquals(false, unsupportedResult)
    }

    @Test fun sealedProxyAwaitsMainThreadTeardownsBeforeClearAndIgnoresStaleArmGeneration() {
        val events = mutableListOf<String>()
        val mainQueue = ArrayDeque<() -> Unit>()
        val setCallbacks = mutableListOf<() -> Unit>()
        val clearCallbacks = mutableListOf<() -> Unit>()
        val backend = object : SealedProxy.Backend {
            override fun isSupported() = true
            override fun runOnMain(block: () -> Unit) { mainQueue += block }
            override fun setDeadProxy(onDone: () -> Unit) {
                events += "setDeadProxy#${setCallbacks.size + 1}"
                setCallbacks += onDone
            }
            override fun clearProxy(onDone: () -> Unit) {
                events += "clearProxy"
                clearCallbacks += onDone
            }
        }

        val proxy = SealedProxy(backend)

        // Generation 1 starts arming, then C2 suspends before gen 1 finishes.
        val gen1Results = mutableListOf<Boolean>()
        proxy.ensureArmed { gen1Results += it }
        proxy.registerActive { events += "teardown-on-main" }

        var cleared = false
        proxy.suspendForSiteSignIn { cleared = true }
        assertEquals(listOf(false), gen1Results)
        // Teardown is queued for main thread: clearProxy MUST NOT have run yet!
        assertEquals(listOf("setDeadProxy#1"), events)
        assertFalse(cleared)

        // Main thread runs teardown -> only THEN clearProxy runs -> then onCleared runs.
        while (mainQueue.isNotEmpty()) mainQueue.removeFirst().invoke()
        assertEquals(listOf("setDeadProxy#1", "teardown-on-main", "clearProxy"), events)
        clearCallbacks.removeFirst().invoke()
        assertTrue(cleared)

        // Resume and start generation 3 arming.
        proxy.resumeAfterSiteSignIn()
        val gen3Results = mutableListOf<Boolean>()
        proxy.ensureArmed { gen3Results += it }
        assertEquals(SealedProxy.State.Arming, proxy.state.value)

        // Stale generation 1 callback arrives late: MUST be ignored (state stays Arming, gen3 waiter still waits).
        setCallbacks[0].invoke()
        assertEquals(SealedProxy.State.Arming, proxy.state.value)
        assertTrue(gen3Results.isEmpty())

        // Generation 3 callback completes -> now Armed and waiter resolves true.
        setCallbacks[1].invoke()
        assertEquals(SealedProxy.State.Armed, proxy.state.value)
        assertEquals(listOf(true), gen3Results)
    }
}
