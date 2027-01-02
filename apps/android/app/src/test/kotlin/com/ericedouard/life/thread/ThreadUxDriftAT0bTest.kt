package com.ericedouard.life.thread

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.hub.SettingsPage
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.AiOverview
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabReselectAction
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.ToastStack
import com.ericedouard.life.toasts.ToastSwipe
import com.ericedouard.life.toasts.Toasts
import java.io.File
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests covering Amendment Order A-T0b (`#5398`, `#5411`, `#5462`, `#5384`, `#5366`). */
class ThreadUxDriftAT0bTest {
    private val now = Instant.parse("2026-12-25T10:00:00Z")

    @Test
    fun mainSessionStatusDecodesFromWireFixture() {
        val text = File("../../../fixtures/wire/life/read_life_conversation.json").readText()
        val page = LifeAPI.parseThread(text)
        val status = page.mainSession
        assertNotNull(status)
        assertEquals("Claude", status?.providerName)
        assertEquals(false, status?.compacting)
        assertEquals(false, status?.working)
        assertEquals(MainSessionStatus.CacheState.NEW, status?.cache?.state)
    }

    @Test
    fun mainSessionPillFormatsTokensAgeCacheAndCompacting() {
        assertEquals("850", MainSessionPillPresentation.formatTokens(850))
        assertEquals("4.2k", MainSessionPillPresentation.formatTokens(4_200))
        assertEquals("48k", MainSessionPillPresentation.formatTokens(48_000))
        assertEquals("1.2M", MainSessionPillPresentation.formatTokens(1_200_000))
        assertEquals("<1m", MainSessionPillPresentation.formatAge(0))
        assertEquals("12m", MainSessionPillPresentation.formatAge(12))
        assertEquals("2h 5m", MainSessionPillPresentation.formatAge(125))
        assertEquals("1d", MainSessionPillPresentation.formatAge(1_440))

        val expiring = MainSessionStatus.CacheStatus(
            state = MainSessionStatus.CacheState.WARM,
            expiresAt = now.plusSeconds(180),
            ttlMs = 3_600_000,
        )
        assertEquals("Expiring, 3m left", MainSessionPillPresentation.formatCache(expiring, isWorking = false, isOutOfReach = false, now = now))

        val expired = MainSessionStatus.CacheStatus(
            state = MainSessionStatus.CacheState.WARM,
            expiresAt = now.minusSeconds(10),
            completedAt = now.minusSeconds(600),
        )
        assertEquals("Expired, 10m idle", MainSessionPillPresentation.formatCache(expired, isWorking = false, isOutOfReach = false, now = now))

        val compacting = MainSessionPillPresentation.of(
            status = MainSessionStatus(providerName = "Claude", model = "Sonnet", effort = "high", compacting = true),
            settings = null,
            now = now,
        )
        assertTrue(compacting.isCompacting)
        assertEquals("Compacting conversation", compacting.talkBackLabel)

        val thinking = LiveAnswer().apply { draw(MainSessionLine.Thinking()) }
        assertTrue(showsCompactingLine(isWorking = true, isCompacting = true, live = thinking))
        assertFalse(showsCompactingLine(isWorking = true, isCompacting = false, live = thinking))
        val sending = LiveAnswer()
        assertFalse(showsCompactingLine(isWorking = true, isCompacting = true, live = sending))
        thinking.connection = LiveAnswer.Stage.Reconnecting
        assertFalse(showsCompactingLine(isWorking = true, isCompacting = true, live = thinking))

        val fallbackSettings = SettingsView(
            sections = emptyList(),
            settings = emptyList(),
            aiOverview = AiOverview(
                memory = AiOverview.Memory("codex"),
                askLife = AiOverview.User("OpenAI · GPT-5"),
                agents = AiOverview.User("OpenAI · GPT-5"),
            ),
        )
        val fallback = MainSessionPillPresentation.of(status = null, settings = fallbackSettings, now = now)
        assertEquals("GPT-5", fallback.modelTitle)
        assertTrue(fallback.hasKnownModel)
        assertEquals("GPT-5", fallback.talkBackLabel)
        assertTrue(MainSessionPillPresentation.canStartFirstConversation(status = null, settings = fallbackSettings))

        val deferredSettings = SettingsView(
            sections = emptyList(),
            settings = emptyList(),
            setupSteps = listOf(com.ericedouard.life.settings.ListedSetupStep("ai", "AI", "Life remembers", state = com.ericedouard.life.settings.ListedSetupStep.State.Needed)),
            aiOverview = AiOverview(
                memory = AiOverview.Memory("Not set up"),
                askLife = AiOverview.User("Off", setup = "needed"),
                agents = AiOverview.User("Off"),
            ),
        )
        val cached = MainSessionStatus(model = "Example Main", providerName = "Example", effort = "high")
        assertFalse(MainSessionPillPresentation.canStartFirstConversation(cached, null))
        assertFalse(MainSessionPillPresentation.canStartFirstConversation(cached, deferredSettings))
        assertFalse(MainSessionPillPresentation.canStartFirstConversation(cached, fallbackSettings, isOutOfReach = true))
        val deferredPill = MainSessionPillPresentation.of(status = null, settings = deferredSettings, now = now)
        assertFalse(deferredPill.hasKnownModel)
        assertEquals("AI not set up", deferredPill.modelTitle)
        assertNull(MainSessionPillPresentation.offTitle(null))
        val stale = MainSessionPillPresentation.of(status = cached, settings = deferredSettings, now = now)
        assertFalse(stale.hasKnownModel)
        assertEquals("AI not set up", stale.talkBackLabel)
        assertNull(stale.effortFraction)
        assertFalse(MainSessionPillPresentation.canStartFirstConversation(status = null, settings = deferredSettings))

        val noAccountSettings = SettingsView(
            sections = emptyList(),
            settings = emptyList(),
            aiOverview = AiOverview(
                memory = AiOverview.Memory("Claude"),
                askLife = AiOverview.User("No account", hasNoAccount = true),
                agents = AiOverview.User("No account", hasNoAccount = true),
            ),
        )
        assertFalse(MainSessionPillPresentation.of(status = null, settings = noAccountSettings, now = now).hasKnownModel)
        assertFalse(MainSessionPillPresentation.canStartFirstConversation(status = null, settings = noAccountSettings))

        val blankProvider = MainSessionPillPresentation.of(
            status = MainSessionStatus(providerName = "", model = "Example Main", effort = "  "),
            settings = null,
            now = now,
        )
        assertNull(blankProvider.providerName)
        assertEquals("Example Main", blankProvider.talkBackLabel)

        fun of(context: MainSessionStatus.ContextUsage?) = MainSessionPillPresentation.of(
            status = MainSessionStatus(model = "Example Main", context = context, cache = expiring), settings = null, now = now,
        )
        assertEquals("Expiring, 3m left · 24% full", of(MainSessionStatus.ContextUsage(48_000, maxTokens = 200_000)).standing)
        // Full is where Life compacts, as on the iPhone.
        assertEquals("Expiring, 3m left · 50% full", of(MainSessionStatus.ContextUsage(48_000, maxTokens = 200_000, autoCompactThreshold = 96_000)).standing)
        assertEquals("Expiring, 3m left · 48k used", of(MainSessionStatus.ContextUsage(48_000)).standing)
        assertEquals("Expiring, 3m left", of(null).standing)
    }

    @Test
    fun toastSwipeAndDismissAllTransientPreserveStandingToasts() {
        assertEquals(ToastSwipe.Exit.UP, ToastSwipe.exit(0f, -120f, 80f, isTransient = true))
        assertNull(ToastSwipe.exit(0f, -120f, 80f, isTransient = false))
        assertEquals(ToastSwipe.Exit.SIDEWAYS, ToastSwipe.exit(120f, -20f, 80f, isTransient = false))
        assertNull(ToastSwipe.exit(30f, -30f, 80f, isTransient = true))

        val toasts = Toasts()
        toasts.stand(Toast("Out of reach"), about = "connection")
        toasts.post(Toast("Notice 1"), about = "n1")
        toasts.post(Toast("Notice 2"), about = "n2")
        toasts.post(Toast("Notice 3"), about = "n3")
        toasts.post(Toast("Notice 4"), about = "n4")
        assertEquals(4, toasts.stack.transientCount)

        toasts.dismissAllTransient()
        assertFalse(toasts.stack.holds("n1"))
        assertFalse(toasts.stack.holds("n4"))
        assertTrue(toasts.stack.stands("connection"))
        assertEquals(1, ToastStack<String>().post("a", "a", 1000).transientCount)
    }

    @Test
    fun lifeTabReselectScrollsToLatestAndPopsOverlays() {
        val pages = TabbedPages()
        assertEquals(TabReselectAction.ScrollToLatest, pages.tap(Tab.Life))

        pages.open(SettingsPage)
        assertEquals(TabReselectAction.PoppedOverlays, pages.tap(Tab.Life))
        assertTrue(pages.isThreadOnTop)

        assertEquals(TabReselectAction.None, pages.tap(Tab.Messaging))
        assertEquals(TabReselectAction.None, pages.tap(Tab.Messaging))
    }
}
