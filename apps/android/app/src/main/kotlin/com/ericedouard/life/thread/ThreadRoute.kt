package com.ericedouard.life.thread

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.connection.HostMovePausedBar
import com.ericedouard.life.onboarding.INTERVIEW_TAB
import com.ericedouard.life.onboarding.Interview
import com.ericedouard.life.onboarding.isInterviewing
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pluginchat.PluginChatRoute
import com.ericedouard.life.settings.AgentWorkList
import com.ericedouard.life.settings.AiPage
import com.ericedouard.life.settings.privacy.BackupPage
import com.ericedouard.life.settings.PairPage
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPage
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.toasts.toastSurface
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.small
import java.time.Instant
import kotlinx.coroutines.delay

/** The single plugin chat page, opened only from the Life chat's session pill. */
data object PluginChatPage : Page {
    override val tab: Tab = Tab.Life
    override val hidesTabs: Boolean = true

    @Composable
    override fun Content(app: App) {
        val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
        val network by app.store.network.network.collectAsStateWithLifecycle()
        PluginChatRoute(
            model = app.pluginChat,
            dictationHost = app.dictationHost,
            isPaired = pairing.life != null,
            network = network,
            onAttach = { _, uris, from, copied -> app.attachPluginChat(uris, from, copied) },
            onToast = app.toasts::say,
            onOpenFile = { app.pages.open(com.ericedouard.life.files.FilePage(it, isPluginChat = true)) },
            onGone = { if (app.pages.top.page == PluginChatPage) app.pages.back() },
            onLeave = app.pages::back,
        )
    }
}

/** The Life tab: his thread, or the way to pair. */
@Composable
fun ThreadRoute(app: App) {
    val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
    if (pairing.life == null) {
        PageFrame(app, "Life", isRoot = true) { padding ->
            ScrollingColumn(padding) {
                val isUnread = Half.Life in pairing.unread
                QuietNote(if (isUnread) pairing.unreadWords(Half.Life) else "Pair this phone with Life to see your thread.")
                Pill(if (isUnread) "Pair again" else "Pair with Life", primary = !isUnread) { app.pages.open(PairPage) }
            }
        }
        return
    }
    val canAnswer = app.canStartFirstConversation()
    val isInterviewing = canAnswer && app.setup.isInterviewing(app.thread)
    val pendant by app.store.pendant.status.collectAsStateWithLifecycle()
    val focus = LocalFocusManager.current
    // The interview and the main thread share one field and dismiss it after a send.
    // While the paired computer is moving, replace AskField with a clear paused-move bar and direct scanner entry.
    val field = @Composable {
        if (app.hostMove.isMoving) {
            HostMovePausedBar(
                pendingRecordings = pendant.queued.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(),
                onConnect = { app.openHostMoveScanner(autoScan = true) },
                onManualCode = { app.openHostMoveScanner(autoScan = false) },
            )
        } else {
            AskField(
                app,
                AskedFrom(tab = if (isInterviewing) INTERVIEW_TAB else THREAD_TAB),
                prompt = when {
                    canAnswer -> "Ask Life anything"
                    else -> MainSessionPillPresentation.offTitle(app.store.settingsModel.view) ?: "Ask Life"
                },
            ) {
                focus.clearFocus()
                app.setup.finishInterview()
            }
        }
    }
    val isPillOpen = app.isSessionPillOpen
    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(isPillOpen) {
        now = Instant.now()
        if (isPillOpen) {
            focus.clearFocus()
            app.pluginChat.refreshAvailability()
        }
        while (isPillOpen) {
            delay(30_000L)
            now = Instant.now()
        }
    }
    val agents = app.store.agents
    // The app's own state, not the tabs': leaving the app ends the reads at once, coming back starts them.
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val isInFront = lifecycle.isAtLeast(Lifecycle.State.RESUMED) && app.pages.isThreadOnTop && !app.setup.isShowing
    // The thread in front follows his agents: at once as it comes forward, as Life's page changes and as the pill opens.
    LaunchedEffect(isPillOpen) { if (isPillOpen) agents.refreshWork() }
    LaunchedEffect(isInFront, app.thread.pagesRead) {
        while (isInFront) {
            agents.refreshWork()
            delay(if (agents.work?.running.isNullOrEmpty()) 30_000L else 10_000L)
        }
    }
    LaunchedEffect(app.pages.isThreadOnTop, isInterviewing) {
        if (!app.pages.isThreadOnTop || isInterviewing) app.isSessionPillOpen = false
    }
    LaunchedEffect(isPillOpen, app.store.settingsModel.view == null) {
        if (app.store.settingsModel.view == null) app.store.settingsModel.refresh()
    }
    BackHandler(isPillOpen && app.pages.isThreadOnTop) { app.isSessionPillOpen = false }
    val hasAgents by remember { derivedStateOf { agents.work?.label != null } }
    val blocks by remember(agents) { derivedStateOf { agents.work?.pillBlocks.orEmpty() } }
    val pluginChatName = app.pluginChat.entryName
    val mainSessionPill = remember(app.thread.page?.mainSession, app.store.settingsModel.view, app.thread.isCompacting, app.thread.isWorking, app.thread.outOfReachSince != null, now) {
        MainSessionPillPresentation.of(
            status = app.thread.page?.mainSession,
            settings = app.store.settingsModel.view,
            isCompacting = app.thread.isCompacting,
            isWorking = app.thread.isWorking,
            isOutOfReach = app.thread.outOfReachSince != null,
            now = now,
        )
    }
    val showModelPill = !isInterviewing && (mainSessionPill.hasKnownModel || mainSessionPill.isCompacting || app.thread.outOfReachSince != null || pluginChatName != null || hasAgents || blocks.isNotEmpty() || isPillOpen)
    var fieldRoom by remember { mutableStateOf(0.dp) }
    Box(Modifier.fillMaxSize()) {
        PageFrame(
            app,
            "Life",
            isRoot = true,
            actionsLeading = {
                if (showModelPill) {
                    val work = agents.work.takeIf { app.thread.outOfReachSince == null }
                    MainSessionPill(mainSessionPill, work, isPillOpen, onClick = { app.isSessionPillOpen = true })
                }
            },
            field = field,
        ) { padding ->
            SideEffect { fieldRoom = padding.calculateBottomPadding() }
            val isThreadEmpty = app.thread.timeline.lines.isEmpty()
            if (isInterviewing && isThreadEmpty) return@PageFrame ScrollingColumn(padding) { Interview(later = app.setup::finishInterview) }
            val showInterviewBelow = isInterviewing && !isThreadEmpty
            val sides = LocalLayoutDirection.current
            Box(Modifier.fillMaxSize()) {
                Column {
                    val threadPadding = if (!showInterviewBelow) padding
                    else PaddingValues(
                        padding.calculateStartPadding(sides),
                        padding.calculateTopPadding(),
                        padding.calculateEndPadding(sides),
                        0.dp,
                    )
                    if (showInterviewBelow) {
                        Box(Modifier.weight(1f)) { ThreadScreen(app, threadPadding) }
                        Column(
                            Modifier.fillMaxWidth().padding(
                                start = LocalDesign.current[DesignBasic.Gutter].dp,
                                end = LocalDesign.current[DesignBasic.Gutter].dp,
                                top = 12.dp,
                                bottom = padding.calculateBottomPadding() + 12.dp,
                            ),
                        ) { Interview(later = app.setup::finishInterview) }
                    } else {
                        ThreadScreen(app, threadPadding)
                    }
                }
            }
        }
        // Over the bar too: the open pill grows from the closed one's place, and a tap anywhere else closes it.
        if (showModelPill) {
            if (isPillOpen) {
                Box(
                    Modifier.fillMaxSize().clickable(interactionSource = null, indication = null, onClickLabel = "Close") {
                        app.isSessionPillOpen = false
                    },
                )
            }
            val mainSessionPicker = remember(app.thread.page?.mainSession, app.store.settingsModel.view) {
                MainSessionPickerModel.of(app.thread.page?.mainSession, app.store.settingsModel.view)
            }
            MainSessionDetails(
                mainSessionPill,
                picker = mainSessionPicker,
                isOutOfReach = app.thread.outOfReachSince != null,
                isSaving = app.store.settingsModel.isBusy(SettingsMap.ASK_LIFE_AI),
                saveError = app.store.settingsModel.refusal(SettingsMap.ASK_LIFE_AI),
                isExpanded = isPillOpen,
                onClose = { app.isSessionPillOpen = false },
                onChangeModel = {
                    app.isSessionPillOpen = false
                    app.openSettings(SettingsOpening(listOf(SettingsPath.Ai(AiPage.Agents))))
                },
                onPickSetting = { setting, value ->
                    app.store.settingsModel.change(setting, to = value, isConfirmed = true)
                },
                pluginChatName = pluginChatName,
                pluginChatId = app.pluginChat.state?.pluginId.takeIf { pluginChatName != null },
                pluginChatAppearance = app.pluginChat.state?.appearance.takeIf { pluginChatName != null },
                blocks = if (app.thread.outOfReachSince == null) blocks else emptyList(),
                pluginChatNote = app.pluginChat.entryNote,
                onOpenPluginChat = {
                    app.isSessionPillOpen = false
                    app.pages.open(PluginChatPage)
                },
                modifier = Modifier.align(Alignment.TopEnd)
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                    .padding(bottom = fieldRoom),
            ) {
                AgentWorkList(
                    app,
                    isOutOfReach = app.thread.outOfReachSince != null,
                    now = now,
                    mainModel = mainSessionPill.modelTitle.takeIf { mainSessionPill.hasKnownModel },
                ) { matter ->
                    app.isSessionPillOpen = false
                    app.pages.open(matter)
                }
            }
        }
    }
}

/** Opens the place that settles why Ask Life can't answer, and changes nothing there. */
internal fun App.openAskLifeSetup(step: FailedAskSetupStep) = when (step) {
    FailedAskSetupStep.SetUpAi -> openOnComputer("ai")
    FailedAskSetupStep.Automation -> openSettings(SettingsOpening(listOf(SettingsPath.Area(SettingsArea.Automation))))
    FailedAskSetupStep.AiUsage -> openSettings(SettingsOpening(listOf(SettingsPath.Area(SettingsArea.AiUsage))))
    FailedAskSetupStep.Again -> {}
}

internal fun App.canStartFirstConversation(): Boolean =
    MainSessionPillPresentation.canStartFirstConversation(
        status = thread.page?.mainSession,
        settings = store.settingsModel.view,
        isOutOfReach = thread.outOfReachSince != null,
    )

@Composable
internal fun SetupLineNotice(app: App) {
    if (app.canStartFirstConversation() && app.setup.isInterviewing(app.thread) && app.thread.timeline.lines.isEmpty()) return
    val isOutOfReach = app.thread.outOfReachSince != null
    val threadPage = app.thread.page
    val pairingId = app.store.api()?.pairingId
    val nextLine = if (isOutOfReach) null else SetupLine.of(threadPage)
    val isKnown = !isOutOfReach && threadPage != null
    val refs = SetupLine.refs(threadPage)
    val turnedOff = threadPage?.setupTurnedOff.orEmpty()
    var shown by remember { mutableStateOf<SetupLine?>(null) }
    var previous by remember { mutableStateOf(Triple(pairingId, refs, isKnown)) }
    val haptics = LocalHapticFeedback.current

    LaunchedEffect(pairingId, nextLine, isKnown, refs, turnedOff) {
        val (oldPairing, oldRefs, _) = previous
        val fixed = if (oldPairing == pairingId && isKnown && nextLine == null) {
            shown?.afterFix(of = oldRefs, turnedOff = turnedOff)
        } else null
        previous = Triple(pairingId, refs, isKnown)
        shown = nextLine ?: fixed
        if (nextLine == null && fixed != null) haptics.performHapticFeedback(HapticFeedbackType.Confirm)
    }
    LaunchedEffect(shown) {
        if (shown is SetupLine.Fixed) {
            delay(2_000L)
            shown = null
        }
    }

    if (!app.pages.isThreadOnTop) return
    shown?.let { line ->
        SetupLineRow(line) {
            when (line) {
                is SetupLine.Problem -> app.openFix(line.request)
                is SetupLine.Several -> app.pages.open(SettingsPage)
                is SetupLine.Fixed -> {}
            }
        }
    }
}

/** A broken setup's fix, from its line, its notification or Settings; any other request opens its card (the iPhone's `openFix`). */
internal fun App.openFix(request: RequestForOwner) {
    when (val fix = SetupFix.of(request)) {
        is SetupFix.Page -> openSettings(SettingsOpening(listOf(fix.path)))
        SetupFix.Backup -> pages.open(BackupPage)
        SetupFix.Card, null -> pages.open(CardPage(request.ref))
    }
}

/** The one line at the top of the thread while something Life needs is broken: one opens its fix directly, several open
 * Settings, and once fixed it shows a tick for two seconds before going. */
@Composable
private fun SetupLineRow(line: SetupLine, onClick: () -> Unit) {
    val brand = Brand.inverse
    val isFixed = line is SetupLine.Fixed
    Row(
        Modifier.toastSurface(brand)
            .then(if (isFixed) Modifier else Modifier.clickable(onClickLabel = "Open fix", onClick = onClick))
            .heightIn(min = 48.dp)
            .padding(horizontal = LocalDesign.current[DesignBasic.Gutter].dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (isFixed) Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = brand.ok, modifier = Modifier.size(18.dp))
        BasicText(line.title, style = small(if (isFixed) brand.ink else brand.flag))
    }
}

internal fun setupLineOf(broken: List<RequestForOwner>): String = broken.singleOrNull()?.title ?: "${broken.size} things need you"
