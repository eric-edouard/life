package com.ericedouard.life.thread

import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AskedQuestion
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.thread.ThreadEntry.Phase

/** Question/reply projection and answer submission helpers extracted from `ThreadModel`. */
private data class QuestionReplyRecord(
    val reply: Int,
    val words: String,
    val delivery: AskedQuestion.Delivery,
)

internal fun ThreadModel.doQuestions(entry: ThreadEntry): List<AskedQuestion> {
    if (entry.phase != Phase.Answered) return emptyList()
    val number = entry.entry ?: return emptyList()
    val asked = askedQuestions(entry)
    if (asked.isEmpty()) return emptyList()
    val answered = answersGiven(number, asked)
    val settled = entries.filter { (it.entry ?: 0) > number }
        .flatMap { LifeBlock.settledQuestions(it.answer.orEmpty()) }
        .filter { it.entry == number }
    // Life still holds it open, or its answer landed here and no read holds it yet.
    val mayWait = number in page?.openQuestions.orEmpty() || asks.any { it.entry == number }
    return asked.mapIndexedNotNull { at, question ->
        val given = answered[at]
        val (state, delivery) = when {
            reopenedQuestions[number]?.contains(at) == true -> AskedQuestion.State.Open to AskedQuestion.Delivery.Settled
            given != null -> AskedQuestion.State.Answered(given.first) to given.second
            else -> {
                val match = settled.lastOrNull { s ->
                    asked.size == 1 || s.name == null || s.name.equals(question.name, ignoreCase = true)
                }
                when {
                    match != null -> AskedQuestion.State.Settled(match.how) to AskedQuestion.Delivery.Settled
                    mayWait -> AskedQuestion.State.Open to AskedQuestion.Delivery.Settled
                    else -> return@mapIndexedNotNull null
                }
            }
        }
        AskedQuestion(
            id = at,
            question = question,
            state = state,
            delivery = delivery,
            picked = given?.first,
            isAlone = asked.size == 1,
        )
    }
}

private fun ThreadModel.answersGiven(
    number: Int,
    asked: List<LifeBlock.Question.Asked>,
): Map<Int, Pair<String, AskedQuestion.Delivery>> {
    val result = mutableMapOf<Int, Pair<String, AskedQuestion.Delivery>>()
    for (record in questionReplies(number)) {
        for ((at, words) in AskKey.questionAnswers(record.words, asked)) {
            result[at] = words to record.delivery
        }
    }
    return result
}

private fun askedQuestions(entry: ThreadEntry): List<LifeBlock.Question.Asked> =
    AnswerPart.of(entry.answer.orEmpty())
        .firstNotNullOfOrNull { (it as? AnswerPart.Block)?.block as? LifeBlock.Question }
        ?.asked
        .orEmpty()

private fun ThreadModel.deliveryForSharedReply(shared: Int?, own: AskedQuestion.Delivery): AskedQuestion.Delivery {
    if (shared == null) return own
    val owner = entries.firstOrNull { it.entry == shared } ?: return own
    return when (owner.phase) {
        Phase.Sending -> AskedQuestion.Delivery.Working(owner.id)
        Phase.Waiting -> AskedQuestion.Delivery.Waiting
        Phase.Answered -> AskedQuestion.Delivery.Settled
        Phase.Failed, Phase.Stopped -> AskedQuestion.Delivery.Failed
    }
}

/** His replies to entry `number`'s questions, first to last; not one he let go of before Life got it. */
private fun ThreadModel.questionReplies(number: Int): List<QuestionReplyRecord> {
    val activePending = asks.filter { it.phase != Phase.Stopped || it.entry != null }
    val heldIds = activePending.mapNotNull { it.entry }.toSet()
    val wireRecords = history.entries.mapNotNull { w ->
        if (w.id in heldIds || phone?.hasRetired(w) == true || activePending.any { it.isIn(w) }) return@mapNotNull null
        val parsed = AskKey.parseQuestion(w.askKey)?.takeIf { it.entry == number } ?: return@mapNotNull null
        val delivery = if (w.error != null) {
            AskedQuestion.Delivery.Failed
        } else {
            val own = if (w.answer == null) AskedQuestion.Delivery.Working(rowOf(w.id)) else AskedQuestion.Delivery.Settled
            deliveryForSharedReply(w.replyEntry, own)
        }
        QuestionReplyRecord(reply = parsed.reply, words = w.words.orEmpty(), delivery = delivery)
    }
    val pendingRecords = activePending.mapNotNull { p ->
        val parsed = AskKey.parseQuestion(p.key)?.takeIf { it.entry == number } ?: return@mapNotNull null
        val own = when (p.phase) {
            Phase.Sending -> AskedQuestion.Delivery.Working(p.id)
            Phase.Waiting -> AskedQuestion.Delivery.Waiting
            Phase.Answered -> AskedQuestion.Delivery.Settled
            Phase.Failed, Phase.Stopped -> AskedQuestion.Delivery.Failed
        }
        val delivery = if (own == AskedQuestion.Delivery.Failed) own else deliveryForSharedReply(p.replyEntry, own)
        QuestionReplyRecord(reply = parsed.reply, words = p.words, delivery = delivery)
    }
    return (wireRecords + pendingRecords).sortedBy { it.reply }
}

internal fun ThreadModel.doAnswerOpenQuestion(at: Int, entry: ThreadEntry, words: String): Boolean {
    val normalized = words.lines().joinToString(" ").trim()
    if (normalized.isEmpty()) return false
    current() ?: return false
    val number = entry.entry ?: return false
    if (questions(entry).none { it.id == at && it.state == AskedQuestion.State.Open }) return false
    val asked = askedQuestions(entry)
    val previous = answersGiven(number, asked)[at]
    val isGiven = previous?.first == normalized && previous.second != AskedQuestion.Delivery.Failed
    reopenedQuestions = reopenedQuestions.toMutableMap().apply {
        val remaining = this[number].orEmpty() - at
        if (remaining.isEmpty()) remove(number) else put(number, remaining)
    }
    if (answeringQuestion?.entry?.entry == number && answeringQuestion?.question == at) answeringQuestion = null
    if (isGiven) return true
    return sendQuestionAnswer(at, entry, number, asked, normalized) != null
}

internal fun ThreadModel.doAnswerOpenQuestion(entry: ThreadEntry, words: String): String? {
    val normalized = words.lines().joinToString(" ").trim()
    if (normalized.isEmpty()) return null
    current() ?: return null
    val number = entry.entry ?: return null
    if (questions(entry).none { it.id == 0 && it.state == AskedQuestion.State.Open }) return null
    val asked = askedQuestions(entry)
    reopenedQuestions = reopenedQuestions.toMutableMap().apply {
        val remaining = this[number].orEmpty() - 0
        if (remaining.isEmpty()) remove(number) else put(number, remaining)
    }
    if (answeringQuestion?.entry?.entry == number && answeringQuestion?.question == 0) answeringQuestion = null
    return sendQuestionAnswer(0, entry, number, asked, normalized)
}

private fun ThreadModel.sendQuestionAnswer(
    at: Int,
    entry: ThreadEntry,
    number: Int,
    asked: List<LifeBlock.Question.Asked>,
    normalized: String,
): String? {
    val askedTail = wordsBeforeQuestions(entry).orEmpty().takeLast(ThreadModel.ASKED_TAIL)
    val key = nextReplyKey(number)
    change { it.copy(asks = it.asks.filterNot { ask -> ask.key == key && ask.phase == Phase.Stopped && ask.entry == null }) }
    return begin(
        AskKey.questionWords(mapOf(at to normalized), asked),
        Composer.replying(threadInView(), number, entry.words, askedTail),
        key,
    )
}

private fun ThreadModel.nextReplyKey(number: Int): String {
    val activeKeys = asks.filter { it.phase != Phase.Stopped || it.entry != null }.map { it.key }
    val used = (activeKeys + history.entries.mapNotNull { it.askKey } + history.deletedKeys)
        .mapNotNull(AskKey::parseQuestion)
        .filter { it.entry == number }
        .maxOfOrNull { it.reply }
    return AskKey.question(number, reply = if (used == null) 0 else used + 1)
}

private fun wordsBeforeQuestions(entry: ThreadEntry): String? =
    AnswerPart.of(entry.answer.orEmpty())
        .takeWhile { (it as? AnswerPart.Block)?.block !is LifeBlock.Question }
        .filterIsInstance<AnswerPart.Words>()
        .lastOrNull()
        ?.markdown

internal fun ThreadModel.doQuestionText(at: Int, entry: ThreadEntry): String? {
    val asked = askedQuestions(entry)
    asked.getOrNull(at)?.question?.let { return it }
    return wordsBeforeQuestions(entry)?.split("\n\n")?.lastOrNull()
}
