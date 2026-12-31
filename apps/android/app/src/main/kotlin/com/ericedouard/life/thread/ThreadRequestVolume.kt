package com.ericedouard.life.thread

import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.bankApp
import com.ericedouard.life.answers.cardWords
import com.ericedouard.life.answers.isAboutWho
import com.ericedouard.life.answers.isAdmin
import com.ericedouard.life.answers.isPurchase
import com.ericedouard.life.answers.isBrokenSetup
import com.ericedouard.life.answers.isPayment
import com.ericedouard.life.answers.isRecipientGuessed
import com.ericedouard.life.answers.isSignIn
import com.ericedouard.life.answers.leadContext
import com.ericedouard.life.answers.leadQuestion
import com.ericedouard.life.answers.needParts
import com.ericedouard.life.answers.overflowMenuOptions
import com.ericedouard.life.answers.payCode
import com.ericedouard.life.answers.showsInMainRow
import com.ericedouard.life.cards.RequestMediaGallery
import com.ericedouard.life.cards.activeVisual
import java.time.Instant
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/**
 * Available reading space in the Life thread, used by [ThreadRequestVolume] to size standalone and grouped request
 * density from content and viewport geometry rather than hardcoded count cutoffs (`#5466`).
 */
data class ThreadRequestSpace(
    val availableHeight: Double,
    val columnWidth: Double,
    val textScale: Double = 1.0,
) {
    val height: Double = max(240.0, availableHeight)
    val width: Double = max(220.0, columnWidth)
    val scale: Double = max(0.85, textScale)

    /** Vertical reading budget for immediately expanded requests within one arrival run. */
    val readingBudget: Double get() = max(240.0, height * 0.85)

    companion object {
        val STANDARD = ThreadRequestSpace(availableHeight = 640.0, columnWidth = 360.0, textScale = 1.0)
    }
}

/**
 * Pure presentation and stale-safeguard rules for rendering a request inline inside the Life thread (`#5466`).
 * Keeps send eligibility, everyday non-draft action eligibility, long-content expansion, and proof/sign-in/closed
 * gating deterministic without duplicating `RequestCard`.
 */
sealed interface ThreadRequestPresentation {
    data class InlineDraft(
        val ref: String,
        val cardVersion: String,
        val title: String,
        val reason: String?,
        val recipientName: String,
        val channelName: String,
        val isMail: Boolean,
        val replacesOlder: Boolean,
        /** Long drafts collapse in standalone thread arrivals until expanded so clipped words can never be sent. */
        val needsExpansionBeforeApproval: Boolean,
        val collapsedPreview: String,
    ) : ThreadRequestPresentation

    data class InlineAction(
        val ref: String,
        val cardVersion: String,
        val kind: Kind,
        val title: String,
        val question: String?,
        val context: String?,
        val isMultiSelect: Boolean,
        val takesNote: Boolean,
        val hasOverflowActions: Boolean,
        val hasBankApp: Boolean,
        val hasPayCode: Boolean,
        val hasVisual: Boolean,
        /** Long standalone prose collapses until expanded in place so clipped details never authorize an answer. */
        val needsExpansionBeforeApproval: Boolean,
        val collapsedPreview: String,
    ) : ThreadRequestPresentation {
        enum class Kind { CHOICE, PAYMENT, LINK, PLACE, EVENT, CALL }
    }

    data object Row : ThreadRequestPresentation

    /** Action verb pill for collapsed or non-inline requests in the thread (`2026-12-25-thread-requests-vs-inline`, Variant A). */
    enum class Verb(val label: String) {
        START("Start"),
        CHOOSE("Choose"),
        REVIEW("Review"),
        ANSWER("Answer"),
        CHECK("Check"),
    }

    companion object {
        fun verb(ask: RequestThreadItem, presentation: ThreadRequestPresentation): Verb = when (presentation) {
            is InlineDraft -> Verb.REVIEW
            is InlineAction -> when (presentation.kind) {
                InlineAction.Kind.EVENT -> Verb.REVIEW
                InlineAction.Kind.PAYMENT -> Verb.CHECK
                InlineAction.Kind.CHOICE,
                InlineAction.Kind.LINK,
                InlineAction.Kind.PLACE,
                InlineAction.Kind.CALL,
                -> Verb.CHOOSE
            }
            Row -> {
                val card = ask.card
                when {
                    card == null -> Verb.CHECK
                    card.plugin != null -> Verb.REVIEW
                    card.isAboutWho -> Verb.ANSWER
                    card.draft != null || card.options.any { it.outgoing } -> Verb.REVIEW
                    else -> Verb.CHECK
                }
            }
        }
        const val MAX_IMMEDIATE_CHARACTERS = 280
        const val MAX_IMMEDIATE_BUBBLES = 2
        const val MAX_IMMEDIATE_NEWLINES = 4
        const val MAX_IMMEDIATE_ACTION_CHARACTERS = 360
        const val MAX_IMMEDIATE_ACTION_NEWLINES = 5

        private val ALLOWED_ACTION_GROUPS = setOf(
            RequestForOwnerGroup.AGENT_QUESTION,
            RequestForOwnerGroup.YOUR_MOVE,
            RequestForOwnerGroup.ENDING,
        )

        private val ALLOWED_ACTION_NEEDS = setOf(
            Need.Kind.ACCOUNT,
            Need.Kind.AMOUNT,
            Need.Kind.QR,
            Need.Kind.TEXT,
            Need.Kind.LINK,
            Need.Kind.PLACE,
            Need.Kind.APP,
            Need.Kind.EVENT,
            Need.Kind.CALL,
        )

        /**
         * Evaluates whether `ask` is safe and complete to render inline in the thread.
         * Keeps check-gated, proof-bound, review-file, context-picture, sign-in, admin, voice/people-naming,
         * closed, queued, discarded, and replaced requests on `CardRow`.
         */
        fun evaluate(
            ask: RequestThreadItem,
            latestRef: String,
            isWithdrawn: Boolean = false,
            isQueued: Boolean = false,
            isDiscarded: Boolean = false,
        ): ThreadRequestPresentation {
            val card = ask.card ?: return Row
            if (!ask.isAnswerable ||
                isWithdrawn ||
                isQueued ||
                isDiscarded ||
                latestRef != ask.ref ||
                card.plugin != null ||
                card.reviewFiles.isNotEmpty() ||
                card.replacedBy != null ||
                card.isBrokenSetup ||
                card.isPlan ||
                card.plan.isNotEmpty() ||
                card.options.any { it.ends != null || it.adds || it.looks } ||
                !RequestMediaGallery.contextPictures(card.ref, card.lifeLinks).isEmpty
            ) return Row

            val draft = card.draft
            return if (draft != null) evaluateDraft(card, draft) else evaluateNonDraft(card)
        }

        private fun evaluateDraft(card: RequestForOwner, draft: com.ericedouard.life.answers.Draft): ThreadRequestPresentation {
            if (draft.sendBlocked != null ||
                card.isRecipientGuessed ||
                card.networkIdentity?.isPartyGuessed == true ||
                card.activeVisual != null ||
                card.options.any { it.closes?.matterOutcome == Option.Closure.MatterOutcome.CLOSES_MATTER } ||
                card.needParts.isNotEmpty() ||
                card.clips.isNotEmpty() ||
                card.isSignIn ||
                card.isPurchase || card.isAdmin ||
                card.multiSelect ||
                card.options.any { it.verifiesOwner || it.unlocksHost || it.takes != null }
            ) return Row

            val draftAnswers = DraftAnswers(card.options, card.askAgainAt, card.isPayment)
            val shownIds = setOfNotNull(draftAnswers.send?.id, draftAnswers.discard?.id, draftAnswers.closes?.id) +
                draftAnswers.others.map { it.id } +
                draftAnswers.menu.map { it.id }
            val hasHiddenOption = draftAnswers.send == null ||
                card.options.any { option ->
                    !option.isPutOff &&
                        !(option.role == Option.Role.NOT_YET && (option.askAgainAt ?: card.askAgainAt) == null) &&
                        option.id !in shownIds
                }
            if (hasHiddenOption) return Row

            val recipientName = (card.head?.name ?: draft.to).trim()
            if (recipientName.isEmpty()) return Row
            val bubbles = draft.bubbleWords
            val hasOutgoingContent = bubbles.isNotEmpty() || draft.reaction != null || draft.files.isNotEmpty()
            if (!hasOutgoingContent) return Row

            val channelName = if (draft.isMail) "Mail" else (card.head?.network ?: NetworkName.of(draft.channel))
            val title = card.title.trim()
            val question = card.question.trim()
            val reason = card.leadContext(title) ?: question.takeIf { it.isNotEmpty() && it != title }
            val totalChars = bubbles.sumOf { it.length }
            val totalNewlines = bubbles.sumOf { b -> b.count { it == '\n' } }
            val needsExpansion = totalChars > MAX_IMMEDIATE_CHARACTERS ||
                bubbles.size > MAX_IMMEDIATE_BUBBLES ||
                totalNewlines > MAX_IMMEDIATE_NEWLINES
            val preview = bubbles.firstOrNull()?.trim()
                ?: draft.reaction
                ?: draft.files.firstOrNull()?.name
                ?: ""

            return InlineDraft(
                ref = card.ref,
                cardVersion = card.cardVersion,
                title = title,
                reason = reason,
                recipientName = recipientName,
                channelName = channelName,
                isMail = draft.isMail,
                replacesOlder = card.replaces != null,
                needsExpansionBeforeApproval = needsExpansion,
                collapsedPreview = preview,
            )
        }

        private fun evaluateNonDraft(card: RequestForOwner): ThreadRequestPresentation {
            if (card.group !in ALLOWED_ACTION_GROUPS ||
                card.isAboutWho ||
                card.isSignIn ||
                card.isPurchase || card.isAdmin ||
                card.isRecipientGuessed ||
                card.networkIdentity?.isPartyGuessed == true ||
                card.clips.isNotEmpty() ||
                card.computerHandoff != null ||
                card.options.any { it.closes?.matterOutcome == Option.Closure.MatterOutcome.CLOSES_MATTER }
            ) return Row

            if (!card.needs.all { it.kind in ALLOWED_ACTION_NEEDS }) return Row

            val hasUnsupportedOption = card.options.any { option ->
                option.outgoing ||
                    option.signsIn ||
                    option.runsAdmin ||
                    option.verifiesOwner ||
                    option.unlocksHost ||
                    option.showsComputer ||
                    option.role == Option.Role.SHOW_ON_COMPUTER ||
                    option.role == Option.Role.RUN_CHECK ||
                    option.role == Option.Role.UNKNOWN ||
                    (option.takes != null && option.takes != Option.Takes.NOTE) ||
                    (card.multiSelect && option.takes != null)
            }
            if (hasUnsupportedOption) return Row

            val visibleMain = card.options.filter { it.takes != Option.Takes.PERSON && card.showsInMainRow(it) }
            val overflow = card.overflowMenuOptions
            val shownIds = (visibleMain.map { it.id } + overflow.map { it.id }).toSet()
            val hasHiddenOption = card.options.any { option ->
                !option.isPutOff &&
                    !(option.role == Option.Role.NOT_YET && (option.askAgainAt ?: card.askAgainAt) == null) &&
                    option.id !in shownIds
            }
            if (hasHiddenOption) return Row
            if (card.multiSelect) {
                if (visibleMain.none { !it.plainNo }) return Row
            } else if (visibleMain.isEmpty() && overflow.isEmpty()) {
                return Row
            }

            val rawTitle = card.title.trim()
            val rawQuestion = card.question.trim()
            val title = rawTitle.ifEmpty { rawQuestion }
            if (title.isEmpty() && card.cardWords.isEmpty() && card.needParts.isEmpty()) return Row

            val kind = when {
                card.isPayment || card.payCode != null || card.bankApp != null -> InlineAction.Kind.PAYMENT
                card.needs.any { it.kind == Need.Kind.PLACE } -> InlineAction.Kind.PLACE
                card.needs.any { it.kind == Need.Kind.LINK || it.kind == Need.Kind.APP } -> InlineAction.Kind.LINK
                card.needs.any { it.kind == Need.Kind.EVENT } -> InlineAction.Kind.EVENT
                card.needs.any { it.kind == Need.Kind.CALL } -> InlineAction.Kind.CALL
                else -> InlineAction.Kind.CHOICE
            }

            val rawLeadQuestion = card.leadQuestion(title, drawsPeople = true)
            val rawLeadContext = if (card.activeVisual == null) card.leadContext(title) else null
            // Call cards in the chat show title, one shortened line of what to ask, the number, and answers; the rest stays on its page.
            val leadQuestion = if (kind == InlineAction.Kind.CALL) {
                (rawLeadQuestion ?: rawLeadContext)?.let(ThreadNotification::plainPreview)
            } else {
                rawLeadQuestion
            }
            val leadContext = if (kind == InlineAction.Kind.CALL) null else rawLeadContext
            val prose = listOfNotNull(leadQuestion, leadContext).joinToString("\n\n")
            val needsExpansion = prose.length > MAX_IMMEDIATE_ACTION_CHARACTERS ||
                prose.count { it == '\n' } > MAX_IMMEDIATE_ACTION_NEWLINES
            val preview = leadContext?.let(ThreadNotification::plainPreview) ?: leadQuestion ?: title

            return InlineAction(
                ref = card.ref,
                cardVersion = card.cardVersion,
                kind = kind,
                title = title,
                question = leadQuestion,
                context = leadContext,
                isMultiSelect = card.multiSelect,
                takesNote = visibleMain.any { it.takes == Option.Takes.NOTE },
                hasOverflowActions = overflow.isNotEmpty(),
                hasBankApp = card.bankApp != null,
                hasPayCode = card.payCode != null,
                hasVisual = card.activeVisual != null,
                needsExpansionBeforeApproval = needsExpansion,
                collapsedPreview = preview,
            )
        }
    }
}

/**
 * Shared pure volume planner for contiguous request runs in [ThreadTimeline] (`#5466`).
 * Uses only existing wire relationships (`matter`, chat head/draft target, `agent`), existing urgency signals
 * (`deadline`, owner-marked `matter.important`), existing order, and viewport reading space.
 */
object ThreadRequestVolume {
    sealed interface Relationship {
        data class Matter(val id: String) : Relationship
        data class Chat(val network: String, val target: String) : Relationship
        data class Agent(val id: String) : Relationship
    }

    data class Item(
        val ask: RequestThreadItem,
        val presentation: ThreadRequestPresentation,
    )

    sealed interface Mode {
        data class Expanded(val requiresExpandGate: Boolean) : Mode
        data object Compact : Mode
        data object Row : Mode
    }

    sealed interface Header {
        data object Individual : Header
        data class SharedLead(val label: String?) : Header
        data object Omitted : Header
    }

    data class Entry(
        val ref: String,
        val presentation: ThreadRequestPresentation,
        val mode: Mode,
        val header: Header,
        val relationship: Relationship?,
        val estimatedHeight: Double,
        val isSoloOpen: Boolean = false,
    )

    private data class Urgency(
        val tier: Int,
        val deadline: Instant,
        val originalIndex: Int,
    ) : Comparable<Urgency> {
        override fun compareTo(other: Urgency): Int {
            if (tier != other.tier) return tier.compareTo(other.tier)
            val d = deadline.compareTo(other.deadline)
            return if (d != 0) d else originalIndex.compareTo(other.originalIndex)
        }

        companion object {
            fun of(card: RequestForOwner?, index: Int): Urgency {
                val deadline = card?.deadline
                return when {
                    deadline != null -> Urgency(0, deadline, index)
                    card?.matter?.important == true -> Urgency(1, Instant.MAX, index)
                    else -> Urgency(2, Instant.MAX, index)
                }
            }
        }
    }

    private data class Candidate(
        val index: Int,
        val item: Item,
        val relationship: Relationship?,
        val compactHeight: Double,
        val expandedHeight: Double,
        val urgency: Urgency,
    )

    /** Extracts the strongest existing structured relationship from wire fields alone. */
    fun relationship(card: RequestForOwner): Relationship? {
        card.matter?.id?.takeIf { it.isNotBlank() }?.let { return Relationship.Matter(it) }
        val chatId = card.networkIdentity?.chat?.trim()?.takeIf { it.isNotEmpty() }
            ?: card.head?.name?.trim()?.takeIf { it.isNotEmpty() }
            ?: card.draft?.to?.trim()?.takeIf { it.isNotEmpty() }
        if (chatId != null && (card.head != null || card.draft != null || card.networkIdentity?.chat != null)) {
            val network = card.head?.network?.trim()?.ifEmpty { null }
                ?: card.networkIdentity?.network?.trim()?.ifEmpty { null }
                ?: card.draft?.channel?.trim()?.ifEmpty { null }
                ?: "chat"
            return Relationship.Chat(network.lowercase(), chatId.lowercase())
        }
        card.agent?.takeIf { it.isNotBlank() }?.let { return Relationship.Agent(it) }
        return null
    }

    /**
     * Shared user-facing label when every item in a multi-item run belongs to the same named Matter or chat.
     * Never surfaces internal agent IDs or system names.
     */
    fun sharedRelationshipLabel(asks: List<RequestThreadItem>): String? {
        if (asks.size < 2) return null
        val cards = asks.mapNotNull { it.card }
        if (cards.size != asks.size) return null
        val shared = relationship(cards.first()) ?: return null
        if (!cards.all { relationship(it) == shared }) return null
        return when (shared) {
            is Relationship.Matter -> cards.firstNotNullOfOrNull { it.matter?.name?.trim()?.takeIf(String::isNotEmpty) }
            is Relationship.Chat -> cards.firstNotNullOfOrNull {
                (it.head?.name ?: it.draft?.to)?.trim()?.takeIf(String::isNotEmpty)
            }
            is Relationship.Agent -> null
        }
    }

    /** Plans display density and `From Life` header grouping for one contiguous run while preserving input order. */
    fun plan(
        items: List<Item>,
        otherRowsCount: Int = 0,
        isIndependentRun: Boolean = false,
        space: ThreadRequestSpace = ThreadRequestSpace.STANDARD,
    ): List<Entry> {
        if (items.isEmpty()) return emptyList()
        val candidates = items.mapIndexed { index, item ->
            val card = item.ask.card
            Candidate(
                index = index,
                item = item,
                relationship = card?.let(::relationship),
                compactHeight = compactHeight(item.presentation, space),
                expandedHeight = expandedHeight(item.ask, item.presentation, space),
                urgency = Urgency.of(card, index),
            )
        }
        val expanded = selectExpandedIndices(candidates, otherRowsCount, space)
        val modes = candidates.map { candidate ->
            when (val p = candidate.item.presentation) {
                is ThreadRequestPresentation.InlineDraft ->
                    if (candidate.index in expanded) Mode.Expanded(p.needsExpansionBeforeApproval) else Mode.Compact
                is ThreadRequestPresentation.InlineAction ->
                    if (candidate.index in expanded) Mode.Expanded(p.needsExpansionBeforeApproval) else Mode.Compact
                ThreadRequestPresentation.Row -> Mode.Row
            }
        }
        val headers = assignHeaders(candidates, modes, isIndependentRun)
        val openCount = candidates.count { it.item.ask.isAnswerable } + otherRowsCount
        return candidates.map { candidate ->
            val mode = modes[candidate.index]
            Entry(
                ref = candidate.item.ask.ref,
                presentation = candidate.item.presentation,
                mode = mode,
                header = headers[candidate.index],
                relationship = candidate.relationship,
                estimatedHeight = if (mode is Mode.Expanded) candidate.expandedHeight else candidate.compactHeight,
                isSoloOpen = candidate.item.ask.isAnswerable && openCount == 1,
            )
        }
    }

    /**
     * Plans matter-page request density: the first inline-eligible request opens in place, every subsequent one folds
     * into a compact row with a chevron, and non-inline requests stay rows. Preserves input order verbatim.
     */
    fun planForMatter(items: List<Item>): List<Entry> {
        var didExpandFirst = false
        return items.map { item ->
            val mode = when (val p = item.presentation) {
                is ThreadRequestPresentation.InlineDraft -> if (!didExpandFirst) {
                    didExpandFirst = true
                    Mode.Expanded(p.needsExpansionBeforeApproval)
                } else {
                    Mode.Compact
                }
                is ThreadRequestPresentation.InlineAction -> if (!didExpandFirst) {
                    didExpandFirst = true
                    Mode.Expanded(p.needsExpansionBeforeApproval)
                } else {
                    Mode.Compact
                }
                ThreadRequestPresentation.Row -> Mode.Row
            }
            Entry(
                ref = item.ask.ref,
                presentation = item.presentation,
                mode = mode,
                header = Header.Omitted,
                relationship = item.ask.card?.let(::relationship),
                estimatedHeight = 0.0,
            )
        }
    }

    /**
     * Plans density across every contiguous [ThreadTimeline.Line.Card] run in [lines], breaking runs on turns and day
     * boundaries while preserving chronological order verbatim.
     */
    fun standalonePlan(
        lines: List<ThreadTimeline.Line>,
        latestRef: (String) -> String,
        ask: (String) -> RequestThreadItem?,
        isWithdrawn: (String) -> Boolean,
        isQueued: (String) -> Boolean,
        isDiscarded: (RequestThreadItem) -> Boolean,
        space: ThreadRequestSpace = ThreadRequestSpace.STANDARD,
    ): Map<String, Entry> {
        val planned = LinkedHashMap<String, Entry>()
        val run = mutableListOf<Item>()

        fun flush() {
            if (run.isEmpty()) return
            for (entry in plan(run, isIndependentRun = true, space = space)) {
                planned[entry.ref] = entry
            }
            run.clear()
        }

        for (line in lines) {
            if (line !is ThreadTimeline.Line.Card) {
                flush()
                continue
            }
            if (run.isNotEmpty() && line.day != null) flush()
            val liveRef = latestRef(line.card.ref)
            val live = ask(liveRef) ?: line.card
            val discarded = isDiscarded(live)
            val presentation = ThreadRequestPresentation.evaluate(
                ask = live,
                latestRef = liveRef,
                isWithdrawn = isWithdrawn(liveRef),
                isQueued = isQueued(liveRef),
                isDiscarded = discarded,
            )
            run += Item(ask = live, presentation = presentation)
        }
        flush()
        return planned
    }

    private fun selectExpandedIndices(
        candidates: List<Candidate>,
        otherRowsCount: Int,
        space: ThreadRequestSpace,
    ): Set<Int> {
        val eligible = candidates.filter { it.item.presentation != ThreadRequestPresentation.Row }
        if (eligible.isEmpty()) return emptySet()

        val budget = space.readingBudget
        val rowGap = 8.0
        val expandedGap = 20.0
        val compactRowsHeight = candidates.sumOf { it.compactHeight } +
            otherRowsCount * compactRowHeight(space) +
            max(0, candidates.size + otherRowsCount - 1) * rowGap
        var used = min(compactRowsHeight, budget * 0.5)
        val expanded = mutableSetOf<Int>()
        val expandedRelationships = mutableSetOf<Relationship>()

        fun incrementalCost(candidate: Candidate): Double =
            max(0.0, candidate.expandedHeight - candidate.compactHeight) + if (expanded.isEmpty()) 0.0 else expandedGap

        val ranked = eligible.sortedBy { it.urgency }
        val tierTotal = HashMap<Int, Int>()
        val tierRelCount = HashMap<Int, HashMap<Relationship, Int>>()
        for (candidate in ranked) {
            tierTotal[candidate.urgency.tier] = (tierTotal[candidate.urgency.tier] ?: 0) + 1
            candidate.relationship?.let { rel ->
                val map = tierRelCount.getOrPut(candidate.urgency.tier) { HashMap() }
                map[rel] = (map[rel] ?: 0) + 1
            }
        }

        val deferred = mutableListOf<Candidate>()
        for (candidate in ranked) {
            val tier = candidate.urgency.tier
            tierTotal[tier] = (tierTotal[tier] ?: 0) - 1
            candidate.relationship?.let { rel ->
                val map = tierRelCount[tier]
                if (map != null) map[rel] = (map[rel] ?: 0) - 1
            }
            val cost = incrementalCost(candidate)
            val rel = candidate.relationship
            if (rel != null && rel in expandedRelationships) {
                val remainingInTier = tierTotal[tier] ?: 0
                val remainingSameRel = tierRelCount[tier]?.get(rel) ?: 0
                if (remainingInTier > remainingSameRel) {
                    deferred += candidate
                    continue
                }
            }
            if (expanded.isEmpty() || used + cost <= budget) {
                used += cost
                expanded += candidate.index
                if (rel != null) expandedRelationships += rel
            }
        }

        for (candidate in deferred) {
            val cost = incrementalCost(candidate)
            if (used + cost <= budget) {
                used += cost
                expanded += candidate.index
            }
        }
        return expanded
    }

    private fun assignHeaders(
        candidates: List<Candidate>,
        modes: List<Mode>,
        isIndependentRun: Boolean,
    ): List<Header> {
        if (!isIndependentRun) return List(candidates.size) { Header.Omitted }
        if (candidates.size == 1) return listOf(Header.Individual)

        val allExpanded = modes.all { it is Mode.Expanded }
        val seenRelationships = mutableSetOf<Relationship>()
        val hasSharedRelationship = candidates.any { candidate ->
            val rel = candidate.relationship ?: return@any false
            !seenRelationships.add(rel)
        }
        if (allExpanded && !hasSharedRelationship) {
            return List(candidates.size) { Header.Individual }
        }
        val label = sharedRelationshipLabel(candidates.map { it.item.ask })
        return candidates.indices.map { if (it == 0) Header.SharedLead(label) else Header.Omitted }
    }

    private fun compactRowHeight(space: ThreadRequestSpace): Double = max(44.0, 48.0 * space.scale)

    private fun compactHeight(presentation: ThreadRequestPresentation, space: ThreadRequestSpace): Double =
        when (presentation) {
            is ThreadRequestPresentation.InlineDraft, is ThreadRequestPresentation.InlineAction ->
                max(44.0, 56.0 * space.scale)
            ThreadRequestPresentation.Row -> compactRowHeight(space)
        }

    private fun expandedHeight(
        ask: RequestThreadItem,
        presentation: ThreadRequestPresentation,
        space: ThreadRequestSpace,
    ): Double {
        val card = ask.card ?: return compactRowHeight(space)
        val lineHeight = 22.0 * space.scale
        val charsPerLine = max(18.0, (space.width - 32.0) / (8.2 * space.scale))
        return when (presentation) {
            is ThreadRequestPresentation.InlineDraft -> draftHeight(card, presentation, lineHeight, charsPerLine, space)
            is ThreadRequestPresentation.InlineAction -> actionHeight(card, presentation, lineHeight, charsPerLine, space)
            ThreadRequestPresentation.Row -> compactRowHeight(space)
        }
    }

    private fun draftHeight(
        card: RequestForOwner,
        info: ThreadRequestPresentation.InlineDraft,
        lineHeight: Double,
        charsPerLine: Double,
        space: ThreadRequestSpace,
    ): Double {
        var height = (if (space.scale >= 1.35) 96.0 else 56.0) * space.scale
        info.reason?.takeIf { it.isNotEmpty() }?.let { reason ->
            height += wrappedLines(reason, charsPerLine) * lineHeight + 12.0
        }
        card.draft?.let { draft ->
            val bubbleChars = max(14.0, (space.width * 0.72 - 28.0) / (8.0 * space.scale))
            for (bubble in draft.bubbleWords) {
                height += wrappedLines(bubble, bubbleChars) * lineHeight + 22.0
            }
            if (draft.quoted != null) height += 52.0 * space.scale
            if (draft.files.isNotEmpty()) height += draft.files.size * 44.0
            if (draft.reaction != null) height += 36.0
        }
        return height + 88.0
    }

    private fun actionHeight(
        card: RequestForOwner,
        info: ThreadRequestPresentation.InlineAction,
        lineHeight: Double,
        charsPerLine: Double,
        space: ThreadRequestSpace,
    ): Double {
        val headerLines = wrappedLines(info.title, max(14.0, charsPerLine - 8.0))
        var height = max(52.0, headerLines * lineHeight + 26.0) * min(space.scale, 1.4)
        info.question?.takeIf { it.isNotEmpty() }?.let { question -> height += wrappedLines(question, charsPerLine) * lineHeight + 8.0 }
        info.context?.takeIf { it.isNotEmpty() }?.let { context -> height += wrappedLines(context, charsPerLine) * lineHeight + 8.0 }
        if (info.hasVisual) height += 200.0
        for (part in card.needParts) {
            height += when (part) {
                is com.ericedouard.life.answers.NeedPart.Pay -> 160.0 + part.rows.size * 44.0 * space.scale
                is com.ericedouard.life.answers.NeedPart.Rows -> max(1, part.rows.size) * 44.0 * space.scale
                is com.ericedouard.life.answers.NeedPart.Event -> max(1, part.rows.size) * 44.0 * space.scale
                is com.ericedouard.life.answers.NeedPart.Amount -> 48.0 * space.scale
                is com.ericedouard.life.answers.NeedPart.Link,
                is com.ericedouard.life.answers.NeedPart.Dial,
                is com.ericedouard.life.answers.NeedPart.Code,
                -> 72.0
            }
        }
        if (info.hasBankApp) height += 52.0
        if (info.takesNote) height += 52.0
        val mainOptionCount = card.options.count { it.takes != Option.Takes.PERSON && card.showsInMainRow(it) }
        height += if (info.isMultiSelect) max(1, mainOptionCount) * 46.0 + 52.0 else max(1, (mainOptionCount + 1) / 2) * 52.0
        return height + 28.0
    }

    private fun wrappedLines(text: String, charsPerLine: Double): Double {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return 0.0
        return trimmed.split('\n').sumOf { paragraph -> max(1.0, ceil(paragraph.length / charsPerLine)) }
    }
}

/**
 * Pure row-local expansion and pinning state for an inline thread request (draft or action).
 * Preserves manual overrides across sibling changes and pins active local work open through `.Compact` flips.
 */
data class ThreadRequestRowState(
    val manualOverride: ManualOverride? = null,
    val isFullContentExpanded: Boolean = false,
    val isPinnedOpen: Boolean = false,
) {
    enum class ManualOverride { EXPANDED, COLLAPSED }

    fun isExpanded(plannedMode: ThreadRequestVolume.Mode, isBusy: Boolean, hasLocalState: Boolean): Boolean {
        if (isBusy) return true
        return when (manualOverride) {
            ManualOverride.EXPANDED -> true
            ManualOverride.COLLAPSED -> false
            null -> hasLocalState || isFullContentExpanded || isPinnedOpen || plannedMode is ThreadRequestVolume.Mode.Expanded
        }
    }

    fun showsCompactHeader(plannedMode: ThreadRequestVolume.Mode, isBusy: Boolean, hasLocalState: Boolean): Boolean {
        if (!isExpanded(plannedMode, isBusy, hasLocalState)) return true
        if (manualOverride != null) return true
        return plannedMode == ThreadRequestVolume.Mode.Compact && isPinnedOpen && !isBusy && !hasLocalState && !isFullContentExpanded
    }

    fun requiresExpandGate(plannedMode: ThreadRequestVolume.Mode, defaultGate: Boolean): Boolean {
        if (isFullContentExpanded || manualOverride == ManualOverride.EXPANDED) return false
        return if (plannedMode is ThreadRequestVolume.Mode.Expanded) plannedMode.requiresExpandGate else defaultGate
    }

    /** Toggles the compact header row; ignored while trying to collapse a busy request. */
    fun toggleCompact(plannedMode: ThreadRequestVolume.Mode, isBusy: Boolean, hasLocalState: Boolean): ThreadRequestRowState {
        val expanded = isExpanded(plannedMode, isBusy, hasLocalState)
        if (expanded && isBusy) return this
        return if (expanded) {
            copy(manualOverride = ManualOverride.COLLAPSED, isPinnedOpen = false)
        } else {
            copy(manualOverride = ManualOverride.EXPANDED)
        }
    }

    fun expandFullContent(): ThreadRequestRowState = copy(isFullContentExpanded = true)

    fun collapseFullContent(isBusy: Boolean, isEditing: Boolean = false): ThreadRequestRowState =
        if (isBusy || isEditing) this else copy(isFullContentExpanded = false, isPinnedOpen = false)

    /** Latches `isPinnedOpen` when local activity keeps an expanded row open through a `Compact` density flip. */
    fun syncLocalPin(plannedMode: ThreadRequestVolume.Mode, isBusy: Boolean, hasLocalState: Boolean): ThreadRequestRowState {
        if (plannedMode != ThreadRequestVolume.Mode.Compact) return this
        val shouldPin = (isBusy || hasLocalState || isFullContentExpanded) && isExpanded(plannedMode, isBusy, hasLocalState)
        return if (shouldPin) copy(isPinnedOpen = true) else this
    }

    /** A newer card version clears a prior manual collapse while keeping open/pinned state intact. */
    fun onCardVersionChanged(): ThreadRequestRowState =
        if (manualOverride == ManualOverride.COLLAPSED) copy(manualOverride = null) else this
}
