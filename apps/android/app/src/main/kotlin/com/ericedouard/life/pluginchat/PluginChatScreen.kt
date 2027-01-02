package com.ericedouard.life.pluginchat

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.R
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.consumeDictationLanded
import com.ericedouard.life.files.AttachKey
import com.ericedouard.life.files.AttachmentTrayItems
import com.ericedouard.life.files.FileIntake
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.files.TrayAttachment
import com.ericedouard.life.messaging.ComposerNoticeBanner
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.thread.AnswerRoomTracker
import com.ericedouard.life.thread.ComposerField
import com.ericedouard.life.thread.Jump
import com.ericedouard.life.thread.ModelNameDetailRow
import com.ericedouard.life.thread.OwnerMessageBubble
import com.ericedouard.life.thread.PillActionRow
import com.ericedouard.life.thread.PillDetailsPanel
import com.ericedouard.life.thread.PillMeterRow
import com.ericedouard.life.thread.ThreadAnswerRow
import com.ericedouard.life.thread.ThreadAnswerRoom
import com.ericedouard.life.thread.ThreadScrollState
import com.ericedouard.life.thread.WorkingStepLine
import com.ericedouard.life.thread.isAtBottom
import com.ericedouard.life.thread.rememberKeepBottom
import com.ericedouard.life.thread.reportHeight
import com.ericedouard.life.thread.stepLineText
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rememberLandedWords
import com.ericedouard.life.ui.small
import kotlinx.coroutines.flow.filterNotNull
import java.io.File

/**
 * Minimalist plugin chat route: connects to `GET /plugin-chat/stream` while in front,
 * reconnects on foreground resume or network change, and asks "Delete this chat?" only on Back with messages.
 */
@Composable
internal fun PluginChatRoute(
    model: PluginChatModel,
    dictationHost: DictationHost? = null,
    isPaired: Boolean,
    network: Any?,
    onAttach: ((subject: String, uris: List<Uri>, from: FileIntake.From, copied: () -> Unit) -> Unit)? = null,
    onToast: (String) -> Unit = {},
    onOpenFile: (ThreadFile) -> Unit = {},
    onGone: () -> Unit,
    onLeave: () -> Unit,
) {
    val lifecycleOwner = LocalLifecycleOwner.current

    LaunchedEffect(lifecycleOwner, isPaired, network) {
        if (!isPaired) return@LaunchedEffect
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            model.followStream()
        }
    }

    LaunchedEffect(model.isGone) {
        if (model.isGone) onGone()
    }

    PluginChatScreen(
        model = model,
        dictationHost = dictationHost,
        onAttach = onAttach,
        onToast = onToast,
        onOpenFile = onOpenFile,
        onLeave = onLeave,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PluginChatScreen(
    model: PluginChatModel,
    dictationHost: DictationHost? = null,
    onAttach: ((subject: String, uris: List<Uri>, from: FileIntake.From, copied: () -> Unit) -> Unit)? = null,
    onToast: (String) -> Unit = {},
    onOpenFile: (ThreadFile) -> Unit = {},
    onLeave: () -> Unit,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val focus = LocalFocusManager.current
    // Plain remember (never rememberSaveable) so nothing of the chat enters saved instance state.
    var showDeletePrompt by remember { mutableStateOf(false) }
    var showModelPicker by remember { mutableStateOf(false) }
    val state = model.state
    val budget = state?.budget?.takeIf { !model.isDeleting }
    // Starts closed again whenever the budget goes away, so it never opens by itself when one is back.
    var showBudget by remember(budget == null) { mutableStateOf(false) }

    val dictation = dictationHost?.dictation
    val dictationState = dictation?.state?.collectAsState()?.value

    LaunchedEffect(model) {
        model.onPageOpened()
    }
    LaunchedEffect(dictationHost) {
        dictationHost?.focus(
            ComposerOwner.PluginChat,
            recoveryTarget = PLUGIN_CHAT_DICTATION_TARGET,
            destination = PLUGIN_CHAT_DICTATION_TARGET,
        )
    }
    DisposableEffect(dictationHost) {
        onDispose { dictationHost?.leave(ComposerOwner.PluginChat) }
    }

    fun sendNow() {
        if (model.isSendBlocked) return
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        if (model.send()) focus.clearFocus()
    }

    val landedWords = rememberLandedWords(model.draft.text.toString())
    val fadesWords = !isReducedMotion
    LaunchedEffect(dictationState?.landed?.id) {
        val engine = dictation ?: return@LaunchedEffect
        val landed = dictationState?.landed ?: return@LaunchedEffect
        consumeDictationLanded(
            dictation = engine,
            landed = landed,
            draft = model.draft,
            expectedTarget = PLUGIN_CHAT_DICTATION_TARGET,
            onInserted = { landedWords.land(it, model.draft.text.toString(), fadesWords && engine.state.value.heardSoFar == null) },
            onAutoSend = ::sendNow,
        )
    }

    val requestBack = {
        focus.clearFocus()
        showBudget = false
        if (model.canAskDeleteOnBack) {
            showDeletePrompt = true
        } else {
            onLeave()
        }
    }

    BackHandler(enabled = true) {
        requestBack()
    }

    val currentModel = model.effectiveModel
    val modelTitle = currentModel.name.ifBlank { state?.name.orEmpty().ifBlank { "Chat" } }
    val modelDetail = currentModel.pillDetail
    val spokenModel = if (currentModel.name.isNotBlank()) currentModel.spokenLabel else modelTitle
    val showComposer = state != null && !model.isDeleting && state.unavailable == null

    Scaffold(
        containerColor = brand.page,
        topBar = {
            PluginChatTopBar(
                modelName = modelTitle,
                modelDetail = modelDetail,
                spokenModel = spokenModel,
                tapSays = when {
                    budget != null -> if (showBudget) "Hide budget" else "Show budget"
                    model.canChangeModel -> "Change model"
                    else -> null
                },
                onBack = requestBack,
                onTap = { if (budget != null) showBudget = !showBudget else showModelPicker = true },
            )
        },
        bottomBar = {
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(brand.page)
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                    .imePadding(),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(Modifier.widthIn(max = READING_WIDTH).fillMaxWidth()) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = LocalDesign.current[DesignBasic.Gutter].dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val conflict = model.pictureConflictReason
                        val notice = conflict ?: model.error ?: model.streamError
                        val noticeBanner: (@Composable () -> Unit)? = if (notice == null || model.isDeleting) null else {
                            {
                                ComposerNoticeBanner(
                                    title = notice,
                                    subtitle = if (conflict != null) "Remove the picture or pick another model." else null,
                                    isWarning = true,
                                    // What still holds stays: only a refusal can be put away.
                                    onDismiss = if (conflict == null && model.error != null) model::dismissError else null,
                                )
                            }
                        }
                        if (!showComposer) noticeBanner?.invoke()
                        val unavailable = state?.unavailable
                        if (unavailable != null && !model.isDeleting && model.hasMessages) {
                            UnavailableBanner(
                                sentence = unavailable,
                                showDelete = true,
                                onDelete = { model.delete() },
                            )
                        }
                        if (showComposer) {
                            val trayItems = model.pendingFiles.map { pending ->
                                TrayAttachment(
                                    id = pending.id,
                                    name = pending.name,
                                    type = pending.type,
                                    size = pending.size,
                                    bytes = pending.file,
                                    isReady = true,
                                    cachePicture = false,
                                    onRemove = { model.removeFile(pending.id) },
                                )
                            }
                            ComposerField(
                                draft = model.draft,
                                landedWords = landedWords,
                                // Stop takes room beside Send: the whole phrase would be cut.
                                placeholder = if (model.canStop) "Message" else PLUGIN_CHAT_PLACEHOLDER,
                                dictation = dictation,
                                dictationDestination = PLUGIN_CHAT_DICTATION_TARGET,
                                hasFiles = trayItems.isNotEmpty(),
                                allFilesReady = true,
                                canStop = model.canStop,
                                isStopEnabled = !model.isStopping,
                                isSendBlocked = model.isSendBlocked,
                                allowQueue = false,
                                header = noticeBanner?.let { banner -> { Box(Modifier.padding(start = 8.dp, top = 8.dp, end = 8.dp)) { banner() } } },
                                tray = { AttachmentTrayItems(items = trayItems) },
                                attachKey = if (onAttach != null) {
                                    {
                                        AttachKey(
                                            subject = PLUGIN_CHAT_DICTATION_TARGET,
                                            canCaptureScreen = false,
                                            onAttach = onAttach,
                                            onToast = onToast,
                                        )
                                    }
                                } else null,
                                onSend = ::sendNow,
                                onStop = { model.stop() },
                            )
                        }
                    }
                }
            }
        },
        contentWindowInsets = WindowInsets.safeDrawing,
    ) { padding ->
        com.ericedouard.life.dictation.SaysFootRoom(padding.calculateBottomPadding())
        Box(Modifier.fillMaxSize().consumeWindowInsets(padding)) {
            when {
                model.isDeleting -> DeletingBody(
                    isRetrying = model.isRetryingDelete,
                    padding = padding,
                )
                state == null -> LoadingBody(padding = padding)
                model.isEmptyChat && state.unavailable != null -> UnavailableEmptyBody(
                    sentence = state.unavailable,
                    padding = padding,
                )
                model.showsSwitches -> EmptyChatBody(
                    switches = model.effectiveSwitches,
                    enabled = true,
                    padding = padding,
                    onContinueChange = model::toggleContinueConversation,
                    onSituationChange = model::toggleKnowsSituation,
                    onAccessChange = model::toggleAccessToLife,
                )
                else -> MessagesBody(
                    messages = state.messages,
                    pendingSend = model.pendingSend,
                    isReplying = state.isReplying,
                    streamingReply = model.streamingReply,
                    step = state.step,
                    canRetry = !state.isReplying && !model.isDeleting && state.unavailable == null && model.pendingSend == null,
                    padding = padding,
                    loadSentFile = model::loadSentFilePreview,
                    onOpenFile = onOpenFile,
                    onTryAgain = {
                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                        model.tryAgain()
                    },
                )
            }

            val topInset = padding.calculateTopPadding()
            if (topInset > 0.dp) {
                Box(
                    Modifier
                        .align(Alignment.TopCenter)
                        .padding(top = topInset)
                        .fillMaxWidth()
                        .heightIn(min = 16.dp)
                        .background(Brush.verticalGradient(listOf(brand.page, Color.Transparent))),
                )
            }
            if (budget != null) {
                PillDetailsPanel(showBudget, Modifier.align(Alignment.TopCenter).padding(top = topInset)) {
                    PillMeterRow("Budget", budget.text, budget.fraction.coerceIn(0f, 1f))
                    if (model.canChangeModel) {
                        PillActionRow("Change model") {
                            showBudget = false
                            showModelPicker = true
                        }
                    }
                }
            }
        }
    }

    if (showDeletePrompt) {
        ModalBottomSheet(
            onDismissRequest = { showDeletePrompt = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = brand.card,
            dragHandle = null,
        ) {
            DeleteChatPrompt(
                onDelete = {
                    showDeletePrompt = false
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    model.delete()
                },
                onKeep = {
                    showDeletePrompt = false
                    onLeave()
                },
            )
        }
    }

    if (showModelPicker && state != null && state.models.isNotEmpty()) {
        ModalBottomSheet(
            onDismissRequest = { showModelPicker = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = brand.page,
        ) {
            ModelPickerSheet(
                models = state.models,
                selectedId = currentModel.id,
                onSelect = { choice ->
                    showModelPicker = false
                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    model.selectModel(choice)
                },
            )
        }
    }
}
