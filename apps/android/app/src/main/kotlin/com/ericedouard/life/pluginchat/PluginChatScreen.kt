package com.ericedouard.life.pluginchat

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
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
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
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.R
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.thread.AnswerRoomTracker
import com.ericedouard.life.thread.Jump
import com.ericedouard.life.thread.ThreadAnswerRoom
import com.ericedouard.life.thread.ThreadScrollState
import com.ericedouard.life.thread.isAtBottom
import com.ericedouard.life.thread.rememberKeepBottom
import com.ericedouard.life.thread.reportHeight
import kotlinx.coroutines.flow.filterNotNull
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.ShimmerText
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.sized
import com.ericedouard.life.ui.small

/**
 * Minimalist plugin chat route: connects to `GET /plugin-chat/stream` while in front,
 * reconnects on foreground resume or network change, and asks "Delete this chat?" only on Back with messages.
 */
@Composable
internal fun PluginChatRoute(model: PluginChatModel, isPaired: Boolean, network: Any?, onGone: () -> Unit, onLeave: () -> Unit) {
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

    PluginChatScreen(model = model, onLeave = onLeave)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PluginChatScreen(
    model: PluginChatModel,
    onLeave: () -> Unit,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val focus = LocalFocusManager.current
    // Plain remember (never rememberSaveable) so nothing of the chat enters saved instance state.
    var showDeletePrompt by remember { mutableStateOf(false) }
    var showModelPicker by remember { mutableStateOf(false) }

    val requestBack = {
        focus.clearFocus()
        if (model.canAskDeleteOnBack) {
            showDeletePrompt = true
        } else {
            onLeave()
        }
    }

    BackHandler(enabled = true) {
        requestBack()
    }

    val state = model.state
    val currentModel = model.effectiveModel
    val modelTitle = currentModel.name.ifBlank { state?.name.orEmpty().ifBlank { "Chat" } }
    val showComposer = state != null && !model.isDeleting && state.unavailable == null

    Scaffold(
        containerColor = brand.page,
        topBar = {
            PluginChatTopBar(
                modelName = modelTitle,
                canChangeModel = model.canChangeModel,
                onBack = requestBack,
                onPickModel = { showModelPicker = true },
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
                        val notice = model.error ?: model.streamError
                        if (notice != null && !model.isDeleting) {
                            BasicText(
                                notice,
                                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                                style = small(brand.flag),
                            )
                        }
                        val unavailable = state?.unavailable
                        if (unavailable != null && !model.isDeleting && model.hasMessages) {
                            UnavailableBanner(
                                sentence = unavailable,
                                showDelete = true,
                                onDelete = { model.delete() },
                            )
                        }
                        if (showComposer) {
                            PluginChatComposer(
                                text = model.draftText,
                                onTextChange = { model.draftText = it },
                                placeholder = pluginChatPlaceholder(currentModel.name),
                                isReplying = state.isReplying,
                                isStopping = model.isStopping,
                                canSend = model.draftText.isNotBlank() && !state.isReplying && model.pendingSend == null,
                                onSend = {
                                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                    if (model.send()) focus.clearFocus()
                                },
                                onStop = {
                                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                    model.stop()
                                },
                            )
                        }
                    }
                }
            }
        },
        contentWindowInsets = WindowInsets.safeDrawing,
    ) { padding ->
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
                    canRetry = !state.isReplying && !model.isDeleting && state.unavailable == null && model.pendingSend == null,
                    padding = padding,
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

@Composable
private fun PluginChatTopBar(
    modelName: String,
    canChangeModel: Boolean,
    onBack: () -> Unit,
    onPickModel: () -> Unit,
) {
    val brand = Brand.current
    Box(
        Modifier
            .fillMaxWidth()
            .background(brand.page)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp),
    ) {
        IconButton(
            onClick = onBack,
            modifier = Modifier
                .align(Alignment.CenterStart)
                .size(MIN_TOUCH_TARGET_DP.dp)
                .clip(CircleShape)
                .background(brand.card),
        ) {
            Icon(
                painterResource(R.drawable.ic_back),
                contentDescription = "Back",
                tint = brand.ink,
            )
        }

        val pillModifier = Modifier
            .align(Alignment.Center)
            .padding(horizontal = 56.dp)
            .heightIn(min = 38.dp)
            .clip(RoundedCornerShape(50))
            .background(brand.card)
            .then(
                if (canChangeModel) {
                    Modifier.clickable(onClick = onPickModel).clearAndSetSemantics {
                        contentDescription = "Model: $modelName. Change model"
                        role = Role.Button
                    }
                } else {
                    Modifier.clearAndSetSemantics {
                        contentDescription = "Model: $modelName"
                    }
                },
            )
            .padding(horizontal = 16.dp, vertical = 8.dp)

        Box(pillModifier, contentAlignment = Alignment.Center) {
            BasicText(
                modelName,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold),
            )
        }
    }
}

@Composable
private fun LoadingBody(padding: PaddingValues) {
    Box(
        Modifier.fillMaxSize().padding(padding),
        contentAlignment = Alignment.Center,
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(24.dp),
            strokeWidth = 2.dp,
            color = Brand.current.muted,
        )
    }
}

@Composable
private fun DeletingBody(isRetrying: Boolean, padding: PaddingValues) {
    val brand = Brand.current
    Box(
        Modifier
            .fillMaxSize()
            .padding(padding)
            .padding(horizontal = LocalDesign.current[DesignBasic.Gutter].dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier.widthIn(max = READING_WIDTH).semantics { liveRegion = LiveRegionMode.Polite },
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            CircularProgressIndicator(
                modifier = Modifier.size(24.dp),
                strokeWidth = 2.dp,
                color = brand.muted,
            )
            BasicText(
                if (isRetrying) "Couldn't finish deleting yet. Will try again." else "Deleting…",
                style = body(brand.muted).copy(textAlign = TextAlign.Center),
            )
        }
    }
}

@Composable
private fun UnavailableEmptyBody(sentence: String, padding: PaddingValues) {
    val brand = Brand.current
    Box(
        Modifier
            .fillMaxSize()
            .padding(padding)
            .padding(horizontal = LocalDesign.current[DesignBasic.Gutter].dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            sentence,
            modifier = Modifier
                .widthIn(max = READING_WIDTH)
                .semantics { liveRegion = LiveRegionMode.Polite },
            style = body(brand.muted).copy(textAlign = TextAlign.Center),
        )
    }
}

@Composable
private fun EmptyChatBody(
    switches: PluginChatSwitches,
    enabled: Boolean,
    padding: PaddingValues,
    onContinueChange: (Boolean) -> Unit,
    onSituationChange: (Boolean) -> Unit,
    onAccessChange: (Boolean) -> Unit,
) {
    val gutter = LocalDesign.current[DesignBasic.Gutter].dp
    Box(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(padding),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier
                .widthIn(max = READING_WIDTH)
                .fillMaxWidth()
                .padding(horizontal = gutter, vertical = 24.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            PluginChatSwitchRow(
                label = "Continue our conversation",
                checked = switches.continueConversation,
                enabled = enabled,
                onCheckedChange = onContinueChange,
            )
            PluginChatSwitchRow(
                label = "Knows my situation",
                checked = switches.knowsSituation,
                enabled = enabled && !switches.accessToLife,
                lockedByAccess = switches.accessToLife,
                onCheckedChange = onSituationChange,
            )
            PluginChatSwitchRow(
                label = "Access to Life",
                checked = switches.accessToLife,
                enabled = enabled,
                onCheckedChange = onAccessChange,
            )
        }
    }
}

@Composable
private fun PluginChatSwitchRow(
    label: String,
    checked: Boolean,
    enabled: Boolean,
    lockedByAccess: Boolean = false,
    onCheckedChange: (Boolean) -> Unit,
) {
    val brand = Brand.current
    val switchColors = SwitchDefaults.colors(
        checkedThumbColor = Color.White,
        checkedTrackColor = brand.ok,
        checkedBorderColor = Color.Transparent,
        uncheckedThumbColor = Color.White,
        uncheckedTrackColor = brand.tint,
        uncheckedBorderColor = Color.Transparent,
        disabledCheckedThumbColor = Color.White.copy(alpha = 0.85f),
        disabledCheckedTrackColor = brand.ok.copy(alpha = 0.6f),
        disabledCheckedBorderColor = Color.Transparent,
        disabledUncheckedThumbColor = Color.White.copy(alpha = 0.5f),
        disabledUncheckedTrackColor = brand.tint.copy(alpha = 0.5f),
        disabledUncheckedBorderColor = Color.Transparent,
    )
    val rowModifier = Modifier
        .fillMaxWidth()
        .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
        .clip(RoundedCornerShape(Brand.control))
        .toggleable(
            value = checked,
            enabled = enabled,
            role = Role.Switch,
            onValueChange = onCheckedChange,
        )
        .semantics {
            if (lockedByAccess) {
                stateDescription = "On, required while Access to Life is on"
            }
        }
        .padding(vertical = 8.dp)

    if (isLargeText) {
        Column(rowModifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            BasicText(
                label,
                modifier = Modifier.alpha(if (enabled || lockedByAccess) 1f else 0.5f),
                style = body(brand.ink),
            )
            Switch(
                checked = checked,
                onCheckedChange = null,
                enabled = enabled,
                colors = switchColors,
            )
        }
    } else {
        Row(
            rowModifier,
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicText(
                label,
                modifier = Modifier
                    .weight(1f)
                    .padding(end = 16.dp)
                    .alpha(if (enabled || lockedByAccess) 1f else 0.5f),
                style = body(brand.ink),
            )
            Switch(
                checked = checked,
                onCheckedChange = null,
                enabled = enabled,
                colors = switchColors,
            )
        }
    }
}

@Composable
internal fun MessagesBody(
    messages: List<PluginChatMessage>,
    pendingSend: PluginChatModel.PendingSend?,
    isReplying: Boolean,
    streamingReply: String,
    canRetry: Boolean,
    padding: PaddingValues,
    onTryAgain: () -> Unit,
) {
    val design = LocalDesign.current
    val density = LocalDensity.current
    val listState = rememberLazyListState()
    val room = remember { mutableIntStateOf(0) }
    var widthEpoch by remember { mutableIntStateOf(0) }
    val lastWidth = remember { intArrayOf(0) }
    val answerRoom = remember(widthEpoch, density.fontScale) { AnswerRoomTracker() }
    val currentAnswerRoom by rememberUpdatedState(answerRoom)
    val currentIsReplying by rememberUpdatedState(isReplying)
    var scroll by remember { mutableStateOf(ThreadScrollState()) }
    val hasPendingBubble = pendingSend != null && messages.none { it.id == pendingSend.id }
    val showLiveRow = isReplying || hasPendingBubble
    val totalItems = messages.size + (if (hasPendingBubble) 1 else 0) + (if (showLiveRow) 1 else 0)
    val lastOwnerIndex = remember(messages, hasPendingBubble) {
        if (hasPendingBubble) messages.size else messages.indexOfLast { it.isOwner }
    }
    val lastIndex = totalItems - 1
    val viewportBarsPx = with(density) { (padding.calculateTopPadding() + padding.calculateBottomPadding()).roundToPx() }
    val bottomEdgePx = with(density) { 16.dp.roundToPx() }
    val sentEndInsetPx = with(density) { (ThreadAnswerRoom.SENT_END_INSET_DP * density.fontScale.coerceAtLeast(1f)).dp.roundToPx() }
    val ownerCount = remember(messages, hasPendingBubble) {
        messages.count { it.isOwner } + (if (hasPendingBubble) 1 else 0)
    }

    val keepBottom = rememberKeepBottom(
        list = listState,
        lastIndex = lastIndex.coerceAtLeast(0),
        viewportHeightPx = { room.intValue - viewportBarsPx },
        keepsBottom = scroll.keepsBottom,
        wasAtBottom = scroll.isAtBottom,
    )
    val hand = remember(listState) {
        object : NestedScrollConnection {
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                val holds = currentIsReplying && currentAnswerRoom.hasRoom
                scroll = scroll.seen(listState.isAtBottom, holdsAnswerRoom = holds)
                    .let { if (source == NestedScrollSource.UserInput) it.dragged() else it }
                return Offset.Zero
            }
        }
    }
    LaunchedEffect(listState) {
        snapshotFlow { if (listState.layoutInfo.visibleItemsInfo.isEmpty()) null else listState.isScrollInProgress to listState.isAtBottom }
            .filterNotNull()
            .collect { (isMoving, isAtBottom) ->
                val holds = currentIsReplying && currentAnswerRoom.hasRoom
                scroll = scroll.seen(isAtBottom, holdsAnswerRoom = holds).let { if (isMoving) it else it.rested() }
            }
    }

    // Scroll to the bottom on initial load or when a new owner bubble is sent; never auto-follow streaming text (#6).
    val prevOwners = remember { intArrayOf(-1) }
    LaunchedEffect(ownerCount) {
        if (totalItems <= 0) return@LaunchedEffect
        val isSend = prevOwners[0] in 0..<ownerCount
        prevOwners[0] = ownerCount
        if (isSend) scroll = scroll.jumped(Jump.Target.Sent)
        withFrameNanos {}
        listState.scrollToItem(lastIndex, 1_000_000)
    }

    val allKeys = remember(messages, hasPendingBubble, pendingSend, showLiveRow) {
        buildList {
            messages.forEachIndexed { index, msg -> add(msg.id.ifBlank { "msg-$index" }) }
            if (hasPendingBubble && pendingSend != null) add("pending-${pendingSend.id}")
            if (showLiveRow) add("live-reply")
        }
    }
    val lastOwnerKey = allKeys.getOrNull(lastOwnerIndex)
    val lastRowKey = allKeys.lastOrNull()
    val trackedKeys = remember(allKeys, lastOwnerIndex) {
        if (lastOwnerIndex < 0 || lastOwnerIndex >= allKeys.lastIndex) emptyList()
        else allKeys.subList(lastOwnerIndex, allKeys.lastIndex)
    }
    answerRoom.syncActive(lastOwnerKey, trackedKeys)
    val speakerGapPx = with(density) { design[DesignBasic.SpeakerGap].dp.roundToPx() }
    fun roomModifier(key: String) = answerRoom.rowModifier(
        key = key, ownerKey = lastOwnerKey, lastKey = lastRowKey, trackedKeys = trackedKeys,
        viewportHeight = { room.intValue - viewportBarsPx }, sentEndInset = { sentEndInsetPx },
        bottomEdge = bottomEdgePx, gapAfter = speakerGapPx,
    )
    @Composable
    fun anchorTrailing(key: String) {
        if (key == lastRowKey) {
            SideEffect {
                if (scroll.keepsBottom) {
                    keepBottom()
                } else if ((isReplying || hasPendingBubble) && streamingReply.isEmpty() && !scroll.hasScrolled && !listState.isScrollInProgress) {
                    listState.requestScrollToItem(lastIndex, 1_000_000)
                }
            }
        }
    }

    Box(
        Modifier.fillMaxSize().onSizeChanged {
            room.intValue = it.height
            if (it.width > 0) {
                if (lastWidth[0] != 0 && lastWidth[0] != it.width) widthEpoch++
                lastWidth[0] = it.width
            }
        },
        contentAlignment = Alignment.TopCenter,
    ) {
        LazyColumn(
            state = listState,
            modifier = Modifier.widthIn(max = READING_WIDTH).fillMaxSize().nestedScroll(hand),
            contentPadding = PaddingValues(
                start = design[DesignBasic.Gutter].dp,
                end = design[DesignBasic.Gutter].dp,
                top = padding.calculateTopPadding() + 12.dp,
                bottom = padding.calculateBottomPadding() + 16.dp,
            ),
            verticalArrangement = Arrangement.spacedBy(design[DesignBasic.SpeakerGap].dp),
        ) {
            itemsIndexed(
                items = messages,
                key = { index, msg -> msg.id.ifBlank { "msg-$index" } },
            ) { index, message ->
                val rowKey = message.id.ifBlank { "msg-$index" }
                anchorTrailing(rowKey)
                Box(roomModifier(rowKey)) {
                    if (message.isOwner) {
                        OwnerBubble(
                            message.text,
                            Modifier.reportHeight(if (rowKey == lastOwnerKey) { h -> answerRoom.recordOwnerBubbleHeight(rowKey, h) } else null),
                        )
                    } else {
                        ModelReplyRow(
                            message = message,
                            isLatest = index == messages.lastIndex,
                            canRetry = canRetry,
                            onTryAgain = onTryAgain,
                        )
                    }
                }
            }

            if (hasPendingBubble && pendingSend != null) {
                val pendingKey = "pending-${pendingSend.id}"
                item(key = pendingKey) {
                    anchorTrailing(pendingKey)
                    Box(roomModifier(pendingKey)) {
                        OwnerBubble(
                            pendingSend.text,
                            Modifier.reportHeight(if (pendingKey == lastOwnerKey) { h -> answerRoom.recordOwnerBubbleHeight(pendingKey, h) } else null),
                        )
                    }
                }
            }

            if (showLiveRow) {
                item(key = "live-reply") {
                    anchorTrailing("live-reply")
                    Box(roomModifier("live-reply")) {
                        if (streamingReply.isNotEmpty()) {
                            MarkdownWords(streamingReply, isAnswer = true, isLive = true)
                        } else {
                            ShimmerText(
                                text = "Thinking…",
                                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OwnerBubble(text: String, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val design = LocalDesign.current
    Box(
        modifier
            .fillMaxWidth()
            .padding(start = design[DesignBasic.OwnerInset].dp),
        contentAlignment = Alignment.CenterEnd,
    ) {
        BasicText(
            text,
            Modifier
                .clip(RoundedCornerShape(Brand.block))
                .background(brand.tint)
                .padding(
                    horizontal = design[DesignBasic.OwnerHorizontalPadding].dp,
                    vertical = design[DesignBasic.OwnerVerticalPadding].dp,
                ),
            style = body(brand.ink).sized(
                design[DesignBasic.OwnerSize],
                design[DesignBasic.OwnerLineSpacing],
                design[DesignBasic.OwnerWeight],
            ),
        )
    }
}

@Composable
private fun ModelReplyRow(
    message: PluginChatMessage,
    isLatest: Boolean,
    canRetry: Boolean,
    onTryAgain: () -> Unit,
) {
    val brand = Brand.current
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (message.text.isNotBlank()) {
            MarkdownWords(message.text, isAnswer = true, isLive = false)
        }
        when {
            message.isStopped -> {
                QuietNote("Stopped")
                if (isLatest && canRetry) {
                    Pill("Try again", primary = false, onClick = onTryAgain)
                }
            }
            message.isFailed -> {
                val reason = message.why?.trim()?.ifEmpty { null } ?: "Couldn't get a reply."
                BasicText(
                    reason,
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    style = body(brand.flag),
                )
                if (isLatest && canRetry) {
                    Pill("Try again", primary = false, onClick = onTryAgain)
                }
            }
        }
    }
}

@Composable
private fun UnavailableBanner(
    sentence: String,
    showDelete: Boolean,
    onDelete: () -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.block))
            .background(brand.card)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        BasicText(sentence, style = small(brand.muted))
        if (showDelete) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .clip(RoundedCornerShape(50))
                    .background(brand.tint)
                    .clickable(role = Role.Button, onClick = onDelete)
                    .padding(horizontal = 20.dp, vertical = 12.dp),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    "Delete",
                    style = heading(brand.flag).copy(textAlign = TextAlign.Center),
                )
            }
        }
    }
}

@Composable
private fun PluginChatComposer(
    text: String,
    onTextChange: (String) -> Unit,
    placeholder: String,
    isReplying: Boolean,
    isStopping: Boolean,
    canSend: Boolean,
    onSend: () -> Unit,
    onStop: () -> Unit,
) {
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .background(brand.tint, RoundedCornerShape(Brand.panel))
            .padding(start = 16.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        Box(
            Modifier
                .weight(1f)
                .padding(vertical = 14.dp),
        ) {
            if (text.isEmpty()) {
                BasicText(
                    placeholder,
                    style = body(brand.muted),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            BasicTextField(
                value = text,
                onValueChange = onTextChange,
                modifier = Modifier
                    .fillMaxWidth()
                    .semantics { contentDescription = placeholder },
                textStyle = body(brand.ink),
                maxLines = 8,
                cursorBrush = SolidColor(brand.ink),
            )
        }

        if (isReplying) {
            FilledIconButton(
                onClick = onStop,
                enabled = !isStopping,
                modifier = Modifier.padding(vertical = 2.dp),
            ) {
                Icon(painterResource(R.drawable.ic_stop), contentDescription = "Stop")
            }
        } else {
            FilledIconButton(
                onClick = onSend,
                enabled = canSend,
                modifier = Modifier.padding(vertical = 2.dp),
            ) {
                Icon(painterResource(R.drawable.ic_send), contentDescription = "Send")
            }
        }
    }
}

@Composable
private fun DeleteChatPrompt(
    onDelete: () -> Unit,
    onKeep: () -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier
            .fillMaxWidth()
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
            .padding(horizontal = 16.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        BasicText(
            "Delete this chat?",
            Modifier
                .padding(bottom = 4.dp)
                .semantics { heading() },
            style = heading(brand.ink).copy(textAlign = TextAlign.Center),
        )
        Box(
            Modifier
                .fillMaxWidth()
                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                .clip(RoundedCornerShape(50))
                .background(brand.tint)
                .clickable(role = Role.Button, onClick = onDelete)
                .padding(horizontal = 20.dp, vertical = 12.dp),
            contentAlignment = Alignment.Center,
        ) {
            BasicText("Delete", style = heading(brand.flag))
        }
        Box(
            Modifier
                .fillMaxWidth()
                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                .clip(RoundedCornerShape(50))
                .background(brand.tint)
                .clickable(role = Role.Button, onClick = onKeep)
                .padding(horizontal = 20.dp, vertical = 12.dp),
            contentAlignment = Alignment.Center,
        ) {
            BasicText("Keep", style = heading(brand.ink))
        }
    }
}

@Composable
private fun ModelPickerSheet(
    models: List<PluginChatModelChoice>,
    selectedId: String,
    onSelect: (PluginChatModelChoice) -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        BasicText(
            "Model",
            Modifier
                .padding(horizontal = 8.dp, vertical = 8.dp)
                .semantics { heading() },
            style = heading(brand.ink),
        )
        models.forEach { choice ->
            val isSelected = choice.id == selectedId
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .clip(RoundedCornerShape(Brand.control))
                    .background(if (isSelected) brand.card else Color.Transparent)
                    .selectable(
                        selected = isSelected,
                        role = Role.RadioButton,
                        onClick = { onSelect(choice) },
                    )
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    choice.name.ifBlank { choice.id },
                    modifier = Modifier.weight(1f).padding(end = 12.dp),
                    style = body(brand.ink),
                )
                if (isSelected) {
                    Icon(
                        painterResource(R.drawable.ic_tick),
                        contentDescription = null,
                        tint = brand.ok,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
        Spacer(Modifier.size(8.dp))
    }
}
