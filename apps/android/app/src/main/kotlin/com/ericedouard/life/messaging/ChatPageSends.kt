package com.ericedouard.life.messaging

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch

/**
 * Outgoing typed-send stand-ins at the foot of a chat page (`ChatPageSends.swift` for M4):
 * dimmed while held/going, solid once sent until `sends.shown(messages)` drops them with no jump, and honest on failure
 * ("Try again" only when `canTryAgain` and reachable; never on "May have gone").
 */
@Composable
internal fun ChatPageSends(app: App, model: ChatPageModel, modifier: Modifier = Modifier) {
    val sends = app.chats.sends(model.target)
    if (sends.outgoing.isEmpty()) return
    val brand = Brand.current
    val list = app.chats.list.newest
    val isLifeOutOfReach = app.thread.outOfReachSince != null
    val sendsFromHere = list?.sendsFromHere
    val networks = list?.networks.orEmpty()

    Column(
        modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.End,
    ) {
        for (one in sends.outgoing) {
            val words = one.card.words.map { text ->
                text.ifEmpty { one.card.draft.files?.joinToString(", ") { it.name }.orEmpty() }
            }
            val landed = sends.landed(one.ref).coerceAtMost(words.size)
            val remaining = words.drop(landed)
            if (remaining.isEmpty()) continue
            val isPending = one.phase == ChatSends.Phase.Held || one.phase == ChatSends.Phase.Going
            val appName = model.chat?.openFor(one.card.chat.description)?.label?.removePrefix("Open in ")
            val confirmed = outgoingConfirmedCount(one.phase, words.size)
            Column(
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                remaining.forEachIndexed { offset, bubble ->
                    val index = landed + offset
                    val label = outgoingBubbleDescription(
                        bubble = bubble,
                        index = index,
                        phase = one.phase,
                        channel = one.card.draft.channel,
                        appName = appName,
                    )
                    val isBubblePending = isPending && index >= confirmed
                    Box(
                        Modifier
                            .widthIn(max = 290.dp)
                            .alpha(if (isBubblePending) 0.6f else 1f)
                            .background(brand.tint, RoundedCornerShape(18.dp))
                            .padding(horizontal = 14.dp, vertical = 9.dp)
                            .semantics { contentDescription = label },
                    ) {
                        BasicText(bubble, style = body(brand.ink))
                    }
                }
                when (val phase = one.phase) {
                    ChatSends.Phase.Held, ChatSends.Phase.Going -> BasicText("Sending…", style = small(brand.muted))
                    ChatSends.Phase.Sent -> BasicText("Sent", style = small(brand.muted))
                    is ChatSends.Phase.Ended -> {
                        val canSendOnChannel = MessagingReach.canSend(isLifeOutOfReach, sendsFromHere, networks, one.card.draft.channel)
                        val end = outgoingEndDisplay(
                            failure = phase.failure,
                            channel = one.card.draft.channel,
                            appName = appName,
                            canSendOnChannel = canSendOnChannel,
                        )
                        BasicText(end.text, style = small(brand.flag))
                        if (end.showRetry) {
                            Pill("Try again", primary = false) {
                                app.store.scope.launch { sends.tryAgain(one.id) }
                            }
                        }
                    }
                }
            }
        }
    }
}
