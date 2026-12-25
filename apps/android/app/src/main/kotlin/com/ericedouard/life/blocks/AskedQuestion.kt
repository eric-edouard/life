package com.ericedouard.life.blocks

/** One of Life's questions as it stands in the thread (`ThreadModel.questions`, mirrors iOS `AskedQuestion.swift`). */
data class AskedQuestion(
    val id: Int,
    val question: LifeBlock.Question.Asked,
    val state: State = State.Open,
    val delivery: Delivery = Delivery.Settled,
    /** The answer he gave before he opened it again. */
    val picked: String? = null,
    /** Asked alone: its answered line needs no name. */
    val isAlone: Boolean = true,
) {
    sealed interface State {
        data object Open : State
        data class Answered(val words: String) : State
        /** Life knows the answer, or it no longer matters: `how`, in its words. */
        data class Settled(val how: String?) : State
    }

    /** Where his tapped or written answer stands with Life. */
    sealed interface Delivery {
        /** Sent to Life and actively running (`entryId` is the row carrying live progress). */
        data class Working(val entryId: String) : Delivery
        /** Waiting offline to be sent. */
        data object Waiting : Delivery
        /** Life answered or settled this question. */
        data object Settled : Delivery
        /** Sending failed or was stopped. */
        data object Failed : Delivery
    }
}

/** Live progress snapshot for an in-flight question answer row. */
data class QuestionWorkingState(
    val line: String,
    val isCutOff: Boolean = false,
    val hasStreamedContent: Boolean = false,
)

/** What he can do with the questions of one answer: every tap sends immediately through `ThreadModel`. */
data class QuestionTurn(
    val asked: List<AskedQuestion>,
    /** Reads live progress for an in-flight answer row without coupling `blocks/` to `thread/`. */
    val workingState: ((entryId: String) -> QuestionWorkingState)? = null,
    /** True when the reply turn sits directly below this answer in the thread (no later turns in between). */
    val hasReplyDirectlyBelow: Boolean = false,
    val onAnswer: (question: Int, words: String) -> Unit = { _, _ -> },
    val onReopen: (question: Int) -> Unit = {},
    /** "Something else": the composer field takes his own words as the answer. */
    val onWriteOwn: (question: Int) -> Unit = {},
)

/** Pure UI state for `QuestionsBlock` (one open question at a time, brief tap flash, Change target, inline working line). */
internal data class QuestionsViewState(
    val opened: Int? = null,
    val filled: Pick? = null,
    val latest: Int? = null,
) {
    data class Pick(val question: Int, val answer: String)

    fun currentQuestion(asked: List<AskedQuestion>): Int? {
        filled?.let { return it.question }
        val waiting = asked.filter { it.state == AskedQuestion.State.Open }
        if (opened != null && waiting.any { it.id == opened }) return opened
        val after = latest ?: -1
        return (waiting.firstOrNull { it.id > after } ?: waiting.firstOrNull())?.id
    }

    fun changeableQuestion(asked: List<AskedQuestion>): Int? =
        latest ?: asked.lastOrNull { it.state is AskedQuestion.State.Answered }?.id

    /** Last in-flight answered question that carries the live working line directly beneath it whenever another
     * question stays open or the reply turn sits further down the thread. */
    fun inlineWorkingQuestionId(
        asked: List<AskedQuestion>,
        hasWorkingState: Boolean,
        hasReplyDirectlyBelow: Boolean,
    ): Int? {
        if (!hasWorkingState) return null
        val waiting = asked.any { it.state == AskedQuestion.State.Open }
        if (!waiting && hasReplyDirectlyBelow) return null
        val current = currentQuestion(asked)
        return asked.lastOrNull { item ->
            item.state is AskedQuestion.State.Answered &&
                item.id != current &&
                item.delivery is AskedQuestion.Delivery.Working
        }?.id
    }

    fun onOpen(questionId: Int): QuestionsViewState = copy(opened = questionId)
    fun onAnswered(questionId: Int): QuestionsViewState = copy(opened = null, filled = null, latest = questionId)
}
