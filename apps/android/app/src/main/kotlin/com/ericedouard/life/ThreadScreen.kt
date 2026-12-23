package com.ericedouard.life

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.connector.AskResult
import com.ericedouard.life.connector.Draft
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MainSessionLine
import com.ericedouard.life.connector.ThreadItem
import com.ericedouard.life.connector.ThreadPage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import java.util.UUID

/** Where the key of each tap of his is kept until Life answers it (`Store`, on disk). */
interface AnswerKeys {
    fun keyOf(pairingId: String, ref: String, option: String): String
    fun forget(pairingId: String, ref: String, option: String)
}

/**
 * His one thread with Life: what the screen holds and the three things it does (read, ask, answer). Everything belongs
 * to one pairing: once the phone is paired again the thread and what was under way are dropped, and an answer to a
 * call of the earlier pairing is ignored. A tap's answer key comes from `keys`, made once and kept until Life answers
 * it, so a retry after a dropped call, a rotation or a restart is the same tap, which Life answers once.
 */
class ThreadModel(private val api: () -> LifeAPI?, private val keys: AnswerKeys, private val scope: CoroutineScope) {
    var page by mutableStateOf<ThreadPage?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var asking by mutableStateOf<Asking?>(null)
        private set
    val answering = mutableStateMapOf<String, Answering>()

    /** The pairing what is held belongs to. */
    private var pairingId: String? = null
    private var askGeneration = 0L

    /** His words on their way: Life's latest line about them, or why they did not go. */
    data class Asking(val words: String, val key: String, val line: String, val failure: String? = null)

    sealed interface Answering {
        data object Sending : Answering
        data class Failed(val reason: String) : Answering
    }

    /** The connector of the pairing held now; another pairing than the last drops everything of the last. */
    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            page = null
            problem = null
            asking = null
            answering.clear()
        }
        return api
    }

    /** Whether `api`'s pairing is still the one held: an answer for another is dropped. */
    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    suspend fun refresh() {
        val api = current() ?: return
        try {
            val read = api.readLifeConversation()
            if (holds(api)) {
                page = read
                problem = null
            }
        } catch (e: LifeError) {
            if (holds(api)) problem = e.reason
        }
    }

    fun ask(words: String) {
        val api = current() ?: return
        // His words again after a failure are the same ask: the same key.
        val key = asking?.takeIf { it.words == words }?.key ?: UUID.randomUUID().toString()
        val generation = ++askGeneration
        asking = Asking(words, key, "Sending…")
        scope.launch {
            val lines = Channel<MainSessionLine>(Channel.UNLIMITED)
            val progress = launch {
                for (line in lines) {
                    if (holds(api) && askGeneration == generation) asking = asking?.copy(line = lineOf(line))
                }
            }
            val failure = try {
                val result = api.askLife(words, key) { lines.trySend(it) }
                (result as? AskResult.Error)?.what
            } catch (e: LifeError) {
                e.reason
            } finally {
                lines.close()
                progress.cancel()
            }
            progress.join()
            if (!holds(api) || askGeneration != generation) return@launch
            asking = if (failure == null) null else asking?.copy(failure = failure)
            refresh()
        }
    }

    /** His tap on `option` of card `ref`, `cardVersion` the card as the screen drew it when he tapped, never a newer read. */
    fun answer(ref: String, cardVersion: String?, option: String) {
        val api = current() ?: return
        if (answering[ref] == Answering.Sending) return
        // A card that changed is another answer: its key never brings back what became of the last one.
        val tap = "$option/$cardVersion"
        val key = keys.keyOf(api.pairingId, ref, tap)
        answering[ref] = Answering.Sending
        scope.launch {
            val outcome = try {
                val failure = api.answerRequestForOwner(ref, cardVersion, option, key).failure
                keys.forget(api.pairingId, ref, tap)
                failure
            } catch (e: LifeError) {
                // Not answered for sure: its key is kept, so trying again cannot answer twice.
                if (e is LifeError.StreamDropped || e is LifeError.Failed) "May have gone. ${e.reason}" else e.reason
            }
            if (!holds(api)) return@launch
            if (outcome == null) answering.remove(ref) else answering[ref] = Answering.Failed(outcome)
            refresh()
        }
    }

    private fun lineOf(line: MainSessionLine) = when (line) {
        is MainSessionLine.Status -> if (line.state == "queued") "Waiting for your last ask…" else "Life has it…"
        MainSessionLine.Thinking -> "Thinking…"
        is MainSessionLine.Step -> "${line.verb} ${line.what}…"
        is MainSessionLine.Words -> (asking?.line?.takeIf { !it.endsWith("…") } ?: "") + line.text
    }
}

/** The thread, newest at the bottom, with the ask field under it. Not paired with Life: one line and the way to pair. */
@Composable
fun ThreadScreen(model: ThreadModel, isPaired: Boolean, openPairing: () -> Unit, modifier: Modifier = Modifier) {
    val brand = Brand.current
    Column(modifier) {
        if (!isPaired) {
            Column(
                Modifier.weight(1f).fillMaxWidth().padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
            ) {
                BasicText("Pair this phone with Life to see your thread.", style = body(brand.ink))
                Pill("Pair with Life", primary = true, Modifier.fillMaxWidth(), onClick = openPairing)
            }
            return
        }
        val items = model.page?.items.orEmpty().sortedBy { it.at }
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            reverseLayout = true,
            contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            model.asking?.let { asking -> item(key = "asking") { Asking(asking) } }
            items(items.reversed(), key = { it.key }) { item ->
                when (item) {
                    is ThreadItem.Entry -> Entry(item)
                    is ThreadItem.OwnerRequest -> RequestCard(item, model.answering[item.ref]) { model.answer(item.ref, item.card?.cardVersion, it) }
                }
            }
            model.page?.opening?.let { opening ->
                val greeting = opening.greeting.takeIf { it.isNotEmpty() }
                val subtitle = opening.subtitle?.takeIf { it.isNotEmpty() }
                if (greeting != null || subtitle != null) {
                    item(key = "greeting") {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            greeting?.let { BasicText(it, style = title(brand.ink)) }
                            subtitle?.let { BasicText(it, style = body(brand.muted)) }
                        }
                    }
                }
            }
        }
        model.problem?.let { BasicText(it, Modifier.padding(horizontal = 20.dp), style = small(brand.flag)) }
        AskField(enabled = model.asking.let { it == null || it.failure != null }, onSend = model::ask)
    }
}

private val ThreadItem.key: String
    get() = when (this) {
        is ThreadItem.Entry -> "entry-$id"
        is ThreadItem.OwnerRequest -> "ask-$ref"
    }

/** His words in a quiet bubble on the right; Life's answer plain on the left. */
@Composable
private fun Entry(entry: ThreadItem.Entry) {
    val brand = Brand.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        entry.words?.let { Bubble(it) }
        when {
            entry.answer != null -> BasicText(entry.answer, style = body(brand.ink))
            entry.error != null -> BasicText(entry.error, style = body(brand.flag))
            else -> BasicText("Life is on it…", style = body(brand.muted))
        }
    }
}

@Composable
private fun Asking(asking: ThreadModel.Asking) {
    val brand = Brand.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Bubble(asking.words)
        BasicText(asking.failure ?: asking.line, style = body(if (asking.failure != null) brand.flag else brand.muted))
    }
}

@Composable
private fun Bubble(words: String) {
    val brand = Brand.current
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        BasicText(
            words,
            Modifier.widthIn(max = 300.dp).background(brand.tint, RoundedCornerShape(Brand.block)).padding(12.dp),
            style = body(brand.ink),
        )
    }
}

/**
 * A card Life asks him: its title, why, the draft exactly as it would go (in its dashed outline), and its one-tap
 * answers, the recommended one full width. Answers that take more (a time, a name) stay on the iPhone and the Mac.
 */
@Composable
private fun RequestCard(ask: ThreadItem.OwnerRequest, answering: ThreadModel.Answering?, answer: (String) -> Unit) {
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

/** A draft in its dashed outline, every field that goes out drawn as it goes: who from, to, cc, the subject, the
 * message it replies to, the words or the reaction. The translation is marked as never sent. */
@Composable
private fun DraftBlock(draft: Draft) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().dashedOutline(brand.muted).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        listOfNotNull(draft.to, draft.channel).takeIf { it.isNotEmpty() }?.let {
            BasicText(it.joinToString(" · "), style = small(brand.muted))
        }
        draft.from?.let { BasicText("From $it", style = small(brand.muted)) }
        draft.cc?.let { BasicText("Cc $it", style = small(brand.muted)) }
        draft.subject?.let { BasicText(it, style = heading(brand.ink)) }
        draft.quoted?.let { quoted ->
            val subject = quoted.subject?.let { " ($it)" }.orEmpty()
            BasicText(
                "${if (draft.reaction != null) "Reaction to" else "Reply to"} ${quoted.sender}$subject: \"${quoted.words}\"",
                style = small(brand.muted),
            )
        }
        draft.text?.let { BasicText(it, style = body(brand.ink)) }
        draft.reaction?.let { BasicText(it, style = title(brand.ink)) }
        draft.translation?.let { BasicText("Translation, not sent: $it", style = small(brand.muted)) }
        draft.sendBlocked?.let { BasicText(it, style = small(brand.flag)) }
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

/** The draft's dashed outline: the one outline Life draws. */
private fun Modifier.dashedOutline(color: Color) = drawBehind {
    drawRoundRect(
        color, cornerRadius = CornerRadius(Brand.control.toPx()),
        style = Stroke(width = 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 6f))),
    )
}

/** The ask field: his words to Life, sent with the button or not at all. */
@Composable
private fun AskField(enabled: Boolean, onSend: (String) -> Unit) {
    val brand = Brand.current
    var words by remember { mutableStateOf("") }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)
            .background(brand.tint, RoundedCornerShape(50)).padding(start = 18.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f).padding(vertical = 14.dp)) {
            if (words.isEmpty()) BasicText("Ask Life", style = body(brand.muted))
            BasicTextField(words, { words = it }, Modifier.fillMaxWidth(), textStyle = body(brand.ink), cursorBrush = SolidColor(brand.ink))
        }
        if (words.isNotBlank() && enabled) {
            Pill("Send", primary = true) {
                onSend(words.trim())
                words = ""
            }
        }
    }
}

/** A full pill: the primary one filled with ink, the others quiet. Labels of three words at most. */
@Composable
fun Pill(text: String, primary: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val brand = Brand.current
    Box(
        modifier
            .background(if (primary) brand.ink else brand.tint, RoundedCornerShape(50))
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(text, style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = if (primary) brand.page else brand.ink))
    }
}

fun body(color: Color) = TextStyle(fontFamily = Brand.sans, fontSize = 17.sp, lineHeight = 24.sp, color = color)
fun small(color: Color) = TextStyle(fontFamily = Brand.sans, fontSize = 14.sp, lineHeight = 20.sp, color = color)
fun heading(color: Color) = TextStyle(fontFamily = Brand.sans, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, color = color)
fun title(color: Color) = TextStyle(fontFamily = Brand.sans, fontWeight = FontWeight.SemiBold, fontSize = 28.sp, color = color)
