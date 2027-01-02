package com.ericedouard.life.onboarding

import android.Manifest
import android.app.Application
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.health.HealthAvailability
import com.ericedouard.life.health.HealthConnectReader
import com.ericedouard.life.pendant.ReportedPendant
import com.ericedouard.life.pendant.hasBluetoothLe
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.phone.hasCustomRecordingPrivacy
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.signin.readVaultItems
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.unlock.UnlockPage
import com.ericedouard.life.unlock.UnlockState
import kotlinx.coroutines.launch

/**
 * The phone's Day setup walk (`OnboardingFlowView.swift`), shown in place of the tabs until "Open Life":
 * intro, then each moment still to do from night to evening with `DayTrack`, ambient glow, and sequential
 * `OnboardingFlowMachine`-driven staggered transitions, then `DayFinale`.
 */
@Composable
fun SetupScreen(app: App) {
    val setup = app.setup
    val settingsModel = app.store.settingsModel
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val reduceMotion = isReducedMotion
    val pairingStatus by app.store.pairing.status.collectAsStateWithLifecycle()
    val omiUpdateStep by app.store.omiUpdater.step.collectAsStateWithLifecycle()
    val reportedPendantState by app.store.reportedPendant.state.collectAsStateWithLifecycle()
    val isUpdatingPendant = omiUpdateStep.isRunning

    val flow = remember(setup) { OnboardingFlowMachine(setup.dayStage, scope) }
    var hasSavedLogins by remember { mutableStateOf<Boolean?>(null) }
    val walk = buildWalk(app, settingsModel.view, settingsModel.integrations, reportedPendantState, hasSavedLogins)
    var previousWalk by remember { mutableStateOf(walk) }
    var isResuming by remember { mutableStateOf(false) }

    val stage = flow.stage
    val visited = setup.dayVisited
    val isFromDay = setup.isFromDay
    val canClose = setup.record.isAgain && stage == DayStage.Intro
    val activePage = (stage as? DayStage.Moment)?.page
    val activePhoneStep: SetupStep? = when (activePage) {
        SetupPage.Health -> HealthStep
        SetupPage.Notifications -> NotificationsStep
        SetupPage.Pendant -> PendantStep
        SetupPage.Place -> LocationStep
        else -> null
    }
    val undo: () -> Unit by rememberUpdatedState(activePhoneStep?.onLeave(app) ?: {})

    suspend fun reread() {
        app.store.refreshHealth()
        hasSavedLogins = app.store.savedLogins.list().isNotEmpty()
        setup.refresh()
        scope.launch { settingsModel.refresh() }
        scope.launch { settingsModel.refreshIntegrations() }
    }

    fun moveTo(target: DayStage, direction: Int, beforeEnter: (() -> Unit)? = null) {
        flow.transition(to = target, direction = direction, reduceMotion = reduceMotion) {
            beforeEnter?.invoke()
            setup.dayStage = target
        }
    }

    LaunchedEffect(pairingStatus.life) {
        if (pairingStatus.life == null) {
            flow.cancel()
            setup.resetWalk()
            flow.reset(DayStage.Intro)
            return@LaunchedEffect
        }
        // Returning from a pushed chat sign-in keeps the current Day walk state intact.
        if (setup.hasStartedDay) {
            flow.reset(setup.dayStage)
            if (reduceMotion || flow.pause(OnboardingBeat.InitialReveal)) flow.isVisible = true
            reread()
            return@LaunchedEffect
        }
        setup.hasStartedDay = true
        val saved = setup.resumePage
        if (saved == null) {
            setup.dayStage = DayStage.Intro
            flow.reset(DayStage.Intro)
            if (reduceMotion || flow.pause(OnboardingBeat.InitialReveal)) flow.isVisible = true
            reread()
            return@LaunchedEffect
        }
        isResuming = true
        reread()
        val currentWalk = buildWalk(app, settingsModel.view, settingsModel.integrations, app.store.reportedPendant.state.value, hasSavedLogins)
        val resumed = currentWalk.resume(saved, setup.laterSetupPages)
        val landed: DayStage = if (resumed != null) {
            visited.clear()
            visited += resumed
            setup.stands(resumed)
            DayStage.Moment(resumed)
        } else {
            DayStage.Finale
        }
        setup.dayStage = landed
        flow.reset(landed)
        isResuming = false
        if (reduceMotion || flow.pause(OnboardingBeat.InitialReveal)) flow.isVisible = true
    }

    LaunchedEffect(walk) {
        val notificationsLit = walk.lights(SetupPage.Notifications, since = previousWalk)
        val celebrated = walk.phoneDayPages.any { walk.lights(it, since = previousWalk) }
        if (celebrated) haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        if (notificationsLit) app.store.scope.launch {
            showFirstNotification(
                currentPairingId = { app.store.pairing.load()?.pairingId },
                isTokenSentToCurrent = app.store.pushToken::isSentToCurrent,
                api = app.store::api,
                isReachable = { app.thread.outOfReachSince == null },
            )
        }
        previousWalk = walk
    }

    // A late voice or pendant fact can make one more phone question available.
    val next = walk.next(visited.lastOrNull(), setup.laterSetupPages)
    LaunchedEffect(stage, next, isFromDay) {
        if (stage == DayStage.Finale && !isFromDay) {
            if (next != null) {
                flow.whenSettled {
                    moveTo(DayStage.Moment(next), direction = 1) {
                        visited += next
                        setup.stands(next)
                    }
                }
            }
        }
    }

    LifecycleResumeEffect(app) {
        val job = scope.launch { reread() }
        onPauseOrDispose { job.cancel() }
    }

    DisposableEffect(setup) {
        onDispose {
            flow.cancel()
            if (!setup.isShowing) undo()
        }
    }

    fun stageAfter(from: SetupPage?): DayStage {
        val next = walk.next(from, setup.laterSetupPages) ?: return DayStage.Finale
        visited += next
        setup.stands(next)
        return DayStage.Moment(next)
    }

    fun advance(from: SetupPage?) {
        flow.whenSettled {
            val target = stageAfter(from)
            moveTo(target, direction = 1)
        }
    }

    fun leave(page: SetupPage, how: DayLeave) {
        flow.whenSettled {
            undo()
            if (how == DayLeave.Later) setup.leavePage(page)
            if (setup.isFromDay) {
                moveTo(DayStage.Finale, direction = 1) { setup.isFromDay = false }
            } else {
                val target = stageAfter(page)
                moveTo(target, direction = 1)
            }
        }
    }

    val canGoBack = !isUpdatingPendant && when {
        stage is DayStage.Moment && isFromDay -> true
        stage is DayStage.Moment && visited.size > 1 -> true
        canClose -> true
        else -> false
    }

    val goBack = {
        flow.whenSettled {
            undo()
            when {
                stage is DayStage.Moment && setup.isFromDay -> {
                    moveTo(DayStage.Finale, direction = -1) { setup.isFromDay = false }
                }
                stage is DayStage.Moment && visited.size > 1 -> {
                    visited.removeAt(visited.lastIndex)
                    val target = visited.last()
                    setup.stands(target)
                    moveTo(DayStage.Moment(target), direction = -1)
                }
                canClose -> setup.close()
            }
        }
    }

    // Phone permission steps already render their own exit control in the page body; an active Omi update has none.
    val canLeaveLater = activePage != null &&
        !isUpdatingPendant &&
        activePage !in setOf(SetupPage.Health, SetupPage.Notifications, SetupPage.Place, SetupPage.RecordingPrivacy, SetupPage.Logins, SetupPage.Unlock) &&
        walk.standing(activePage) != SetupWalk.Standing.Lit

    BackHandler(canGoBack, goBack)

    Box(Modifier.fillMaxSize().background(brand.page)) {
        OnboardingAmbientGlow()
        if (isResuming) {
            BreathingLifeGlyph()
        } else {
            Scaffold(
                topBar = {
                    Column {
                        CenterAlignedTopAppBar(
                            title = {
                                AnimatedVisibility(
                                    visible = activePage != null && !isFromDay,
                                    enter = fadeIn(),
                                    exit = fadeOut(),
                                ) {
                                    if (activePage != null) DayTrack(activePage, walk.phoneDayPages)
                                }
                            },
                            navigationIcon = {
                                if (canGoBack) {
                                    IconButton(goBack, enabled = !flow.isTransitioning) {
                                        Icon(painterResource(R.drawable.ic_back), contentDescription = "Back")
                                    }
                                }
                            },
                            actions = {
                                if (activePage != null && canLeaveLater) {
                                    Box(
                                        Modifier
                                            .heightIn(min = 48.dp)
                                            .clickable(enabled = !flow.isTransitioning, role = Role.Button) {
                                                leave(activePage, DayLeave.Later)
                                            }
                                            .padding(horizontal = 16.dp),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        BasicText("Later", style = small(brand.muted))
                                    }
                                }
                            },
                            colors = TopAppBarDefaults.topAppBarColors(
                                containerColor = Color.Transparent,
                                scrolledContainerColor = Color.Transparent,
                            ),
                        )
                    }
                },
                containerColor = Color.Transparent,
                contentWindowInsets = WindowInsets.safeDrawing,
            ) { padding ->
                CompositionLocalProvider(
                    LocalDayPresence provides DayPresence(isShown = flow.isVisible, direction = flow.direction),
                ) {
                    Box(Modifier.padding(padding)) {
                        ScrollingColumn(PaddingValues(0.dp)) {
                            key(stage) {
                                when (val current = stage) {
                                    DayStage.Intro -> DayIntro { advance(null) }
                                    is DayStage.Moment -> {
                                        val page = current.page
                                        val isLit = walk.standing(page) == SetupWalk.Standing.Lit
                                        val onLeave: (DayLeave) -> Unit = { leave(page, it) }
                                        when (page) {
                                            SetupPage.Health -> PhoneStepInDay(
                                                app = app,
                                                step = HealthStep,
                                                isLit = isLit,
                                                leave = onLeave,
                                                picture = { SleepPicture() },
                                            )
                                            SetupPage.Notifications -> NotificationsInDay(app, isLit, onLeave)
                                            SetupPage.Place -> {
                                                val refusalRevision by app.store.refusals.revision.collectAsStateWithLifecycle()
                                                val isRefused = remember(refusalRevision, isLit) {
                                                    !LocationStep.isDone(app) &&
                                                        app.store.refusals.wasRefused(Manifest.permission.ACCESS_FINE_LOCATION)
                                                }
                                                PhoneStepInDay(
                                                    app = app,
                                                    step = LocationStep,
                                                    isLit = isLit,
                                                    leave = onLeave,
                                                    picture = {
                                                        MapPicture(
                                                            isOn = !isRefused,
                                                            modifier = Modifier.alpha(if (isRefused) 0.55f else 1f),
                                                        )
                                                    },
                                                )
                                            }
                                            SetupPage.Pendant -> DayPendantPage(app, isLit, onLeave)
                                            SetupPage.Voice -> VoicePage(app, walk, isLit, onLeave)
                                            SetupPage.RecordingPrivacy -> RecordingPrivacyOnboardingPage(app, onLeave)
                                            SetupPage.Logins -> DayLoginsPage(
                                                savedLogins = app.store.savedLogins,
                                                isLit = isLit,
                                                onImported = {
                                                    scope.launch {
                                                        hasSavedLogins = app.store.savedLogins.list().isNotEmpty()
                                                    }
                                                },
                                                hasComputerCopies = {
                                                    app.store.api()?.readVaultItems()?.records?.isNotEmpty() == true
                                                },
                                                sync = { app.openSettings(SettingsOpening(listOf(SettingsPath.Vault, SettingsPath.VaultPart(com.ericedouard.life.settings.VaultSection.Sync)))) },
                                                leave = onLeave,
                                            )
                                            SetupPage.Unlock -> DayUnlockPage(
                                                isLit = isLit,
                                                onSetUp = { app.pages.open(UnlockPage) },
                                                leave = onLeave,
                                            )
                                            else -> Unit
                                        }
                                    }
                                    DayStage.Finale -> DayFinale(
                                        api = app.store::api,
                                        walk = walk,
                                        hasPlayed = setup.hasPlayedDay,
                                        isAgain = setup.record.isAgain,
                                        onRetry = { scope.launch { reread() } },
                                        onPlayed = { setup.hasPlayedDay = true },
                                        onSetUp = { page ->
                                            flow.whenSettled {
                                                moveTo(DayStage.Moment(page), direction = 1) {
                                                    setup.isFromDay = true
                                                }
                                            }
                                        },
                                        onFinish = {
                                            setup.completeFlow()
                                            app.finishSetup()
                                        },
                                        pairedKind = app.store.pendant.kind,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun NotificationsInDay(app: App, isLit: Boolean, onLeave: (DayLeave) -> Unit) {
    val refusalRevision by app.store.refusals.revision.collectAsStateWithLifecycle()
    val isRefused = remember(refusalRevision, isLit) {
        !NotificationsStep.isDone(app) &&
            app.store.refusals.wasRefused(Manifest.permission.POST_NOTIFICATIONS)
    }
    var retry by rememberSaveable(refusalRevision) { mutableStateOf(false) }
    if (isRefused && !retry) {
        DayPage(
            heading = "No alerts for now",
            lead = "You’ll see what’s new when you open Life.",
            picture = { DayLockPicture(isOn = false, modifier = Modifier.alpha(0.55f)) },
            foot = {
                Pill("Go on", primary = true, Modifier.fillMaxWidth()) { onLeave(DayLeave.Later) }
                Pill("Change my mind", primary = false, Modifier.fillMaxWidth()) { retry = true }
            },
        )
    } else {
        PhoneStepInDay(
            app = app,
            step = NotificationsStep,
            isLit = isLit,
            leave = onLeave,
            picture = { DayLockPicture(isOn = true) },
        )
    }
}

@Composable
private fun PhoneStepInDay(
    app: App,
    step: SetupStep,
    isLit: Boolean,
    leave: (DayLeave) -> Unit,
    picture: (@Composable () -> Unit)? = null,
) {
    val isDone = isLit || app.setup.has(step)
    val leaveLater = { leave(DayLeave.Later) }
    DayPage(
        heading = step.title,
        lead = step.lead,
        picture = picture,
        middle = {
            if (!isDone) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    step.Content(app, leaveLater)
                }
            }
        },
        foot = {
            if (isDone) {
                Pill("Next", primary = true, Modifier.fillMaxWidth()) { leave(DayLeave.Next) }
            } else {
                Pill(step.notNow, primary = false, Modifier.fillMaxWidth(), onClick = leaveLater)
            }
        },
    )
}

/** Builds the live `SetupWalk` from computer reads and observable `Setup.has(...)` facts. */
private fun buildWalk(
    app: App,
    view: SettingsView?,
    integrations: List<Integration>?,
    reportedState: com.ericedouard.life.pendant.ReportedPendantState = app.store.reportedPendant.state.value,
    hasSavedLogins: Boolean? = null,
): SetupWalk {
    val steps = view?.setupSteps
    val list = when {
        view == null -> SetupWalk.StepList.Unread
        steps == null -> SetupWalk.StepList.Older
        else -> SetupWalk.StepList.Steps(steps)
    }
    // Unconditionally observe all phone steps so permission grants and pendant pairing trigger recomposition.
    val hasNotifications = app.setup.has(NotificationsStep)
    val hasPendant = app.setup.has(PendantStep)
    val hasPendantElsewhere = reportedState.place(
        isConnectedHere = app.store.pendant.status.value.link.isConnectedHere,
        hasKnownPendant = app.store.pendant.chosen.value != null,
    ) is ReportedPendant.Place.Elsewhere
    val hasLocationStep = app.setup.has(LocationStep)
    val hasHealthStep = app.setup.has(HealthStep)
    val application = app.getApplication<Application>()
    val healthAvailability = HealthConnectReader.availability(application)
    // Interview runs in the thread once setup finishes.
    // Omit Health when unavailable on this device; omit logins until the device store has been read.
    val phone = buildMap {
        put("notifications", hasNotifications)
        if (healthAvailability != HealthAvailability.Unavailable) {
            put("health", hasHealthStep)
        }
        put("location", hasLocationStep)
        if (hasSavedLogins != null) {
            put("logins", hasSavedLogins)
        }
        // Only where he uses Unlock: its switch off, or unread, asks nothing.
        when (app.store.unlockStore.state(view)) {
            is UnlockState.Ready -> put("unlock", true)
            is UnlockState.NoPassword -> put("unlock", false)
            else -> {}
        }
    }
    return SetupWalk(
        list = list,
        integrations = integrations,
        phone = phone,
        hasPendantHere = hasPendant,
        hasPendantElsewhere = hasPendantElsewhere,
        hasNoPendant = app.setup.record.hasNoPendant || !application.hasBluetoothLe(),
        myConversationsNeeds = view?.myConversationsNeeds,
        hasCustomRecordingPrivacy = hasCustomRecordingPrivacy(view),
        hasAnsweredRecordingPrivacy = app.setup.recordingPrivacyAnswer != null,
    )
}
