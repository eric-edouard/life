package com.ericedouard.life

import android.content.ActivityNotFoundException
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.Badge
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfoV2
import androidx.compose.material3.adaptive.navigation.BackNavigationBehavior
import androidx.compose.material3.adaptive.navigation3.ListDetailSceneStrategy
import androidx.compose.material3.adaptive.navigation3.rememberListDetailSceneStrategy
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteItem
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffold
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffoldDefaults
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.rememberDecoratedNavEntries
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.scene.SinglePaneSceneStrategy
import androidx.navigation3.ui.NavDisplay
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.connection.HostMovePausedBar
import com.ericedouard.life.dictation.DICTATION_BAR_ROOM
import com.ericedouard.life.dictation.DictationBar
import com.ericedouard.life.dictation.FootRoom
import com.ericedouard.life.dictation.LocalFootRoom
import com.ericedouard.life.dictation.LocalSpeechSetup
import com.ericedouard.life.dictation.isDictationBarShown
import com.ericedouard.life.messaging.KeepChatsUpToDate
import com.ericedouard.life.messaging.MessagingRoute
import com.ericedouard.life.onboarding.SetupScreen
import com.ericedouard.life.search.SearchField
import com.ericedouard.life.search.SearchList
import com.ericedouard.life.settings.SettingsQuestion
import com.ericedouard.life.settings.phone.ComputerSpeechSetup
import com.ericedouard.life.settings.phone.FollowAppearance
import com.ericedouard.life.settings.privacy.keepRecoveryKey
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.thread.Jump
import com.ericedouard.life.thread.PhoneNotes
import com.ericedouard.life.thread.SetupLineNotice
import com.ericedouard.life.thread.ThreadRoute
import androidx.compose.material3.IconButton
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.stateDescription
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.pendant.ReportedPendant
import com.ericedouard.life.pendant.pendantInShort
import com.ericedouard.life.pendant.pendantPlace
import com.ericedouard.life.settings.privacy.BackupPage
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabReselectAction
import com.ericedouard.life.shell.listBeside
import com.ericedouard.life.spokenask.HeyLifeAskRow
import com.ericedouard.life.toasts.ToastHost
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LifeTheme
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.clampedTabFontScale
import com.ericedouard.life.ui.isReducedMotion
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/**
 * The app on screen: its tabs (a bar, or a rail where the window is wide), the pages of the tab he is on, and the
 * toasts, the one thing drawn over a page. `cameForward` runs each time the app comes to the front.
 */
@Composable
fun Shell(app: App, cameForward: suspend () -> Unit) {
    val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
    val gone by app.discards.gone.collectAsStateWithLifecycle()
    KeepUpToDate(app, pairing.life, cameForward)
    KeepChatsUpToDate(app, pairing.life)
    FollowAppearance(app)
    LifeTheme(app.design, hasHaptics = { app.store.settings.phone.value.isHapticsOn != false }) {
        val haptics = LocalHapticFeedback.current
        val adaptive = NavigationSuiteScaffoldDefaults.navigationSuiteType(currentWindowAdaptiveInfoV2())
        val isBar = adaptive == NavigationSuiteType.ShortNavigationBarCompact || adaptive == NavigationSuiteType.ShortNavigationBarMedium
        // A rail stands beside the page and takes none of its height: only a bar makes room.
        val makesRoom = isBar && (WindowInsets.isImeVisible || app.pages.top.page?.hidesTabs == true)
        val isInSetup = app.isInSetup(pairing)
        val type = if (pairing.life == null || isInSetup || app.setup.isShowing || makesRoom) NavigationSuiteType.None else adaptive
        NavigationSuiteScaffold(
            navigationItems = {
                Tab.entries.forEach { tab ->
                    val (waiting, what) = when (tab) {
                        Tab.Life -> (app.thread.page?.waiting?.count { !it.isDiscarded(gone) } ?: 0) to "waiting on you"
                        Tab.Messaging -> app.chats.list.unreadChats to "unread"
                        Tab.Search -> 0 to ""
                    }
                    NavigationSuiteItem(
                        selected = app.pages.selected == tab,
                        onClick = {
                            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                            when (app.pages.tap(tab)) {
                                TabReselectAction.ScrollToLatest -> app.thread.go(Jump.Target.Bottom)
                                TabReselectAction.FocusSearch -> app.store.search.wantsFocus = true
                                else -> Unit
                            }
                        },
                        icon = { Icon(painterResource(tab.icon), contentDescription = null) },
                        label = { TabWords { Text(tab.name, maxLines = 1) } },
                        navigationSuiteType = type,
                        badge = if (waiting == 0) null else {
                            { TabWords { Badge(Modifier.semantics { contentDescription = "$waiting $what" }) { Text("$waiting") } } }
                        },
                    )
                }
            },
            navigationSuiteType = type,
            containerColor = Brand.current.page,
        ) {
            val foot = remember { FootRoom() }
            val speechSetup = remember(app) { ComputerSpeechSetup(app) }
            val isDictationAway = pairing.life != null && !isInSetup && !app.pages.isThreadOnTop
            val isBackupOnTop = !isInSetup && app.pages.top.page == BackupPage
            val dictationShown = isDictationBarShown(app.dictationHost.thread, app.dictationEnding, isDictationAway)
            Box(Modifier.fillMaxSize()) {
                CompositionLocalProvider(LocalOpenLink provides opener(app), LocalFootRoom provides foot, LocalSpeechSetup provides speechSetup) {
                    if (isInSetup) SetupScreen(app) else Pages(app)
                    DictationBar(
                        app.dictationHost.thread, app.dictationEnding,
                        isAway = isDictationAway,
                        onEnding = { app.dictationEnding = it },
                        open = { app.pages.closeAll(Tab.Life) },
                        Modifier.align(Alignment.BottomCenter),
                    )
                }
                // Under the top bar, so it never covers the way back; on Backup, above the foot so it never covers the key row.
                ToastHost(
                    app.toasts,
                    toastHostModifier(atBottom = isBackupOnTop, footRoom = foot.room, dictationShown = dictationShown),
                    saidOnPage = CONNECTION.takeIf { isBackupOnTop && BackupPage.lossOf(app) != null },
                    atBottom = isBackupOnTop,
                ) {
                    if (pairing.life != null && !isInSetup && !app.setup.isShowing) SetupLineNotice(app)
                }
            }
        }
        News(
            app.thread,
            app.pages,
            app.toasts,
            isMoving = app.hostMove.isMoving,
            hostUpdates = app.hostUpdates,
            isViewingUpdates = (app.pages.top.page as? com.ericedouard.life.settings.SettingsPathOwner)?.path == com.ericedouard.life.settings.SettingsPath.Updates,
            openUpdates = { app.openSettings(com.ericedouard.life.settings.SettingsOpening(listOf(com.ericedouard.life.settings.SettingsPath.Updates))) },
            openPairing = { app.openHostMoveScanner(autoScan = false) },
            openConnection = {
                app.openSettings(
                    com.ericedouard.life.settings.SettingsOpening(
                        listOf(com.ericedouard.life.settings.SettingsPath.Phone(com.ericedouard.life.settings.PhonePage.Connection)),
                    ),
                )
            },
        )
        SettingsQuestion(app)
        PhoneNotes(
            pairingStore = app.store.pairing,
            topPage = app.pages.top,
            thread = app.thread,
            isAtRest = { app.pages.isThreadInFront && !app.setup.isShowing && app.entryToShow == null && app.thread.isAtRest && app.draft("").text.isEmpty() },
        )
    }
}

/** Places `ToastHost` under the top bar, or above the page's foot (and any active dictation bar) when the top row must stay uncovered. */
@Composable
internal fun BoxScope.toastHostModifier(
    atBottom: Boolean,
    footRoom: Dp,
    dictationShown: Boolean,
): Modifier = if (atBottom) {
    Modifier
        .align(Alignment.BottomCenter)
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
        .padding(bottom = footRoom + (if (dictationShown) DICTATION_BAR_ROOM else 0.dp) + 8.dp)
} else {
    Modifier
        .align(Alignment.TopCenter)
        .windowInsetsPadding(WindowInsets.safeDrawing)
        .padding(top = 64.dp)
}

/** A tab's words grow with his text size, up to what tabs side by side can hold. */
@Composable
private fun TabWords(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(density.density, clampedTabFontScale(density.fontScale)), content)
}

private val Tab.icon
    get() = when (this) {
        Tab.Life -> R.drawable.ic_mark
        Tab.Messaging -> R.drawable.ic_chat
        Tab.Search -> R.drawable.ic_search
    }

/** Keep each stack's saveable state decorated, but compose only the active tab's Back handler. */
@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
private fun Pages(app: App) {
    val entries = Tab.entries.associateWith { tab ->
        val stack = app.pages.stack(tab).toList()
        rememberDecoratedNavEntries(
            remember(stack) {
                val list = listBeside(stack)
                stack.mapIndexed { index, shown ->
                    val pane = when {
                        // Alone, or under the list, it takes the whole window.
                        list < 0 || index < list -> emptyMap()
                        index == list -> ListDetailSceneStrategy.listPane(stack[list].id)
                        else -> ListDetailSceneStrategy.detailPane(stack[list].id)
                    }
                    NavEntry(shown, contentKey = shown.id, metadata = pane) { if (it.page != null) it.page.Content(app) else Root(app, tab) }
                }
            },
            listOf(rememberSaveableStateHolderNavEntryDecorator()),
        )
    }
    val selected = app.pages.selected
    val reducedMotion = isReducedMotion
    BackHandler(enabled = selected != Tab.Life && app.pages.stack(selected).size == 1) {
        app.pages.back()
    }

    key(selected) {
        NavDisplay(
            entries = entries.getValue(selected),
            sceneStrategies = listOf(
                rememberListDetailSceneStrategy(backNavigationBehavior = BackNavigationBehavior.PopLatest),
                SinglePaneSceneStrategy(),
            ),
            transitionSpec = {
                if (reducedMotion) {
                    fadeIn(tween(150)) togetherWith fadeOut(tween(150))
                } else {
                    (slideInHorizontally(tween(260, easing = FastOutSlowInEasing)) { it / 4 } + fadeIn(tween(220))) togetherWith
                        (slideOutHorizontally(tween(260, easing = FastOutSlowInEasing)) { -it / 6 } + fadeOut(tween(180)))
                }
            },
            popTransitionSpec = {
                if (reducedMotion) {
                    fadeIn(tween(150)) togetherWith fadeOut(tween(150))
                } else {
                    (slideInHorizontally(tween(240, easing = FastOutSlowInEasing)) { -it / 6 } + fadeIn(tween(200))) togetherWith
                        (slideOutHorizontally(tween(240, easing = FastOutSlowInEasing)) { it / 4 } + fadeOut(tween(180)))
                }
            },
            predictivePopTransitionSpec = { swipeEdge ->
                if (reducedMotion) {
                    fadeIn(tween(150)) togetherWith fadeOut(tween(150))
                } else {
                    val dir = if (swipeEdge == 1) -1 else 1
                    (slideInHorizontally(tween(240, easing = FastOutSlowInEasing)) { -dir * it / 6 } + fadeIn(tween(200))) togetherWith
                        (slideOutHorizontally(tween(240, easing = FastOutSlowInEasing)) { dir * it / 4 } + fadeOut(tween(180)))
                }
            },
            onBack = app.pages::back,
        )
    }
}

@Composable
private fun Root(app: App, tab: Tab) = when (tab) {
    Tab.Life -> ThreadRoute(
        app,
        hostMoveBar = { pendingRecordings ->
            HostMovePausedBar(
                pendingRecordings = pendingRecordings,
                onConnect = { app.openHostMoveScanner(autoScan = true) },
                onManualCode = { app.openHostMoveScanner(autoScan = false) },
            )
        },
        heyLifeBanner = { modifier ->
            val heyLifeState by app.store.heyLife.state.collectAsStateWithLifecycle()
            val isHeyLifeStopping by app.store.heyLife.isStopping.collectAsStateWithLifecycle()
            heyLifeState?.takeIf { it.showsBanner }?.let { active ->
                HeyLifeAskRow(
                    state = active,
                    isStopping = isHeyLifeStopping,
                    onCancel = { app.store.heyLife.cancelAsk() },
                    onSend = { app.store.heyLife.sendPreview() },
                    onStop = { askId -> app.store.heyLife.stopAsk(askId) },
                    modifier = modifier,
                )
            }
        },
    )
    Tab.Messaging -> MessagingRoute(app)
    Tab.Search -> SearchRoute(app)
}

@Composable
private fun SearchRoute(app: App) {
    val search = app.store.search
    PageFrame(app, "Search", isRoot = true, field = { SearchField(search, app.dictationHost, app.pages, Tab.Search) }) { padding ->
        SearchList(
            { query ->
                app.InlineCodesForSearch(query)
            },
            search, app.thread,
            directory = app.people.directory,
            loadDirectory = app.people::loadDirectory,
            hidden = app.hiddenInLife,
            settings = app.store.settingsModel.view,
            pictureOf = app.chats.pictures::get,
            wantPictures = app.chats.pictures::want,
            toasts = app.toasts,
            padding = padding,
            pendantPlace = com.ericedouard.life.pendant.pendantPlace(app).presence,
            open = app::openFind,
            ask = { words ->
                app.pages.closeAll(Tab.Life)
                app.thread.ask(words, AskedFrom(tab = "life"))
            },
            searchChats = { words ->
                search.chats.setTextAndPlaceCursorAtEnd(words)
                app.pages.closeAll(Tab.Messaging)
            },
        )
    }
}

/** Life's own links open in the app; a web page, a mail or a call in the phone's app for it. */
@Composable
private fun opener(app: App): (String) -> Unit {
    val context = LocalContext.current
    return remember(app, context) {
        { link ->
            if (!app.openFromWords(link)) {
                try {
                    context.startActivity(Intent(if (link.startsWith("tel:", true)) Intent.ACTION_DIAL else Intent.ACTION_VIEW, link.toUri()))
                } catch (_: ActivityNotFoundException) {
                    app.toasts.say("No app on this phone opens that link.")
                }
            }
        }
    }
}

/** The thread read again while the app is in front: every 30 seconds, sooner after a read that failed or while Life works
 * on something this phone does not hear, and at once when the thread is uncovered, so an answer read behind a page counts
 * as told now that he sees it, and when the phone gets another network. */
@Composable
private fun KeepUpToDate(app: App, life: String?, cameForward: suspend () -> Unit) {
    val owner = LocalLifecycleOwner.current
    val came by rememberUpdatedState(cameForward)
    // What setup asks may have been allowed in Android's Settings meanwhile.
    LifecycleResumeEffect(app) {
        app.setup.refresh()
        onPauseOrDispose {}
    }
    LaunchedEffect(owner, life) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            app.thread.isInFront = true
            app.store.isAppInFront = true
            app.store.isThreadVisible = app.pages.isThreadInFront && !app.setup.isShowing
            try {
                launch { came() }
                // An answer that ended changed its card.
                launch { app.store.answers.settled.collect { app.thread.refresh() } }
                launch { app.laterVersion.read() }
                if (life != null) {
                    launch { app.hostUpdates.follow() }
                    launch { app.keepRecoveryKey() }
                    if (app.people.directory == null) launch { app.people.loadDirectory() }
                }
                // A draft his own message replaced keeps its place while he looks, then settles out of sight, past the
                // motion of what comes over it.
                launch {
                    snapshotFlow { app.pages.isRequestOnTop }.collectLatest { isOnTop ->
                        if (!isOnTop) delay(LOOKED_AWAY_MILLIS)
                        app.thread.looks(isOnTop)
                    }
                }
                app.readLook()
                awaitCancellation()
            } finally {
                app.thread.isInFront = false
                app.thread.looks(false)
                app.store.isAppInFront = false
                app.store.isThreadVisible = false
            }
        }
    }
    LaunchedEffect(app.thread.isInFront, app.pages.isThreadInFront, app.setup.isShowing) {
        app.store.isThreadVisible = app.thread.isInFront && app.pages.isThreadInFront && !app.setup.isShowing
    }
    val network by app.store.network.network.collectAsStateWithLifecycle()
    val waitingForBank = app.thread.page?.cards?.any { it.closed?.purchaseResult?.outcome == "bankCheck" } == true
    LaunchedEffect(owner, life, app.pages.isThreadOnTop, network, waitingForBank) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            if (network == null) app.thread.lostNetwork()
            var failures = 0
            while (true) {
                failures = if (app.thread.refresh()) 0 else failures + 1
                if (life != null && app.pages.isThreadOnTop) {
                    launch { app.pluginChat.refreshAvailability() }
                    launch { app.store.liveVoice.refreshAvailability() }
                }
                delay(nextReadMillis(failures, waitingForBank, app.thread.isFollowing))
            }
        }
    }
}

private const val LOOKED_AWAY_MILLIS = 600L
private const val FOLLOWED_MILLIS = 10_000L

/** A bank check changes only the foreground read cadence. Failures keep the usual backoff. */
internal fun nextReadMillis(failures: Int, waitingForBank: Boolean = false, following: Boolean = false): Long = when {
    failures in 1..5 -> 1_000L shl (failures - 1)
    failures == 0 && waitingForBank -> 5_000L
    failures == 0 && following -> FOLLOWED_MILLIS
    else -> 30_000L
}

/** The pendant once one is paired here or held by another paired phone, and Settings, one tap from every tab. */
@Composable
internal fun PhoneActions(app: App) {
    val brand = Brand.current
    val place = pendantPlace(app)
    if (place !is ReportedPendant.Place.None) {
        val tone: Color
        val words: String
        when (place) {
            is ReportedPendant.Place.Elsewhere -> {
                val reportedState by app.store.reportedPendant.state.collectAsStateWithLifecycle()
                val now = System.currentTimeMillis()
                val facts = place.reported.facts(
                    now,
                    isHostAway = reportedState.isHostAway || app.thread.outOfReachReason != null,
                )
                tone = if (facts.isRecording == true) brand.ok else brand.muted
                words = ReportedPendant.stateLine(facts, now)
            }
            ReportedPendant.Place.Here -> {
                val pendant = pendantInShort(app)
                tone = if (pendant.needsHim) brand.flag else if (pendant.isOn) brand.ok else brand.muted
                words = pendant.words
            }
            ReportedPendant.Place.None -> return
        }
        IconButton({ app.pages.open(PendantPage) }, Modifier.semantics { stateDescription = words }) {
            Icon(painterResource(R.drawable.ic_pendant), contentDescription = "Pendant", tint = tone)
        }
    }
    IconButton({ app.openSettingsHome() }) {
        Icon(painterResource(R.drawable.ic_settings), contentDescription = "Settings", tint = brand.ink)
    }
}
