package com.ericedouard.life.shell

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import com.ericedouard.life.App
import java.util.UUID
import kotlinx.coroutines.flow.first

/** The app's tabs: his thread with Life, his chats and Search. */
enum class Tab { Life, Messaging, Search }

/** Result of tapping a tab bar item (`TabbedPages.selectOrReselect`, #5366). */
enum class TabReselectAction { None, PoppedOverlays, ScrollToLatest, FocusSearch }

/** A page opened over a tab's root. A feature adds one by writing its class, drawn by `Content`, in its own file. */
interface Page {
    /** The tab it always opens on; null: the tab it is opened from, and Life for a link. */
    val tab: Tab? get() = null

    /** It takes the whole height (a chat, its composer at the bottom): the tabs hide while it is on top. */
    val hidesTabs: Boolean get() = false

    /** On a wide window it stays beside the page opened over it, as a tab's root does. */
    val isList: Boolean get() = false

    /** Optional page key reported to Life when opened (`PhoneNotes`), so `thread` need not import feature pages. */
    val openedNoteName: String? get() = null

    /** Whether this page shows requests directly (`CardPage`, `MatterPage`), so `TabbedPages` need not import them. */
    val showsRequests: Boolean get() = false

    @Composable fun Content(app: App)
}

/**
 * What is open over each tab, ported from the iPhone's `TabbedPages`: each tab keeps its own stack, and every page is
 * pushed (Android's Pendant and Settings are pages too, not sheets). `awaySince` runs on a clock that counts sleep.
 */
class TabbedPages(
    private val nowMillis: () -> Long = { System.nanoTime() / 1_000_000L },
    private val surfaceOf: (Shown) -> String = ::defaultSurfaceOf,
    private val usagePeriod: () -> Any? = { null },
    private val onDwell: (surface: String, prevSurface: String?, dwellSeconds: Double) -> Unit = { _, _, _ -> },
    private val onPageRemoved: (Page) -> Unit = {},
    private val onTopChanged: () -> Unit = {},
) {
    /** One opening of a page: the same page opened twice is two, and so is one opened after the app was stopped. A tab's root has no page. */
    data class Shown(val id: String, val tab: Tab, val page: Page?)

    var selected by mutableStateOf(Tab.Life)
        private set

    private val stacks = Tab.entries.associateWith { mutableStateListOf(Shown("root-$it", it, null)) }
    private var awaySince: Long? = null
    private var period = usagePeriod()
    private var currentSurface = period?.let { surfaceOf(stacks.getValue(Tab.Life).last()) }
    private var prevSurface: String? = null
    private var enteredSurfaceAtMs = if (period != null) nowMillis() else 0L

    /** The tab a link selected while the app was away: it wins over the clock when he comes back. */
    private var linked: Tab? = null

    private var topId = top.id

    private fun trackTop() {
        if (top.id == topId) return
        topId = top.id
        onTopChanged()
    }

    private fun trackTransition(resuming: Boolean = false) {
        trackTop()
        val active = usagePeriod()
        val next = active?.let { surfaceOf(top) }
        if (!resuming && active === period && next == currentSurface) return
        val at = if (active == null) 0L else nowMillis()
        if (active !== period) {
            prevSurface = null
        } else if (!resuming) {
            recordDwell(at)
            prevSurface = currentSurface
        }
        period = active
        currentSurface = next
        enteredSurfaceAtMs = at
    }

    private fun recordDwell(at: Long) {
        val surface = currentSurface ?: return
        onDwell(surface, prevSurface, (at - enteredSurfaceAtMs).coerceAtLeast(0L) / 1000.0)
    }

    /** `tab`'s root, then its pages, the last on top. */
    fun stack(tab: Tab): List<Shown> = stacks.getValue(tab)

    val top: Shown get() = stack(selected).last()

    /** Whether `page` is open in any tab, on top or not. */
    fun isOpen(page: Page): Boolean = stacks.values.any { stack -> stack.any { it.page == page } }

    /** Whether nothing is open over the thread. */
    val isThreadOnTop: Boolean get() = top.let { it.tab == Tab.Life && it.page == null }

    /** Whether he has the thread itself before him, so what it shows he was told: not a page over it, another tab, or
     * the app away. */
    val isThreadInFront: Boolean get() = isThreadOnTop && isInFront

    /** Whether what is on top shows requests: Life's thread, a card or a matter. */
    val isRequestOnTop: Boolean get() = isThreadOnTop || top.page?.showsRequests == true

    /** Whether the app itself is before him: not the phone locked, or another app. */
    val isInFront: Boolean get() = awaySince == null

    /** Opens `page` over what is open. The page already on top is not opened again: a double tap is one. */
    fun open(page: Page) {
        val tab = page.tab ?: selected
        selected = tab
        if (stack(tab).last().page != page) stacks.getValue(tab) += Shown(UUID.randomUUID().toString(), tab, page)
        trackTransition()
    }

    /** Opens it and waits until he left it: Back, another tab or a link, whichever comes first. */
    suspend fun openUntilLeft(page: Page) {
        open(page)
        snapshotFlow { top.page }.first { it != page }
    }

    /** A link: its tab's pages close, then it opens there; the other tabs keep theirs. */
    fun replace(page: Page) {
        val tab = page.tab ?: Tab.Life
        val removed = stacks.getValue(tab).drop(1).mapNotNull { it.page }
        stacks.getValue(tab).run { removeRange(1, size) }
        removed.filter { it != page }.forEach(onPageRemoved)
        selected = tab
        linked = tab
        if (stack(tab).last().page != page) stacks.getValue(tab) += Shown(UUID.randomUUID().toString(), tab, page)
        trackTransition()
    }

    /** Back to `tab`'s root. */
    fun closeAll(tab: Tab) {
        val removed = stacks.getValue(tab).drop(1).mapNotNull { it.page }
        stacks.getValue(tab).run { removeRange(1, size) }
        removed.forEach(onPageRemoved)
        selected = tab
        linked = tab
        trackTransition()
    }

    /** Another pairing, or none: nothing of the last one stays open, but `kept` if he had it open. */
    fun closeAll(kept: Page? = null) {
        val wasOpen = kept != null && isOpen(kept)
        val removed = Tab.entries.flatMap { tab -> stacks.getValue(tab).drop(1).mapNotNull { it.page } }
        Tab.entries.forEach { tab -> stacks.getValue(tab).run { removeRange(1, size) } }
        removed.filter { !(wasOpen && it == kept) }.forEach(onPageRemoved)
        selected = Tab.Life
        linked = null
        if (wasOpen) open(kept) else trackTransition()
    }

    /** His tap on a tab: switches tabs, pops overlays when not at root, or asks Life's root thread to jump to latest (#5366). */
    fun tap(tab: Tab): TabReselectAction {
        if (tab != selected) {
            selected = tab
            trackTransition()
            return TabReselectAction.None
        }
        if (stack(tab).size > 1) {
            closeAll(tab)
            return TabReselectAction.PoppedOverlays
        }
        return when (tab) {
            Tab.Life -> TabReselectAction.ScrollToLatest
            Tab.Messaging -> TabReselectAction.None
            Tab.Search -> TabReselectAction.FocusSearch
        }
    }

    /** Back: the page on top, then the Life tab; from Life's root the system leaves the app. */
    fun back() {
        val stack = stacks.getValue(selected)
        if (stack.size > 1) {
            val popped = stack.removeAt(stack.lastIndex)
            popped.page?.let(onPageRemoved)
        } else {
            selected = Tab.Life
        }
        trackTransition()
    }

    fun wentAway(now: Long) {
        if (awaySince == null && period != null && usagePeriod() === period) recordDwell(nowMillis())
        awaySince = awaySince ?: now
        linked = null
    }

    fun cameBack(now: Long) {
        val away = awaySince ?: return
        selected = launchTab(selected, away, now, linked)
        awaySince = null
        linked = null
        trackTransition(resuming = true)
    }
}

private fun defaultSurfaceOf(shown: TabbedPages.Shown): String = when {
    shown.page != null -> "other"
    shown.tab == Tab.Search -> "search"
    shown.tab == Tab.Messaging -> "chat_list"
    else -> "ask_life"
}

/** On a wide window, which page of `stack` stays beside the one on top: the last that lists others under it. None: the
 * page on top has the window to itself. */
fun listBeside(stack: List<TabbedPages.Shown>): Int = stack.dropLast(1).indexOfLast { it.page == null || it.page.isList }

/** How long away still comes back on the last tab. */
const val AWAY_LIMIT_MILLIS = 5 * 60_000L

/** The tab the app opens on: a link's, whatever was selected; else Life after `AWAY_LIMIT_MILLIS` away; else the last. */
fun launchTab(last: Tab, awaySince: Long, now: Long, target: Tab?): Tab =
    target ?: if (now - awaySince < AWAY_LIMIT_MILLIS) last else Tab.Life
