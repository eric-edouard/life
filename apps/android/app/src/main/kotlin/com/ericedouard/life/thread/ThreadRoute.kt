package com.ericedouard.life.thread

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.connection.HostMovePausedBar
import com.ericedouard.life.onboarding.INTERVIEW_TAB
import com.ericedouard.life.onboarding.Interview
import com.ericedouard.life.onboarding.isInterviewing
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.settings.privacy.BackupPage
import com.ericedouard.life.settings.PairPage
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPage
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.small
import java.time.Instant
import kotlinx.coroutines.delay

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
    val isInterviewing = app.setup.isInterviewing(app.thread)
    val pendant by app.store.pendant.status.collectAsStateWithLifecycle()
    // One field for both, so it keeps its focus as the interview ends.
    // While the paired computer is moving, replace AskField with a clear paused-move bar and direct scanner entry.
    val field = @Composable {
        if (app.hostMove.isMoving) {
            HostMovePausedBar(
                pendingRecordings = pendant.queued.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(),
                onConnect = { app.openHostMoveScanner(autoScan = true) },
                onManualCode = { app.openHostMoveScanner(autoScan = false) },
            )
        } else {
            AskField(app, AskedFrom(tab = if (isInterviewing) INTERVIEW_TAB else Tab.Life.name), sent = app.setup::finishInterview)
        }
    }
    var isModelExpanded by remember { mutableStateOf(false) }
    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(isModelExpanded) {
        now = Instant.now()
        while (isModelExpanded) {
            delay(30_000L)
            now = Instant.now()
        }
    }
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
    val showModelPill = !isInterviewing && (mainSessionPill.hasKnownModel || mainSessionPill.isCompacting || app.thread.outOfReachSince != null)
    PageFrame(
        app,
        "Life",
        isRoot = true,
        actionsLeading = {
            if (showModelPill) {
                MainSessionPill(mainSessionPill, onClick = { isModelExpanded = !isModelExpanded })
            }
        },
        field = field,
    ) { padding ->
        val isThreadEmpty = app.thread.timeline.lines.isEmpty()
        if (isInterviewing && isThreadEmpty) return@PageFrame ScrollingColumn(padding) { Interview(later = app.setup::finishInterview) }
        val showInterviewBelow = isInterviewing && !isThreadEmpty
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

        val sides = LocalLayoutDirection.current
        // The thread keeps its place in the column, so the line coming or going never loses where he reads.
        Box(Modifier.fillMaxSize()) {
            Column {
                shown?.let { line ->
                    SetupLineRow(line, Modifier.padding(top = padding.calculateTopPadding())) {
                        when (line) {
                            is SetupLine.Problem -> when (val fix = SetupFix.of(line.request)) {
                                is SetupFix.Page -> app.openSettings(SettingsOpening(listOf(fix.path)))
                                SetupFix.Backup -> app.pages.open(BackupPage)
                                SetupFix.Card, null -> app.pages.open(CardPage(line.request.ref))
                            }
                            is SetupLine.Several -> app.pages.open(SettingsPage)
                            is SetupLine.Fixed -> {}
                        }
                    }
                }
                val threadPadding = if (shown == null && !showInterviewBelow) padding
                else PaddingValues(
                    padding.calculateStartPadding(sides),
                    if (shown == null) padding.calculateTopPadding() else 0.dp,
                    padding.calculateEndPadding(sides),
                    if (showInterviewBelow) 0.dp else padding.calculateBottomPadding(),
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
            if (showModelPill) {
                MainSessionDetails(
                    mainSessionPill,
                    isExpanded = isModelExpanded,
                    modifier = Modifier.align(Alignment.TopCenter).padding(top = padding.calculateTopPadding()),
                )
            }
        }
    }
}

/** The one line at the top of the thread while something Life needs is broken: one opens its fix directly, several open
 * Settings, and once fixed it shows a tick for two seconds before going. */
@Composable
private fun SetupLineRow(line: SetupLine, modifier: Modifier, onClick: () -> Unit) {
    val brand = Brand.current
    val isFixed = line is SetupLine.Fixed
    Row(
        modifier.fillMaxWidth()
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
