package com.ericedouard.life.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.connector.ThreadItem
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small

/**
 * A card Life asks him: its title, why, the draft exactly as it would go (in its dashed outline), and its one-tap
 * answers, the recommended one full width. Answers that take more (a time, a name) stay on the iPhone and the Mac.
 */
@Composable
fun RequestCard(ask: ThreadItem.OwnerRequest, answering: ThreadModel.Answering?, answer: (String) -> Unit) {
    val brand = Brand.current
    val card = ask.card
    Column(
        Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(Brand.block)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        BasicText(card?.title ?: card?.question ?: ask.ref, style = heading(brand.ink))
        card?.question?.takeIf { it != card.title }?.let { BasicText(it, style = body(brand.ink)) }
        card?.context?.let { BasicText(it, style = body(brand.muted)) }
        card?.draft?.let { DraftBlock(it) }
        if (!ask.isAnswerable || card == null) {
            val (words, isProblem) = closedWords(ask, answering)
            BasicText(words, style = small(if (isProblem) brand.flag else brand.muted))
            return@Column
        }
        when (answering) {
            ThreadModel.Answering.Sending -> BasicText("Sending…", style = small(brand.muted))
            is ThreadModel.Answering.Failed -> BasicText(answering.reason, style = small(brand.flag))
            null -> {}
        }
        if (!card.canSendHere) {
            BasicText("Review and send on iPhone or Mac", style = small(brand.muted))
        } else if (card.options.size > card.oneTapOptions.size) {
            BasicText("More answers on your iPhone or Mac", style = small(brand.muted))
        }
        val options = card.oneTapOptions
        val recommended = card.primaryOption
        recommended?.let { Pill(it.label, primary = true, Modifier.fillMaxWidth()) { answer(it.id) } }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            options.filter { it != recommended }.forEach {
                Pill(it.label, primary = false, modifier = Modifier.weight(1f)) { answer(it.id) }
            }
        }
    }
}

/** What a card he can no longer answer says, and whether it is a problem. Life's own record of the send comes first: he may
 * have sent it since from another device. Then why this phone's tap did not do what he asked. */
internal fun closedWords(ask: ThreadItem.OwnerRequest, answering: ThreadModel.Answering?): Pair<String, Boolean> = when {
    ask.isSendUnconfirmed -> "Not confirmed as sent. Check the chat." to true
    ask.card?.sent != null -> "Sent" to false
    answering is ThreadModel.Answering.Failed -> answering.reason to true
    else -> stateWords(ask.state) to false
}

private fun stateWords(state: String) = when (state) {
    "later" -> "Later"
    "answered" -> "Answered"
    "outdated" -> "No longer needed"
    "needs_you" -> "Open on your iPhone or Mac"
    else -> state.replace('_', ' ').replaceFirstChar(Char::uppercase)
}
