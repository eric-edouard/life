package com.ericedouard.life.voice

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietChip
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.springPress
import java.time.Instant
import kotlinx.coroutines.launch

@Composable
internal fun AllVoicesNamedView(onBackToChat: () -> Unit) {
    val brand = Brand.current
    val reducedMotion = isReducedMotion
    var bloomed by remember { mutableStateOf(reducedMotion) }
    LaunchedEffect(reducedMotion) {
        bloomed = true
    }
    val bloomScale by animateFloatAsState(
        targetValue = if (bloomed) 1f else 0.84f,
        animationSpec = Motion.riseSpec(),
        label = "voicesSettledScale",
    )
    val bloomAlpha by animateFloatAsState(
        targetValue = if (bloomed) 1f else 0f,
        animationSpec = Motion.standardSpec(),
        label = "voicesSettledAlpha",
    )
    Column(
        Modifier
            .fillMaxWidth()
            .padding(top = 48.dp)
            .graphicsLayer { alpha = bloomAlpha },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Box(
            Modifier
                .size(56.dp)
                .graphicsLayer {
                    scaleX = bloomScale
                    scaleY = bloomScale
                }
                .clip(CircleShape)
                .background(brand.ok.copy(alpha = 0.14f)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painter = painterResource(R.drawable.ic_tick),
                contentDescription = "All voices named",
                modifier = Modifier.size(24.dp),
                tint = brand.ok,
            )
        }
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            BasicText(
                "All voices named",
                style = headline(brand.ink).copy(textAlign = TextAlign.Center),
            )
            BasicText(
                "Nothing left waiting right now.",
                style = body(brand.muted).copy(textAlign = TextAlign.Center),
            )
        }
        Pill("Back to chat", primary = false, onClick = onBackToChat)
    }
}

@Composable
internal fun VoiceCardDeckContent(
    playback: PlaybackStore,
    clipAudio: ClipAudio,
    currentVoicePairingId: () -> String?,
    recordingPlay: RecordingPlayCoordinator,
    wantPictures: suspend (List<String>) -> Unit,
    pictureOf: (String) -> ImageBitmap?,
    card: RequestForOwner,
    leftOut: List<String>,
    clipJumpPage: Int,
    clipJumpToken: Int,
    clock: HisClock,
    now: Instant,
    action: ActionState,
    isQueued: Boolean,
    queuedLabel: String?,
    isRunning: Boolean,
    isConfirmed: Boolean,
    tappedOptionId: String?,
    selectedPartyRef: String?,
    onStartNaming: () -> Unit,
    onTakeOut: (VoiceMoment) -> Unit,
    onPutBack: () -> Unit,
    onCancelQueued: () -> Unit,
    onPickOption: (RequestForOwner.Option) -> Unit,
    onPickPerson: (Party) -> Unit,
) {
    val brand = Brand.current
    val enabled = !isRunning && !isConfirmed
    val allMoments = remember(card.ref, card.clips) { card.voiceMoments() }
    val keptMoments = remember(allMoments, leftOut) { allMoments.filter { !it.clip.isOf(leftOut) } }
    val totalClips = card.clips.size
    val leftOutCount = totalClips - keptMoments.size
    val subtitle = remember(card, clock, now) { voiceContextSubtitle(card, clock, now) }

    Column(
        Modifier
            .fillMaxWidth()
            .alpha(if (enabled || isConfirmed) 1f else 0.78f),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            BasicText(
                card.voiceQuestion(keptCount = keptMoments.size, totalCount = totalClips),
                style = headline(brand.ink),
            )
            if (subtitle.isNotEmpty()) {
                BasicText(subtitle, style = small(brand.muted))
            }
            card.voiceGuessReason?.let { why ->
                BasicText(why, style = small(brand.ai), modifier = Modifier.padding(top = 2.dp))
            }
        }

        if (keptMoments.isNotEmpty()) {
            VoiceClipPager(
                playback = playback,
                clipAudio = clipAudio,
                currentVoicePairingId = currentVoicePairingId,
                recordingPlay = recordingPlay,
                card = card,
                moments = keptMoments,
                leftOut = leftOut,
                leftOutCount = leftOutCount,
                jumpPage = clipJumpPage,
                jumpToken = clipJumpToken,
                isLocked = isQueued || !enabled,
                onTakeOut = onTakeOut,
                onPutBack = onPutBack,
            )
        }

        if (isQueued) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                QuietNote(
                    if (!queuedLabel.isNullOrBlank()) "$queuedLabel. Goes when your computer is back."
                    else "Goes when your computer is back.",
                )
                Pill("Cancel", primary = false, onClick = onCancelQueued)
            }
        } else {
            val quickCandidates = remember(card) { card.voiceQuickCandidates() }
            if (quickCandidates.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BasicText("Likely people", style = small(brand.muted))
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        quickCandidates.forEach { party ->
                            val pictureId = party.picture?.id
                            if (pictureId != null) {
                                LaunchedEffect(pictureId) { wantPictures(listOf(pictureId)) }
                            }
                            val isSelected = selectedPartyRef == party.ref
                            VoiceCandidateChip(
                                party = party,
                                picture = pictureId?.let(pictureOf),
                                isConfirmed = isSelected && isConfirmed,
                                isBusy = isSelected && isRunning,
                                isDimmed = (isRunning || isConfirmed) && !isSelected,
                                enabled = enabled,
                                onClick = { onPickPerson(party) },
                            )
                        }
                        NameSomeoneChip(
                            enabled = enabled,
                            isDimmed = isRunning || isConfirmed,
                            onClick = onStartNaming,
                        )
                    }
                }
            }

            val guessed = card.voiceGuessedOption
            val keptCountArg = if (leftOut.isEmpty()) null else keptMoments.size
            val secondary = remember(card) { card.voiceSecondaryOptions() }
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                guessed?.let { primary ->
                    val isMine = tappedOptionId == primary.id
                    VoiceAnswerPill(
                        label = card.voiceDisplayLabel(primary, isPrimary = true, keptCount = keptCountArg),
                        primary = true,
                        isBusy = isRunning && isMine,
                        isDone = isConfirmed && isMine,
                        isDimmed = (isRunning || isConfirmed || selectedPartyRef != null) && !isMine,
                        enabled = enabled,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { onPickOption(primary) },
                    )
                }
                if (secondary.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        secondary.forEach { option ->
                            val isMine = tappedOptionId == option.id
                            VoiceAnswerPill(
                                label = card.voiceDisplayLabel(option, isPrimary = false),
                                primary = false,
                                isBusy = isRunning && isMine,
                                isDone = isConfirmed && isMine,
                                isDimmed = (isRunning || isConfirmed || selectedPartyRef != null) && !isMine,
                                enabled = enabled,
                                onClick = { onPickOption(option) },
                            )
                        }
                    }
                }
            }
        }

        if (action is ActionState.Failed) {
            BasicText(action.failure.reason, style = small(brand.flag))
        }
    }
}

@Composable
private fun VoiceClipPager(
    playback: PlaybackStore,
    clipAudio: ClipAudio,
    currentVoicePairingId: () -> String?,
    recordingPlay: RecordingPlayCoordinator,
    card: RequestForOwner,
    moments: List<VoiceMoment>,
    leftOut: List<String>,
    leftOutCount: Int,
    jumpPage: Int,
    jumpToken: Int,
    isLocked: Boolean,
    onTakeOut: (VoiceMoment) -> Unit,
    onPutBack: () -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val reducedMotion = isReducedMotion
    val pagerState = rememberPagerState(initialPage = 0, pageCount = { moments.size })
    val safePage = pagerState.currentPage.coerceIn(0, (moments.size - 1).coerceAtLeast(0))

    // Follow programmatic jumps after taking out or putting back a voice clip.
    LaunchedEffect(jumpToken) {
        if (jumpToken > 0 && moments.isNotEmpty()) {
            val clamped = jumpPage.coerceIn(0, moments.lastIndex)
            if (reducedMotion) pagerState.scrollToPage(clamped) else pagerState.animateScrollToPage(clamped)
        }
    }

    // Stop playback whenever the user swipes to another clip or moments change.
    LaunchedEffect(pagerState.currentPage, card.ref, moments.size) {
        playback.stop()
    }

    val currentMoment = moments.getOrNull(safePage) ?: return
    val anyCanTakeOut = remember(card, moments, leftOut, isLocked) {
        !isLocked && moments.any { card.canTakeOut(it.clip, leftOut) }
    }
    val currentCanTakeOut = !isLocked && card.canTakeOut(currentMoment.clip, leftOut)

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Brand.block))
                .background(brand.tint)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            HorizontalPager(
                state = pagerState,
                userScrollEnabled = moments.size > 1 && !isLocked,
                key = { pageIndex -> moments.getOrNull(pageIndex)?.id ?: pageIndex },
                modifier = Modifier.fillMaxWidth(),
            ) { pageIndex ->
                val moment = moments[pageIndex]
                val source = remember(card.ref, moment.id, moment.clip) {
                    ReadAlongSource.fromClip(moment.clip)
                }
                ReadAlong(
                    source = source,
                    playback = playback,
                    clips = clipAudio,
                    pairingId = currentVoicePairingId,
                    coordinator = recordingPlay,
                    isDimmedBeforePlay = false,
                    isVoiceCard = true,
                )
            }

            if (anyCanTakeOut) {
                Box(Modifier.padding(start = 60.dp)) {
                    QuietChip(
                        label = "Different voice",
                        enabled = currentCanTakeOut,
                        onClick = {
                            playback.stop()
                            onTakeOut(currentMoment)
                        },
                    )
                }
            }

            if (moments.size > 1) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        moments.forEachIndexed { index, _ ->
                            val isActive = index == safePage
                            val width by animateDpAsState(
                                targetValue = if (isActive) ACTIVE_DOT_WIDTH_DP.dp else DOT_SIZE_DP.dp,
                                animationSpec = Motion.finiteSpec(Motion.riseSpec(), reducedMotion),
                                label = "clipDotWidth",
                            )
                            Box(
                                Modifier
                                    .clickable(role = Role.Button) {
                                        scope.launch {
                                            if (reducedMotion) pagerState.scrollToPage(index)
                                            else pagerState.animateScrollToPage(index)
                                        }
                                    }
                                    .padding(vertical = 8.dp)
                                    .semantics { contentDescription = "Moment ${index + 1} of ${moments.size}" },
                            ) {
                                Box(
                                    Modifier
                                        .width(width)
                                        .height(DOT_SIZE_DP.dp)
                                        .clip(CircleShape)
                                        .background(if (isActive) brand.ink else brand.muted.copy(alpha = 0.35f)),
                                )
                            }
                        }
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        BasicText(
                            "${safePage + 1} / ${moments.size}",
                            style = small(brand.muted).copy(
                                fontWeight = FontWeight.SemiBold,
                                fontFeatureSettings = "tnum",
                            ),
                        )
                        PagerArrowButton(
                            iconRes = R.drawable.ic_back,
                            label = "Previous moment",
                            enabled = safePage > 0,
                            onClick = {
                                scope.launch {
                                    val target = (safePage - 1).coerceAtLeast(0)
                                    if (reducedMotion) pagerState.scrollToPage(target)
                                    else pagerState.animateScrollToPage(target)
                                }
                            },
                        )
                        PagerArrowButton(
                            iconRes = R.drawable.ic_chevron_right,
                            label = "Next moment",
                            enabled = safePage < moments.lastIndex,
                            onClick = {
                                scope.launch {
                                    val target = (safePage + 1).coerceAtMost(moments.lastIndex)
                                    if (reducedMotion) pagerState.scrollToPage(target)
                                    else pagerState.animateScrollToPage(target)
                                }
                            },
                        )
                    }
                }
            }
        }

        AnimatedVisibility(
            visible = leftOutCount > 0,
            enter = fadeIn(Motion.standardSpec()),
            exit = fadeOut(Motion.standardSpec()),
        ) {
            Row(
                Modifier
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .clip(RoundedCornerShape(50))
                    .background(brand.tint)
                    .padding(start = 16.dp, end = if (isLocked) 16.dp else 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                BasicText(
                    "$leftOutCount left out",
                    style = small(brand.muted),
                )
                if (!isLocked) {
                    QuietChip(
                        label = "Put back",
                        enabled = true,
                        onClick = {
                            playback.stop()
                            onPutBack()
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun PagerArrowButton(
    iconRes: Int,
    label: String,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Box(
        Modifier
            .size(32.dp)
            .clip(CircleShape)
            .background(brand.ink.copy(alpha = 0.08f))
            .alpha(if (enabled) 0.85f else 0.25f)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painter = painterResource(iconRes),
            contentDescription = null,
            modifier = Modifier.size(14.dp),
            tint = brand.ink,
        )
    }
}

@Composable
private fun VoiceCandidateChip(
    party: Party,
    picture: ImageBitmap?,
    isConfirmed: Boolean,
    isBusy: Boolean,
    isDimmed: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val interactionSource = remember { MutableInteractionSource() }
    val label = if (party.isOwner) "It’s me" else party.name
    Row(
        Modifier
            .springPress(interactionSource, enabled = enabled)
            .clip(RoundedCornerShape(50))
            .background(if (isConfirmed) brand.ok.copy(alpha = 0.16f) else brand.tint)
            .alpha(if (isDimmed) 0.45f else 1f)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(start = 8.dp, end = 16.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        when {
            isConfirmed -> Box(
                Modifier.size(28.dp).clip(CircleShape).background(brand.ok.copy(alpha = 0.18f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painter = painterResource(R.drawable.ic_tick),
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    tint = brand.ok,
                )
            }
            isBusy -> Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(16.dp), color = brand.ink, strokeWidth = 2.dp)
            }
            else -> Face(party.name, isOrganization = false, picture = picture, size = 28.dp)
        }
        BasicText(
            label,
            style = body(if (isConfirmed) brand.ok else brand.ink).copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun NameSomeoneChip(
    enabled: Boolean,
    isDimmed: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val interactionSource = remember { MutableInteractionSource() }
    Row(
        Modifier
            .springPress(interactionSource, enabled = enabled)
            .clip(RoundedCornerShape(50))
            .background(brand.tint)
            .alpha(if (isDimmed) 0.45f else 1f)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(
            painter = painterResource(R.drawable.ic_plus),
            contentDescription = null,
            modifier = Modifier.size(15.dp),
            tint = brand.ink,
        )
        BasicText(
            "Name someone",
            style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold),
        )
    }
}

@Composable
private fun VoiceAnswerPill(
    label: String,
    primary: Boolean,
    isBusy: Boolean,
    isDone: Boolean,
    isDimmed: Boolean,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val interactionSource = remember { MutableInteractionSource() }
    val bg: Color = when {
        isDone && primary -> brand.ok
        isDone -> brand.ok.copy(alpha = 0.16f)
        primary -> brand.ink
        else -> brand.tint
    }
    val fg: Color = when {
        isDone && primary -> brand.page
        isDone -> brand.ok
        primary -> brand.page
        else -> brand.ink
    }
    Box(
        modifier
            .springPress(interactionSource, enabled = enabled)
            .clip(RoundedCornerShape(50))
            .background(bg)
            .alpha(if (isDimmed) 0.45f else 1f)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (isBusy) {
                CircularProgressIndicator(Modifier.size(16.dp), color = fg, strokeWidth = 2.dp)
            } else if (isDone) {
                Icon(
                    painter = painterResource(R.drawable.ic_tick),
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = fg,
                )
            }
            BasicText(
                label,
                style = TextStyle(
                    fontFamily = Brand.sans,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 16.sp,
                    textAlign = TextAlign.Center,
                    color = fg,
                ),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

private const val DOT_SIZE_DP = 6
private const val ACTIVE_DOT_WIDTH_DP = 18
