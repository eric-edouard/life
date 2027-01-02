package com.ericedouard.life.signin

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.connector.CodeSaves
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.AskForChange
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.settings.inset
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.signin.VaultSync.Action
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import java.time.YearMonth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal enum class SyncStep(val order: Int, val showsPicture: Boolean) {
    Start(0, true),
    Stopped(0, true),
    SaveKey(1, false),
    TypeKey(2, true),
    OpenRemembered(1, true),
    OpenKey(2, true),
    LostKey(3, true),
    Review(4, true),
    RecoveryKey(5, true),
    ChangeKey(6, false),
    EraseKey(6, false),
    Pending(7, false),
}

/** Once a write is no longer pending, its page no longer has keys to render. */
internal fun afterPendingFailure(hasReview: Boolean, isFull: Boolean): SyncStep =
    if (hasReview && isFull) SyncStep.Review else SyncStep.Start

private enum class SyncStoppedReason { FirstSetup, ChangeOrErase }

private enum class PendingMode { Checking, Retryable, NeedsReload }

private data class SyncConfirmAction(
    val title: String,
    val message: String,
    val actionLabel: String,
    val action: Action,
    val row: VaultRow,
)

/** Guided one-step-at-a-time Vault Sync page (§5.7a–i). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VaultSyncPage(app: App) {
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val haptics = LocalHapticFeedback.current
    val retention = app.store.vaultKeyRetention
    val summary = app.store.vaultSummary
    val reducedMotion = isReducedMotion

    var step by remember { mutableStateOf(SyncStep.Start) }
    var stoppedReason by remember { mutableStateOf<SyncStoppedReason?>(null) }
    var job by remember { mutableStateOf<Job?>(null) }
    var busyLabel by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var api by remember { mutableStateOf<LifeAPI?>(null) }
    var remoteAtStart by remember { mutableStateOf<CodeSaves?>(null) }
    var generated by remember { mutableStateOf<String?>(null) }
    var input by remember { mutableStateOf(TextFieldState()) }
    var wantRemember by remember { mutableStateOf(true) }
    var sync by remember { mutableStateOf<VaultSync?>(null) }
    var comparison by remember { mutableStateOf<VaultSync.Comparison?>(null) }
    var pending by remember { mutableStateOf<VaultSync.PendingWrite?>(null) }
    var pendingMode by remember { mutableStateOf(PendingMode.Checking) }
    var isRemembered by remember { mutableStateOf(false) }

    // Review presentation state: rows stay in place after action until Compare again (§5.7e).
    var sameUnfolded by remember { mutableStateOf(false) }
    var rowResults by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var confirmAction by remember { mutableStateOf<SyncConfirmAction?>(null) }
    var confirmLeavePending by remember { mutableStateOf(false) }

    // Key change state
    var rotatingKey by remember { mutableStateOf<String?>(null) }
    var rotatingInput by remember { mutableStateOf(TextFieldState()) }

    // Destructive erase state
    var eraseConfirmOpen by remember { mutableStateOf(false) }
    var resetExpected by remember { mutableStateOf<CodeSaves?>(null) }
    var resetKey by remember { mutableStateOf<String?>(null) }
    var resetInput by remember { mutableStateOf(TextFieldState()) }

    OutOfRecents()
    OutOfPasswordManager(listOf(input, rotatingInput, resetInput))

    fun lock(reasonOnLeave: SyncStoppedReason? = null) {
        job?.cancel()
        job = null
        busyLabel = null
        api = null
        remoteAtStart = null
        generated = null
        input = TextFieldState()
        sync?.clearPending()
        sync = null
        comparison = null
        pending = null
        pendingMode = PendingMode.Checking
        isRemembered = false
        sameUnfolded = false
        rowResults = emptyMap()
        confirmAction = null
        confirmLeavePending = false
        rotatingKey = null
        rotatingInput = TextFieldState()
        eraseConfirmOpen = false
        resetExpected = null
        resetKey = null
        resetInput = TextFieldState()
        problem = null
        notice = null
        stoppedReason = reasonOnLeave
        step = if (reasonOnLeave != null) SyncStep.Stopped else SyncStep.Start
    }

    // Security invariant (§5.7): set non-secret stoppedReason right before lock() on ON_STOP — NEVER ON_PAUSE.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
        val reason = when {
            step == SyncStep.SaveKey || step == SyncStep.TypeKey -> SyncStoppedReason.FirstSetup
            (step == SyncStep.ChangeKey || step == SyncStep.EraseKey) && pending == null -> SyncStoppedReason.ChangeOrErase
            else -> null
        }
        lock(reason)
    }
    val pairingStatus by app.store.pairing.status.collectAsStateWithLifecycle()
    val currentPairingId = remember(pairingStatus) { app.store.pairing.load()?.pairingId }
    LaunchedEffect(currentPairingId) {
        if (api != null && api?.pairingId != currentPairingId) lock()
    }

    BackHandler(enabled = pending != null) { confirmLeavePending = true }

    fun pairedGuard(client: LifeAPI): () -> Boolean = {
        if (!lifecycle.currentStateFlow.value.isAtLeast(Lifecycle.State.STARTED)) throw CancellationException()
        app.store.pairing.load()?.pairingId == client.pairingId
    }

    fun recordComparisonSummary(next: VaultSync.Comparison) {
        val decisions = next.rows.count { !it.synced && !it.isNew && !it.unavailable && !it.duplicate } +
            next.rows.filter { it.duplicate }.map { it.item.identity }.distinct().size
        val copies = next.rows.count { it.isNew }
        summary.recordCompared(toDecide = decisions, toCopy = copies)
    }

    fun runStep(label: String, preserveComparisonOnFull: Boolean = false, block: suspend () -> Unit) {
        if (job != null) return
        problem = null
        notice = null
        busyLabel = label
        job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val activePending = sync?.pending
                pending = activePending
                val isFull = isDefiniteFullRefusal(e)
                if (activePending != null) {
                    pendingMode = PendingMode.Checking
                    step = SyncStep.Pending
                } else if (step == SyncStep.Pending) {
                    step = afterPendingFailure(comparison != null && sync != null, isFull)
                } else if (!isFull && !preserveComparisonOnFull && step == SyncStep.Review) {
                    // Keep comparison when error is non-fatal on Review; only clear on hard auth/session loss.
                    if (e is LifeError && (e == LifeError.UnknownPhone || e == LifeError.NotPaired || (e as? LifeError.Failed)?.status in setOf(401, 403))) {
                        lock()
                    }
                }
                problem = syncErrorMessage(e)
            } finally {
                if (job == coroutineContext[Job]) {
                    job = null
                    busyLabel = null
                }
            }
        }
        job?.start()
    }

    fun startCompare() {
        stoppedReason = null
        runStep("Comparing") {
            val paired = app.store.api() ?: throw VaultProblem("Connect to your paired computer and try again.")
            val remote = paired.readVaultItems()
            if (app.store.api()?.pairingId != paired.pairingId) {
                throw VaultProblem("Connect to your paired computer and try again.")
            }
            api = paired
            remoteAtStart = remote
            if (remote == null) {
                val outcome = app.store.ownerPrompt.check("Compare your Vault with your computer")
                if (outcome is Outcome.NotPassed) {
                    if (outcome == Outcome.NotPassed.cancelled) return@runStep
                    throw VaultProblem("Unlock your phone to sync. Try again.")
                }
                generated = VaultItemsKey.generate()
                input = TextFieldState()
                step = SyncStep.SaveKey
            } else if (retention.hasRemembered(paired.pairingId, remote.vault)) {
                step = SyncStep.OpenRemembered
            } else {
                input = TextFieldState()
                step = SyncStep.OpenKey
            }
        }
    }

    fun openWithKey(recovery: VaultItemsKey, enrolling: Boolean, rememberAfter: Boolean, client: LifeAPI) {
        runStep("Comparing") {
            val opened = VaultSync(
                app.store.savedLogins,
                recovery,
                enrolling,
                pairedGuard(client),
                client::readVaultItems,
                client::replaceVaultItems,
            )
            val next = opened.compare()
            sync = opened
            comparison = next
            generated = null
            rowResults = emptyMap()
            sameUnfolded = false
            isRemembered = retention.hasRemembered(client.pairingId, recovery.vault)
            if (rememberAfter && !isRemembered) {
                when (retention.remember(client.pairingId, recovery.vault, recovery.text)) {
                    VaultKeyRetention.Save.Saved -> isRemembered = true
                    else -> Unit
                }
            }
            recordComparisonSummary(next)
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            step = SyncStep.Review
        }
    }

    fun act(action: Action, row: VaultRow?, resultText: String? = null) {
        val shown = comparison ?: return
        val session = sync ?: return
        if (pending != null) return
        val label = when (action) {
            Action.SyncNew -> "Copying"
            Action.Upload, Action.Import -> "Copying"
            Action.Delete -> "Deleting"
        }
        runStep(label, preserveComparisonOnFull = true) {
            val newIds = if (action == Action.SyncNew) shown.rows.filter { it.isNew }.map(::syncRowKey) else emptyList()
            val next = session.apply(shown, action, row)
            if (action == Action.SyncNew && newIds.isNotEmpty()) {
                // Stagger "Copied" confirmation 40 ms apart, 200 ms max (§6).
                val delayEach = if (reducedMotion || newIds.size <= 1) 0L else minOf(40L, 200L / newIds.size)
                for (id in newIds) {
                    rowResults = rowResults + (id to "Copied")
                    if (delayEach > 0L) delay(delayEach)
                }
            } else if (row != null && resultText != null) {
                rowResults = rowResults + (syncRowKey(row) to resultText)
            }
            comparison = next
            recordComparisonSummary(next)
            summary.refreshLocal()
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        }
    }

    val isBusy = job != null
    val shown = comparison
    val session = sync
    val allSame = step == SyncStep.Review && shown != null &&
        shown.rows.none { !it.synced && !it.unavailable }
    val lineProgress = when {
        isBusy -> 0.5f
        step == SyncStep.Review && allSame -> 1f
        step == SyncStep.Review || step == SyncStep.RecoveryKey -> 0.5f
        else -> 0f
    }
    val slidePx = with(LocalDensity.current) { 24.dp.roundToPx() }

    PageFrame(
        app = app,
        title = "Sync",
        field = { AskForChange(app, SettingsAsk.of(SettingsArea.Security)) },
        onBack = {
            if (pending != null) confirmLeavePending = true else app.pages.back()
        },
    ) { padding ->
        SettingsColumn(padding) {
            Said("Copies for your other devices, locked with a key only you have.", isLarge = true)
            if (step.showsPicture && !isLargeText) {
                VaultDevicePicture(
                    progress = lineProgress,
                    isSame = allSame,
                    modifier = Modifier.testTag("vault.sync.picture"),
                )
            }

            AnimatedContent(
                targetState = step,
                transitionSpec = {
                    if (reducedMotion) {
                        fadeIn(tween(200)) togetherWith fadeOut(tween(150))
                    } else {
                        val forward = targetState.order >= initialState.order
                        val offset = if (forward) slidePx else -slidePx
                        (slideInHorizontally(tween(300, delayMillis = 80)) { offset } + fadeIn(tween(300, delayMillis = 80))) togetherWith
                            (slideOutHorizontally(tween(180)) { -offset / 2 } + fadeOut(tween(180)))
                    }
                },
                label = "vaultSyncStep",
            ) { currentStep ->
                Column(Modifier.fillMaxWidth()) {
                    when (currentStep) {
                        SyncStep.Start -> {
                            Said("Life compares this phone with the locked copies on your computer. You choose what to copy.")
                            Spacer(Modifier.height(10.dp))
                            Pill(
                                text = if (isBusy) busyLabel ?: "Comparing" else "Compare",
                                primary = true,
                                modifier = Modifier.fillMaxWidth().inset.testTag("vault.sync"),
                                isBusy = isBusy,
                                onClick = ::startCompare,
                            )
                            VaultStatusLine(
                                text = problem ?: "Your computer password, 1Password token and signed-in sites never sync.",
                                isProblem = problem != null,
                            )
                        }

                        SyncStep.Stopped -> {
                            val isFirst = stoppedReason != SyncStoppedReason.ChangeOrErase
                            SyncHeading(if (isFirst) "Setup stopped" else "Nothing changed")
                            Said(
                                if (isFirst) {
                                    "Setup stopped when you left Life. The key you saw won’t work. Start again to get a new one."
                                } else {
                                    "Your current key still works. The new key you saw won’t."
                                },
                            )
                            Spacer(Modifier.height(10.dp))
                            Pill(
                                text = if (isFirst) "Start again" else "Compare again",
                                primary = true,
                                modifier = Modifier.fillMaxWidth().inset,
                                isBusy = isBusy,
                                onClick = ::startCompare,
                            )
                            VaultStatusLine(problem, isProblem = problem != null)
                        }

                        SyncStep.SaveKey -> {
                            val keyText = generated.orEmpty()
                            SyncHeading("Save your recovery key")
                            Said("It opens the copies on your other devices. Life can’t show it again or reset it for you.")
                            RecoveryKeyPlate(title = "Vault recovery key", keyText = keyText)
                            Said("Write it down before you leave Life. Leaving stops setup, and this key won’t work.", isEmphasized = true)
                            Spacer(Modifier.height(10.dp))
                            Pill(
                                text = "I saved it",
                                primary = true,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                            ) {
                                problem = null
                                input = TextFieldState()
                                step = SyncStep.TypeKey
                            }
                            Pill(
                                text = "Cancel",
                                primary = false,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                            ) { lock() }
                        }

                        SyncStep.TypeKey -> {
                            val expectedKey = generated.orEmpty()
                            val client = api
                            SyncHeading("Type your recovery key")
                            Said("This makes sure you can read what you saved.")
                            SecureTextField(
                                state = input,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 6.dp),
                                label = { Text("Recovery key") },
                                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                                shape = RoundedCornerShape(Brand.panel),
                                colors = fieldColors(),
                            )
                            SwitchRow(
                                title = "Remember on this phone",
                                detail = "Opens with screen lock. It is forgotten if your screen lock changes.",
                                isOn = wantRemember,
                            ) { wantRemember = it }
                            Spacer(Modifier.height(8.dp))
                            Pill(
                                text = if (isBusy) busyLabel ?: "Comparing" else "Continue",
                                primary = true,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                enabled = !isBusy && input.text.isNotBlank(),
                                isBusy = isBusy,
                            ) {
                                if (client == null) return@Pill
                                val typed = input.text.toString()
                                if (VaultItemsKey.normalize(typed) != VaultItemsKey.normalize(expectedKey)) {
                                    problem = "That key doesn’t match. Check every character and try again."
                                    return@Pill
                                }
                                val parsed = try {
                                    VaultItemsKey.parse(typed)
                                } catch (e: VaultProblem) {
                                    problem = e.words
                                    return@Pill
                                }
                                input = TextFieldState()
                                openWithKey(parsed, enrolling = true, rememberAfter = wantRemember, client = client)
                            }
                            Pill(
                                text = "Show the key again",
                                primary = false,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                enabled = !isBusy,
                            ) {
                                problem = null
                                input = TextFieldState()
                                step = SyncStep.SaveKey
                            }
                            VaultStatusLine(problem, isProblem = problem != null)
                        }

                        SyncStep.OpenRemembered -> {
                            val client = api
                            val remote = remoteAtStart
                            SyncHeading("Open your copies")
                            Said("This phone remembers your Vault recovery key.")
                            Spacer(Modifier.height(10.dp))
                            Pill(
                                text = if (isBusy) busyLabel ?: "Opening" else "Open with screen lock",
                                primary = true,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).testTag("vault.sync.unlockRemembered"),
                                isBusy = isBusy,
                            ) {
                                if (client == null || remote == null) return@Pill
                                runStep("Opening") {
                                    when (val remembered = retention.read(client.pairingId, remote.vault)) {
                                        is VaultKeyRetention.Read.Found -> {
                                            val recovery = VaultItemsKey.parse(remembered.keyText)
                                            val opened = VaultSync(
                                                app.store.savedLogins,
                                                recovery,
                                                false,
                                                pairedGuard(client),
                                                client::readVaultItems,
                                                client::replaceVaultItems,
                                            )
                                            val next = opened.compare()
                                            sync = opened
                                            comparison = next
                                            isRemembered = true
                                            rowResults = emptyMap()
                                            sameUnfolded = false
                                            recordComparisonSummary(next)
                                            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                            step = SyncStep.Review
                                        }
                                        is VaultKeyRetention.Read.NotPassed -> {
                                            if (remembered.why != Outcome.NotPassed.cancelled.why) {
                                                throw VaultProblem("Unlock your phone to sync. Try again.")
                                            }
                                        }
                                        is VaultKeyRetention.Read.Invalidated -> {
                                            input = TextFieldState()
                                            step = SyncStep.OpenKey
                                            throw VaultProblem("Screen lock changed, so the remembered key was removed. Type your recovery key.")
                                        }
                                        is VaultKeyRetention.Read.Failed, VaultKeyRetention.Read.Missing -> {
                                            input = TextFieldState()
                                            step = SyncStep.OpenKey
                                        }
                                    }
                                }
                            }
                            Pill(
                                text = "Type the key instead",
                                primary = false,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                enabled = !isBusy,
                            ) {
                                problem = null
                                input = TextFieldState()
                                step = SyncStep.OpenKey
                            }
                            VaultStatusLine(problem, isProblem = problem != null)
                        }

                        SyncStep.OpenKey -> {
                            val client = api
                            SyncHeading("Open your copies")
                            Said("Type your Vault recovery key. You saved it when you set up Sync.")
                            SecureTextField(
                                state = input,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 6.dp),
                                label = { Text("Recovery key") },
                                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                                shape = RoundedCornerShape(Brand.panel),
                                colors = fieldColors(),
                            )
                            SwitchRow(
                                title = "Remember on this phone",
                                detail = "Opens with screen lock. It is forgotten if your screen lock changes.",
                                isOn = wantRemember,
                            ) { wantRemember = it }
                            Spacer(Modifier.height(8.dp))
                            Pill(
                                text = if (isBusy) busyLabel ?: "Opening" else "Open",
                                primary = true,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                enabled = !isBusy && input.text.isNotBlank(),
                                isBusy = isBusy,
                            ) {
                                if (client == null) return@Pill
                                val typed = input.text.toString()
                                val parsed = try {
                                    VaultItemsKey.parse(typed)
                                } catch (e: VaultProblem) {
                                    problem = "${e.words} If it came from Codes and passwords, it opens those, not these."
                                    return@Pill
                                }
                                input = TextFieldState()
                                openWithKey(parsed, enrolling = false, rememberAfter = wantRemember, client = client)
                            }
                            Pill(
                                text = "I lost the key",
                                primary = false,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                enabled = !isBusy,
                            ) {
                                problem = null
                                step = SyncStep.LostKey
                            }
                            VaultStatusLine(problem, isProblem = problem != null)
                        }

                        SyncStep.LostKey -> {
                            SyncHeading("If the key is lost")
                            Said("Another device that remembers it can change it in Sync. If none does, you can erase the copies on your computer and start again. What’s saved on your devices stays.")
                            Spacer(Modifier.height(10.dp))
                            Pill(
                                text = "Back to typing it",
                                primary = true,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                            ) {
                                problem = null
                                step = SyncStep.OpenKey
                            }
                            if (remoteAtStart != null || shown?.remote != null) {
                                Pill(
                                    text = "Erase computer copies",
                                    primary = false,
                                    modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).testTag("vault.sync.reset"),
                                ) {
                                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    eraseConfirmOpen = true
                                }
                            }
                            VaultStatusLine(problem, isProblem = problem != null)
                        }

                        SyncStep.Review -> {
                            if (shown != null && session != null) {
                                SyncReviewBody(
                                    comparison = shown,
                                    session = session,
                                    needsConsolidation = app.store.savedLogins.needsConsolidation(shown.local),
                                    isRemembered = isRemembered,
                                    isBusy = isBusy,
                                    busyLabel = busyLabel,
                                    problem = problem,
                                    notice = notice,
                                    rowResults = rowResults,
                                    sameUnfolded = sameUnfolded,
                                    onToggleSame = { sameUnfolded = !sameUnfolded },
                                    onCopyAll = { act(Action.SyncNew, null) },
                                    onCopyOne = { row ->
                                        act(if (row.phone != null) Action.Upload else Action.Import, row, "Copied")
                                    },
                                    onRequestConfirm = { confirm ->
                                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                        confirmAction = confirm
                                    },
                                    onCombine = {
                                        runStep("Combining", preserveComparisonOnFull = true) {
                                            try {
                                                app.store.savedLogins.consolidateForSync(shown.local)
                                                val fresh = session.compare()
                                                comparison = fresh
                                                recordComparisonSummary(fresh)
                                                notice = "Combined."
                                                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (_: Exception) {
                                                throw VaultProblem("Couldn’t combine them. Nothing was changed.")
                                            }
                                        }
                                    },
                                    onOpenRecoveryKey = {
                                        problem = null
                                        notice = null
                                        step = SyncStep.RecoveryKey
                                    },
                                    onCompareAgain = {
                                        runStep("Comparing") {
                                            val fresh = session.compare(shown)
                                            comparison = fresh
                                            rowResults = emptyMap()
                                            recordComparisonSummary(fresh)
                                        }
                                    },
                                )
                            }
                        }

                        SyncStep.RecoveryKey -> {
                            val client = api
                            if (session != null && client != null) {
                                SyncHeading("Recovery key")
                                SwitchRow(
                                    title = "Remember on this phone",
                                    detail = "Opens with screen lock. It is forgotten if your screen lock changes.",
                                    isOn = isRemembered,
                                    isEnabled = !isBusy,
                                ) { wantOn ->
                                    if (!wantOn) {
                                        retention.forget()
                                        isRemembered = false
                                        problem = null
                                    } else {
                                        runStep("Saving") {
                                            when (val savedRes = retention.remember(client.pairingId, session.activeKey.vault, session.activeKey.text)) {
                                                VaultKeyRetention.Save.Saved -> {
                                                    isRemembered = true
                                                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                                }
                                                is VaultKeyRetention.Save.NotPassed -> {
                                                    if (savedRes.why != Outcome.NotPassed.cancelled.why) {
                                                        throw VaultProblem("Unlock your phone to sync. Try again.")
                                                    }
                                                }
                                                is VaultKeyRetention.Save.Failed -> throw VaultProblem(savedRes.why)
                                            }
                                        }
                                    }
                                }
                                if (shown?.remote != null) {
                                    val changeDetail = buildString {
                                        append("Get a new one. Every copy on your computer is locked again with it.")
                                        if (!session.activeKey.isV2) {
                                            append(" Your key is an older kind. The new kind catches typing mistakes.")
                                        }
                                    }
                                    VaultHubRow(
                                        title = "Change recovery key",
                                        detail = changeDetail,
                                        leading = { VaultIconTile(R.drawable.ic_key) },
                                        tag = "vault.sync.rotate",
                                    ) {
                                        problem = null
                                        notice = null
                                        rotatingKey = VaultItemsKey.generate()
                                        rotatingInput = TextFieldState()
                                        step = SyncStep.ChangeKey
                                    }
                                }
                                if (shown?.remote != null || remoteAtStart != null) {
                                    VaultHubRow(
                                        title = "Erase computer copies",
                                        detail = "Start again with a new key. Nothing on your devices is deleted.",
                                        isFlagged = true,
                                        leading = { VaultIconTile(R.drawable.ic_sync, tint = Brand.current.flag) },
                                        tag = "vault.sync.reset",
                                    ) {
                                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                        eraseConfirmOpen = true
                                    }
                                }
                                Spacer(Modifier.height(12.dp))
                                Pill(
                                    text = "Back to your copies",
                                    primary = false,
                                    modifier = Modifier.fillMaxWidth().inset,
                                ) {
                                    problem = null
                                    step = SyncStep.Review
                                }
                                VaultStatusLine(problem, isProblem = problem != null)
                            }
                        }

                        SyncStep.ChangeKey -> {
                            val newKeyText = rotatingKey.orEmpty()
                            if (session != null) {
                                SyncHeading("Save your new key")
                                Said("Keep both until the change is confirmed.")
                                RecoveryKeyPlate(title = "Current key", keyText = session.activeKey.text)
                                RecoveryKeyPlate(title = "New key", keyText = newKeyText)
                                SecureTextField(
                                    state = rotatingInput,
                                    modifier = Modifier.fillMaxWidth().inset.padding(vertical = 6.dp),
                                    label = { Text("New recovery key") },
                                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                                    shape = RoundedCornerShape(Brand.panel),
                                    colors = fieldColors(),
                                )
                                Pill(
                                    text = if (isBusy) "Changing" else "Change key",
                                    primary = true,
                                    modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                    enabled = !isBusy && rotatingInput.text.isNotBlank(),
                                    isBusy = isBusy,
                                ) {
                                    val current = shown ?: return@Pill
                                    val typed = rotatingInput.text.toString()
                                    if (VaultItemsKey.normalize(typed) != VaultItemsKey.normalize(newKeyText)) {
                                        problem = "That key doesn’t match. Check every character and try again."
                                        return@Pill
                                    }
                                    runStep("Changing", preserveComparisonOnFull = true) {
                                        val nextKey = VaultItemsKey.parse(typed)
                                        rotatingInput = TextFieldState()
                                        val fresh = session.rotate(current, nextKey)
                                        if (isRemembered) {
                                            retention.forget()
                                            isRemembered = false
                                        }
                                        rotatingKey = null
                                        comparison = fresh
                                        recordComparisonSummary(fresh)
                                        notice = "Your key was changed. Use the new one on your other devices."
                                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                        step = SyncStep.Review
                                    }
                                }
                                Pill(
                                    text = "Cancel",
                                    primary = false,
                                    modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                    enabled = !isBusy,
                                ) {
                                    rotatingKey = null
                                    rotatingInput = TextFieldState()
                                    problem = null
                                    step = SyncStep.RecoveryKey
                                }
                                VaultStatusLine(problem, isProblem = problem != null)
                            }
                        }

                        SyncStep.EraseKey -> {
                            val client = api
                            val newKeyText = resetKey.orEmpty()
                            val target = resetExpected
                            SyncHeading("Save your new key")
                            Said("The old copies are erased only after you type this key.")
                            session?.activeKey?.text?.let { previous ->
                                RecoveryKeyPlate(title = "Previous key", keyText = previous)
                            }
                            RecoveryKeyPlate(title = "New key", keyText = newKeyText)
                            SecureTextField(
                                state = resetInput,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 6.dp),
                                label = { Text("New recovery key") },
                                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                                shape = RoundedCornerShape(Brand.panel),
                                colors = fieldColors(),
                            )
                            Pill(
                                text = if (isBusy) "Erasing" else "Erase and start again",
                                primary = true,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                enabled = !isBusy && resetInput.text.isNotBlank(),
                                isBusy = isBusy,
                            ) {
                                if (client == null || target == null) return@Pill
                                val typed = resetInput.text.toString()
                                if (VaultItemsKey.normalize(typed) != VaultItemsKey.normalize(newKeyText)) {
                                    problem = "That key doesn’t match. Check every character and try again."
                                    return@Pill
                                }
                                runStep("Erasing", preserveComparisonOnFull = true) {
                                    // Fresh owner check bound to the exact reviewed snapshot (§5.7h).
                                    val outcome = app.store.ownerPrompt.check("Erase the copies on your computer")
                                    if (outcome is Outcome.NotPassed) {
                                        if (outcome == Outcome.NotPassed.cancelled) return@runStep
                                        throw VaultProblem("Unlock your phone to sync. Try again.")
                                    }
                                    val nextKey = VaultItemsKey.parse(typed)
                                    resetInput = TextFieldState()
                                    val targetSync = session ?: VaultSync(
                                        app.store.savedLogins,
                                        nextKey,
                                        false,
                                        pairedGuard(client),
                                        client::readVaultItems,
                                        client::replaceVaultItems,
                                    )
                                    sync = targetSync
                                    val fresh = targetSync.resetComputer(target, nextKey)
                                    retention.forget()
                                    isRemembered = false
                                    resetExpected = null
                                    resetKey = null
                                    comparison = fresh
                                    rowResults = emptyMap()
                                    recordComparisonSummary(fresh)
                                    notice = "Erased. Your new key is ready."
                                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                    step = SyncStep.Review
                                }
                            }
                            Pill(
                                text = "Cancel",
                                primary = false,
                                modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                enabled = !isBusy,
                            ) {
                                resetExpected = null
                                resetKey = null
                                resetInput = TextFieldState()
                                problem = null
                                step = if (session != null) SyncStep.RecoveryKey else SyncStep.OpenKey
                            }
                            VaultStatusLine(problem, isProblem = problem != null)
                        }

                        SyncStep.Pending -> {
                            val activePending = pending
                            if (activePending != null && session != null) {
                                SyncHeading("Not confirmed yet")
                                Said("Your computer didn’t answer in time, so Life can’t tell if the change was saved. Keep this screen open and keep both keys.")
                                Spacer(Modifier.height(8.dp))
                                // Buttons and status FIRST, before the two key plates (§5.7i).
                                when (pendingMode) {
                                    PendingMode.Checking -> {
                                        Pill(
                                            text = if (isBusy) "Checking" else "Check",
                                            primary = true,
                                            modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).testTag("vault.sync.primary"),
                                            isBusy = isBusy,
                                        ) {
                                            runStep("Checking") {
                                                when (val res = session.resolvePending(shown)) {
                                                    is VaultSync.PendingResolution.Committed -> {
                                                        pending = null
                                                        pendingMode = PendingMode.Checking
                                                        comparison = res.comparison
                                                        if (activePending.kind != VaultSync.PendingWrite.Kind.Change) {
                                                            retention.forget()
                                                            isRemembered = false
                                                            rotatingKey = null
                                                            resetKey = null
                                                            resetExpected = null
                                                        }
                                                        recordComparisonSummary(res.comparison)
                                                        notice = when (activePending.kind) {
                                                            VaultSync.PendingWrite.Kind.Rotate -> "Your key was changed. Use the new one on your other devices."
                                                            VaultSync.PendingWrite.Kind.Reset -> "Erased. Your new key is ready."
                                                            VaultSync.PendingWrite.Kind.Change -> null
                                                        }
                                                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                                        step = SyncStep.Review
                                                    }
                                                    is VaultSync.PendingResolution.CanRetry -> {
                                                        pending = res.pending
                                                        pendingMode = PendingMode.Retryable
                                                    }
                                                    is VaultSync.PendingResolution.NeedsReload -> {
                                                        // Keep BOTH keys visible until user explicitly compares again or leaves (§5.7i).
                                                        pending = res.pending
                                                        pendingMode = PendingMode.NeedsReload
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    PendingMode.Retryable -> {
                                        Pill(
                                            text = if (isBusy) "Trying again" else "Try again",
                                            primary = true,
                                            modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).testTag("vault.sync.primary"),
                                            isBusy = isBusy,
                                        ) {
                                            runStep("Trying again") {
                                                when (val res = session.retryPending(shown)) {
                                                    is VaultSync.PendingResolution.Committed -> {
                                                        pending = null
                                                        pendingMode = PendingMode.Checking
                                                        comparison = res.comparison
                                                        if (activePending.kind != VaultSync.PendingWrite.Kind.Change) {
                                                            retention.forget()
                                                            isRemembered = false
                                                            rotatingKey = null
                                                            resetKey = null
                                                            resetExpected = null
                                                        }
                                                        recordComparisonSummary(res.comparison)
                                                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                                        step = SyncStep.Review
                                                    }
                                                    is VaultSync.PendingResolution.CanRetry -> {
                                                        pending = res.pending
                                                        pendingMode = PendingMode.Retryable
                                                    }
                                                    is VaultSync.PendingResolution.NeedsReload -> {
                                                        pending = res.pending
                                                        pendingMode = PendingMode.NeedsReload
                                                    }
                                                }
                                            }
                                        }
                                        Pill(
                                            text = "Check",
                                            primary = false,
                                            modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
                                            enabled = !isBusy,
                                        ) {
                                            pendingMode = PendingMode.Checking
                                        }
                                    }

                                    PendingMode.NeedsReload -> {
                                        Pill(
                                            text = "Compare again",
                                            primary = true,
                                            modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).testTag("vault.sync.primary"),
                                            isBusy = isBusy,
                                        ) {
                                            // User explicitly chose Compare again: now clear pending and restart comparison.
                                            lock()
                                            startCompare()
                                        }
                                    }
                                }

                                val pendingStatus = when (pendingMode) {
                                    PendingMode.Checking -> problem
                                    PendingMode.Retryable -> problem ?: "The change did not go through. You can safely try again."
                                    PendingMode.NeedsReload -> "Your computer has something else now. Keep both keys, then compare again."
                                }
                                VaultStatusLine(
                                    text = pendingStatus,
                                    isProblem = pendingMode != PendingMode.Checking || problem != null,
                                )

                                // Both keys ALWAYS stay visible in all three Pending modes (§5.7i).
                                RecoveryKeyPlate(title = "Previous key", keyText = activePending.previousKey.text)
                                RecoveryKeyPlate(title = "New key", keyText = activePending.nextKey.text)
                            }
                        }
                    }
                }
            }
        }
    }

    confirmAction?.let { pendingConfirm ->
        AreYouSure(
            title = pendingConfirm.title,
            message = pendingConfirm.message,
            action = pendingConfirm.actionLabel,
            isDestructive = true,
        ) { isYes ->
            confirmAction = null
            if (isYes) {
                val doneWord = if (pendingConfirm.action == Action.Delete) "Deleted from your computer" else "Replaced"
                act(pendingConfirm.action, pendingConfirm.row, doneWord)
            }
        }
    }

    if (eraseConfirmOpen && api != null) {
        val onlyOnComputer = shown?.rows?.count { it.phone == null && it.computer != null } ?: 0
        val message = if (onlyOnComputer > 0) {
            "They can’t be brought back. Logins and cards on this phone stay. $onlyOnComputer ${if (onlyOnComputer == 1) "item is" else "items are"} only on your computer and will be lost."
        } else {
            "They can’t be brought back. Logins and cards on this phone stay. Anything only on your computer is lost."
        }
        AreYouSure(
            title = "Erase the copies on your computer?",
            message = message,
            action = "Continue",
            isDestructive = true,
        ) { confirmed ->
            eraseConfirmOpen = false
            if (confirmed) {
                val client = api ?: return@AreYouSure
                runStep("Checking") {
                    val latest = client.readVaultItems() ?: throw VaultProblem("There is no computer Vault to erase.")
                    resetExpected = latest
                    resetKey = VaultItemsKey.generate()
                    resetInput = TextFieldState()
                    step = SyncStep.EraseKey
                }
            }
        }
    }

    if (confirmLeavePending) {
        AreYouSure(
            title = "Leave without checking?",
            message = "Both keys disappear from this screen. Keep the two you saved.",
            action = "Leave",
            isDestructive = true,
        ) { leave ->
            confirmLeavePending = false
            if (leave) {
                lock()
                app.pages.back()
            }
        }
    }
}

@Composable
private fun SyncReviewBody(
    comparison: VaultSync.Comparison,
    session: VaultSync,
    needsConsolidation: Boolean,
    isRemembered: Boolean,
    isBusy: Boolean,
    busyLabel: String?,
    problem: String?,
    notice: String?,
    rowResults: Map<String, String>,
    sameUnfolded: Boolean,
    onToggleSame: () -> Unit,
    onCopyAll: () -> Unit,
    onCopyOne: (VaultRow) -> Unit,
    onRequestConfirm: (SyncConfirmAction) -> Unit,
    onCombine: () -> Unit,
    onOpenRecoveryKey: () -> Unit,
    onCompareAgain: () -> Unit,
) {
    val brand = Brand.current
    val allCards = remember(comparison) {
        comparison.rows.mapNotNull { it.item as? VaultItem.Card }
    }
    val cardLabels = remember(allCards) { syncCardDisplayNames(allCards) }

    fun rowTitleAndDetail(row: VaultRow): Pair<String, String> = when (val item = row.item) {
        is VaultItem.Login -> item.site to item.account
        is VaultItem.Card -> {
            val face = item.payment().face
            val label = cardLabels[item.number to YearMonth.of(item.year, item.month)] ?: face.name
            label to face.expires
        }
        is VaultItem.Deleted -> "" to ""
    }

    val conflicts = comparison.rows.filter { !it.synced && !it.isNew && !it.unavailable && !it.duplicate }
    val duplicateGroups = comparison.rows.filter { it.duplicate }.groupBy { it.item.identity }.values.toList()
    val toCopy = comparison.rows.filter { it.isNew }
    val same = comparison.rows.filter { it.synced && !it.duplicate }
    val wontCopy = comparison.rows.filter { it.unavailable }

    val decisionCount = conflicts.size + duplicateGroups.size
    val toCopyRemaining = toCopy.count { syncRowKey(it) !in rowResults }
    val headingText = when {
        decisionCount == 1 -> "1 item needs your decision"
        decisionCount > 1 -> "$decisionCount items need your decision"
        toCopyRemaining > 0 -> "$toCopyRemaining to copy"
        else -> "Everything is the same"
    }

    SyncHeading(headingText)
    if (problem != null || notice != null) {
        VaultStatusLine(problem ?: notice, isProblem = problem != null, isOk = problem == null && notice != null)
    }

    // 1. Needs your decision (conflict + duplicate blocks)
    for (row in conflicts) {
        val (name, detail) = rowTitleAndDetail(row)
        val result = rowResults[syncRowKey(row)]
        DecisionBlock(name, detail, result) {
            BasicText("The two copies differ. Life can’t tell which is newer.", style = small(brand.muted))
            Spacer(Modifier.height(10.dp))
            Pill(
                text = "Keep this phone’s copy",
                primary = false,
                modifier = Modifier.fillMaxWidth(),
                enabled = !isBusy,
            ) {
                onRequestConfirm(
                    SyncConfirmAction(
                        title = "Replace the copy on your computer?",
                        message = name,
                        actionLabel = "Replace",
                        action = Action.Upload,
                        row = row,
                    ),
                )
            }
            Spacer(Modifier.height(8.dp))
            Pill(
                text = "Keep the computer’s copy",
                primary = false,
                modifier = Modifier.fillMaxWidth(),
                enabled = !isBusy,
            ) {
                onRequestConfirm(
                    SyncConfirmAction(
                        title = "Replace the copy on this phone?",
                        message = name,
                        actionLabel = "Replace",
                        action = Action.Import,
                        row = row,
                    ),
                )
            }
        }
    }

    for (copies in duplicateGroups) {
        val first = copies.first()
        val (name, detail) = rowTitleAndDetail(first)
        val matchIndex = copies.indexOfFirst { it.synced }
        val summaryLine = buildString {
            append("Your computer has ${copies.size} copies.")
            if (matchIndex >= 0) append(" Copy ${matchIndex + 1} is the same as this phone’s.")
        }
        DecisionBlock(name, detail, null) {
            BasicText(summaryLine, style = small(brand.muted))
            Spacer(Modifier.height(10.dp))
            copies.forEachIndexed { idx, copy ->
                val num = idx + 1
                val copyResult = rowResults[syncRowKey(copy)]
                if (copyResult != null) {
                    BasicText("Copy $num: $copyResult", style = small(brand.ok))
                    Spacer(Modifier.height(6.dp))
                } else if (!copy.synced) {
                    Pill(
                        text = "Use copy $num",
                        primary = false,
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !isBusy,
                    ) {
                        onRequestConfirm(
                            SyncConfirmAction(
                                title = "Replace the copy on this phone?",
                                message = "$name, copy $num",
                                actionLabel = "Replace",
                                action = Action.Import,
                                row = copy,
                            ),
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                    Pill(
                        text = "Delete copy $num",
                        primary = false,
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !isBusy,
                    ) {
                        onRequestConfirm(
                            SyncConfirmAction(
                                title = "Delete the copy on your computer?",
                                message = "$name, copy $num. What’s saved on your devices stays.",
                                actionLabel = "Delete",
                                action = Action.Delete,
                                row = copy,
                            ),
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                }
            }
        }
    }

    // 2. To copy
    if (toCopy.isNotEmpty()) {
        SettingsHeading("To copy")
        Pill(
            text = when {
                isBusy -> busyLabel ?: "Copying"
                toCopyRemaining == 0 -> "Copied"
                toCopyRemaining == 1 -> "Copy 1 new item"
                else -> "Copy $toCopyRemaining new items"
            },
            primary = true,
            modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
            enabled = !isBusy && toCopyRemaining > 0,
            isBusy = isBusy && busyLabel == "Copying",
            onClick = onCopyAll,
        )
        Said("Copies both ways. Items that differ stay as they are.")
        for (row in toCopy) {
            val (name, _) = rowTitleAndDetail(row)
            val result = rowResults[syncRowKey(row)]
            val detailText = result ?: if (row.phone != null) "Only on this phone" else "Only on your computer"
            PlainRow(
                title = name,
                detail = detailText,
                detailColor = if (result != null) brand.ok else null,
                leading = { SyncItemTile(row.item) },
                trailing = if (result == null) {
                    {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            VaultRowPill("Copy", "Copy $name", enabled = !isBusy) { onCopyOne(row) }
                            if (row.computer != null) {
                                SyncMoreMenu(name, enabled = !isBusy) {
                                    onRequestConfirm(
                                        SyncConfirmAction(
                                            title = "Delete the copy on your computer?",
                                            message = "$name. What’s saved on your devices stays.",
                                            actionLabel = "Delete",
                                            action = Action.Delete,
                                            row = row,
                                        ),
                                    )
                                }
                            }
                        }
                    }
                } else null,
            )
        }
    }

    // 3. The same on both (folded by default)
    if (same.isNotEmpty()) {
        SettingsHeading("The same on both")
        PlainRow(
            title = if (same.size == 1) "1 item" else "${same.size} items",
            detail = if (sameUnfolded) "Tap to fold" else "Tap to see them",
            modifier = Modifier.clickable(role = Role.Button, onClick = onToggleSame),
            leading = { VaultIconTile(R.drawable.ic_tick) },
            trailing = {
                Icon(
                    painterResource(R.drawable.ic_chevron_down),
                    contentDescription = null,
                    modifier = Modifier.size(16.dp).rotate(if (sameUnfolded) 180f else 0f),
                    tint = brand.muted,
                )
            },
        )
        if (sameUnfolded) {
            for (row in same) {
                val (name, detail) = rowTitleAndDetail(row)
                val result = rowResults[syncRowKey(row)]
                PlainRow(
                    title = name,
                    detail = result ?: detail,
                    detailColor = if (result != null) brand.ok else null,
                    leading = { SyncItemTile(row.item) },
                    trailing = if (result == null && row.computer != null) {
                        {
                            SyncMoreMenu(name, enabled = !isBusy) {
                                onRequestConfirm(
                                    SyncConfirmAction(
                                        title = "Delete the copy on your computer?",
                                        message = "$name. What’s saved on your devices stays.",
                                        actionLabel = "Delete",
                                        action = Action.Delete,
                                        row = row,
                                    ),
                                )
                            }
                        }
                    } else null,
                )
            }
        }
    }

    // 4. Won't copy (expired cards)
    if (wontCopy.isNotEmpty()) {
        SettingsHeading("Won’t copy")
        for (row in wontCopy) {
            val (name, _) = rowTitleAndDetail(row)
            val result = rowResults[syncRowKey(row)]
            PlainRow(
                title = name,
                detail = result ?: "Expired. Add it again with its new date in Payment cards.",
                detailColor = if (result != null) brand.ok else null,
                leading = { SyncItemTile(row.item) },
                trailing = if (result == null && row.computer != null) {
                    {
                        SyncMoreMenu(name, enabled = !isBusy) {
                            onRequestConfirm(
                                SyncConfirmAction(
                                    title = "Delete the copy on your computer?",
                                    message = "$name. What’s saved on your devices stays.",
                                    actionLabel = "Delete",
                                    action = Action.Delete,
                                    row = row,
                                ),
                            )
                        }
                    }
                } else null,
            )
        }
    }

    // 5. Android-only Combine block
    if (needsConsolidation) {
        Column(
            Modifier
                .fillMaxWidth()
                .inset
                .padding(top = 16.dp, bottom = 4.dp)
                .clip(RoundedCornerShape(18.dp))
                .background(brand.card)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            BasicText("Ask once per sync", style = heading(brand.ink))
            BasicText(
                "Your saved items open one by one today. Combine them so screen lock is asked once.",
                style = small(brand.muted),
            )
            Pill(
                text = if (isBusy && busyLabel == "Combining") "Combining" else "Combine",
                primary = false,
                modifier = Modifier.fillMaxWidth(),
                enabled = !isBusy,
                isBusy = isBusy && busyLabel == "Combining",
                onClick = onCombine,
            )
        }
    }

    // 6. Key & Compare again
    SettingsHeading("Key")
    val keyDetail = when {
        !session.activeKey.isV2 -> "An older kind. Change it when you can"
        isRemembered -> "Remembered on this phone"
        else -> "Not remembered here"
    }
    VaultHubRow(
        title = "Recovery key",
        detail = keyDetail,
        leading = { VaultIconTile(R.drawable.ic_key) },
        onClick = onOpenRecoveryKey,
    )
    Pill(
        text = if (isBusy && busyLabel == "Comparing") "Comparing" else "Compare again",
        primary = false,
        modifier = Modifier.fillMaxWidth().inset.padding(top = 12.dp, bottom = 8.dp),
        enabled = !isBusy,
        isBusy = isBusy && busyLabel == "Comparing",
        onClick = onCompareAgain,
    )
}

@Composable
private fun DecisionBlock(
    titleText: String,
    detailText: String,
    resultText: String?,
    content: @Composable () -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier
            .fillMaxWidth()
            .inset
            .padding(vertical = 6.dp)
            .clip(RoundedCornerShape(18.dp))
            .background(brand.card)
            .padding(16.dp),
    ) {
        BasicText(titleText, style = heading(brand.ink))
        BasicText(detailText, style = small(brand.muted))
        Spacer(Modifier.height(6.dp))
        if (resultText != null) {
            BasicText(resultText, style = small(brand.ok))
        } else {
            content()
        }
    }
}

@Composable
private fun SyncItemTile(item: VaultItem) {
    when (item) {
        is VaultItem.Login -> VaultLetterTile(item.site)
        is VaultItem.Card -> VaultIconTile(R.drawable.ic_card)
        is VaultItem.Deleted -> VaultIconTile(R.drawable.ic_lock)
    }
}

@Composable
private fun SyncMoreMenu(itemName: String, enabled: Boolean, onDelete: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, enabled = enabled) {
            Icon(
                painterResource(R.drawable.ic_more),
                contentDescription = "More for $itemName",
                tint = Brand.current.muted,
                modifier = Modifier.size(18.dp),
            )
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(
                text = { Text("Delete the computer’s copy", color = Brand.current.flag) },
                onClick = {
                    open = false
                    onDelete()
                },
            )
        }
    }
}

@Composable
private fun SyncHeading(words: String) {
    BasicText(
        words,
        Modifier.inset.padding(top = 6.dp, bottom = 4.dp).semantics { heading() },
        style = title(Brand.current.ink),
    )
}

/**
 * Recovery key plate (§5.7b): `LV2.` on its own line, then 6 groups of 8 in a 2×3 grid (1 per line at large text),
 * monospace 17 sp, selectable. Per §8, Android ships no copy button for recovery keys until 120 s clear is proved.
 */
@Composable
private fun RecoveryKeyPlate(title: String, keyText: String) {
    val brand = Brand.current
    val singleColumn = isLargeText
    val isV2 = keyText.startsWith("LV2.")
    val groups = if (isV2) keyText.removePrefix("LV2.").split('.') else emptyList()
    val spoken = if (isV2) {
        "L V 2, " + groups.joinToString(", ") { group -> group.toCharArray().joinToString(" ") }
    } else {
        keyText.toCharArray().joinToString(" ")
    }

    Column(
        Modifier
            .fillMaxWidth()
            .inset
            .padding(vertical = 6.dp)
            .clip(RoundedCornerShape(18.dp))
            .background(brand.card)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        BasicText(title, style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold))
        SelectionContainer {
            Column(
                Modifier.semantics { contentDescription = "$title: $spoken" },
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                val monoStyle = TextStyle(
                    fontFamily = Brand.mono,
                    fontSize = 17.sp,
                    lineHeight = 23.sp,
                    letterSpacing = 0.4.sp,
                    color = brand.ink,
                )
                if (isV2 && groups.size == 6) {
                    BasicText("LV2.", style = monoStyle.copy(color = brand.muted))
                    if (singleColumn) {
                        groups.forEach { group -> BasicText(group, style = monoStyle) }
                    } else {
                        groups.chunked(2).forEach { pair ->
                            Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                                BasicText(pair[0], style = monoStyle)
                                if (pair.size > 1) BasicText(pair[1], style = monoStyle)
                            }
                        }
                    }
                } else {
                    BasicText(keyText, style = monoStyle)
                }
            }
        }
    }
}

private fun syncRowKey(row: VaultRow): String = "${row.item.identity}|${row.revision.orEmpty()}"

private fun syncErrorMessage(e: Exception): String = when (e) {
    is VaultProblem -> e.words
    LifeError.UnknownPhone, LifeError.NotPaired -> "Connect to your paired computer and try again."
    is LifeError -> when ((e as? LifeError.Failed)?.status) {
        409 -> "Your Vault changed. Compare again."
        413 -> VAULT_FULL_MESSAGE
        401, 403 -> "Connect to your paired computer and try again."
        else -> "Can’t read your computer’s Vault. Check the connection and try again."
    }
    else -> "Couldn’t verify the encrypted copies. Nothing was changed."
}
