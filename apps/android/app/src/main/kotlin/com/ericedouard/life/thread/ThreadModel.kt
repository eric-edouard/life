package com.ericedouard.life.thread

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.ReadCache
import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AskedQuestion
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.spokenask.HeyLifeCueRouter
import com.ericedouard.life.thread.ThreadEntry.Phase
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * His one thread with Life (`LifeThread.swift`): Life's record of it, this phone's asks until the record holds them, and
 * their answers as they stream. An ask is on disk before it leaves and keeps one key through every repeat, so it is
 * asked once, however often the connection breaks. Everything belongs to one pairing: once the phone is paired again
 * the thread and what was under way are dropped, and an answer to a call of the earlier pairing is ignored.
 *
 * His answers to its cards are `answers`', which hears here whether Life can be reached. `reads` holds what was read
 * last, shown until Life answers again; `read` hears each page Life answers with, never a kept one, with its pairing.
 * Everything here runs on `scope`'s one thread.
 *
 * One read that failed says nothing yet when a page stands: it is tried again a second later.
 */
class ThreadModel(
    private val api: () -> LifeAPI?,
    val answers: Answers,
    private val scope: CoroutineScope,
    private val records: AnswerRecords,
    private val reads: ReadCache? = null,
    private val hasNetwork: () -> Boolean = { true },
    private val now: () -> Instant = Instant::now,
    private val pause: suspend (Long) -> Unit = { delay(it) },
    private val onSettingChanged: suspend (pairingId: String) -> Boolean = { true },
    private val showsHiddenInLife: () -> Boolean = { false },
    private val hiddenEpoch: () -> Long = { 0L },
    private val onLiveVoiceAct: (entry: Int) -> Unit = {},
    private val read: suspend (String, ThreadPage) -> Unit = { _, _ -> },
) {
    private val appliedSettings = AppliedSettingTracker(records)
    private val applyingSettings = mutableSetOf<String>()
    /** The newest page read: its entries and its cards. */
    var page by mutableStateOf<ThreadPage?>(null)
        private set
    /** The newest page read, overlaid with any local remainders synthesized between a partial stop and the next read. */
    val shownPage: ThreadPage? get() = knownPage?.let(::asHeLooks)
    /** The same with each draft his own message replaced as it ended, whatever he looks at: what an answer checks. */
    val knownPage: ThreadPage? get() = page?.withLocalRemainders(answers.localRemainders.value)

    private var isLookedAt by mutableStateOf(false)
    /** Each open draft as the last read had it. */
    private var openDrafts by mutableStateOf<Map<String, RequestThreadItem>>(emptyMap())

    /** Something that shows requests came in front of him, or left (`Shell`). */
    fun looks(isAt: Boolean) {
        isLookedAt = isAt
        openDrafts = openDrafts.filterKeys { page?.card(it)?.ownMessage == null }
    }

    /** How draft `ref` ended when his own message took its place while he looked. `shownPage` still gives the open card, so
     * nothing on screen moves; once he looks elsewhere it is the closed one. */
    fun replacedInView(ref: String): RequestThreadItem? =
        if (isLookedAt && ref in openDrafts) page?.card(ref)?.takeIf { it.ownMessage != null } else null

    /** `page` with each draft replaced in view as it stood. */
    fun asHeLooks(page: ThreadPage): ThreadPage {
        val standing = openDrafts.filterKeys { replacedInView(it) != null }
        return if (standing.isEmpty()) page else page.copy(cards = page.cards.map { standing[it.ref] ?: it })
    }

    private fun keepOpenDrafts(read: ThreadPage) {
        openDrafts = openDrafts.filterKeys { isLookedAt && read.card(it)?.ownMessage != null } +
            read.cards.filter { it.isAnswerable && it.card?.draft != null }.associateBy { it.ref }
    }

    private val matterRefs = mutableMapOf<String, List<String>>()
    /** The refs a matter's page lists: `shown`, as Life reads them now, and where it last stood each replaced in view. */
    fun withReplacedInView(shown: List<String>, matter: String): List<String> {
        val refs = shown.toMutableList()
        matterRefs[matter].orEmpty().forEachIndexed { place, ref ->
            if (ref !in refs && replacedInView(ref) != null) refs.add(minOf(place, refs.size), ref)
        }
        matterRefs[matter] = refs
        return refs
    }

    /** A read of the thread asked then landed (`Chats.readThread`). */
    var onRead: (askedAtMs: Long) -> Unit = {}
    /** The refs of the thread's rows on screen, top to bottom, read when he asks; none while it is not drawn (`ThreadScreen`). */
    var rowsInView: () -> List<String> = { emptyList() }
    /** The thread as it stands before him, sent with what he says or taps in it. */
    private fun threadInView() = AskedFrom(tab = THREAD_TAB, visible = rowsInView().takeLast(20).ifEmpty { null })
    var problem by mutableStateOf<String?>(null)
        private set
    /** How many pages Life has answered with: a page kept from before is none. */
    var pagesRead by mutableIntStateOf(0)
        private set
    private var failuresInARow by mutableIntStateOf(0)
    private var missedSince by mutableStateOf<Long?>(null)

    /** Since when Life cannot be reached (epoch milliseconds); null until a second read in a row failed, and once it
     * answers, with a page or a refusal. A 502 or a dropped answer in between is no sign it is back. */
    val outOfReachSince: Long? get() = missedSince.takeIf { failuresInARow > 1 }

    /** Out of reach because this phone has no network, not because the computer does not answer. As the last read, or the
     * network lost, had it: a network that is back says nothing until Life answers, or does not. */
    var outOfReachReason by mutableStateOf<OutOfReachReason?>(null)
        private set

    /** Why the page on screen is not the newest, when that is not Life out of reach. */
    val staleBecause: String? get() = problem.takeIf { page != null && failuresInARow > 1 && missedSince == null }

    /** The key of the last ask Life answered. */
    var answered by mutableStateOf<String?>(null)
        private set

    /** This phone's side of the thread: null while not paired. */
    private var phone by mutableStateOf<PhoneSide?>(null)
    private var history by mutableStateOf(History())
    private val asks: List<ThreadEntry> get() = phone?.asks.orEmpty()
    /** The row of an ask of this phone that Life's record took over, by Life's number. */
    private var rows by mutableStateOf(emptyMap<Int, String>())
    /** Confirmed write receipts keyed by `askKey`, kept until Life's record carries them (row A080). */
    private var receipts by mutableStateOf(emptyMap<String, MemoryReceipt>())
    /** Owner reactions given since the last read, by entry number (row A078). */
    private var reacted by mutableStateOf(emptyMap<Int, String>())
    /** Entries whose reaction the owner toggled off on screen (same emoji tapped again, row A078). */
    private var clearedReactions by mutableStateOf(emptySet<Int>())
    /** Per-entry monotonically increasing token so stale failures never roll back a newer reaction tap. */
    private val reactionTokens = mutableMapOf<Int, Int>()

    private fun ownerReactionFor(entryId: Int, base: String?): String? = when {
        entryId in reacted -> reacted[entryId]
        entryId in clearedReactions -> null
        else -> base
    }

    /** The answers under way, by row. */
    val live: Map<String, LiveAnswer> get() = streams
    private val streams = mutableStateMapOf<String, LiveAnswer>()

    /** Every exchange, oldest first; an agent's later replies are apart (`lateReplies`). */
    val entries: List<ThreadEntry> by derivedStateOf {
        val held = asks.mapNotNull { it.entry }.toSet()
        val recorded = history.entries.filter { it.follows == null && it.id !in held && asks.none { ask -> ask.isIn(it) } && phone?.hasRetired(it) != true }
        (recorded.map {
            val base = ThreadEntry.of(it, rowOf(it.id))
            val receipt = base.memoryReceipt ?: it.askKey?.let { key -> receipts[key] }
            base.copy(matter = phone?.matters?.get(it.id), memoryReceipt = receipt, ownerReaction = ownerReactionFor(it.id, base.ownerReaction))
        } + asks.map { ask ->
            ask.copy(ownerReaction = ask.entry?.let { num -> ownerReactionFor(num, ask.ownerReaction) } ?: ask.ownerReaction)
        }).sortedBy { it.at }
    }
    /** Whether or not the ask each answers is loaded; one to an ask he deleted goes with it. */
    private val lateReplies: List<ThreadEntry> by derivedStateOf {
        history.entries.filter { it.follows != null && it.follows !in history.deletedIds }.map {
            val base = ThreadEntry.of(it, rowOf(it.id))
            base.copy(ownerReaction = ownerReactionFor(it.id, base.ownerReaction))
        }
    }
    val timeline: ThreadTimeline by derivedStateOf { ThreadTimeline.of(entries, lateReplies, shownPage?.cards.orEmpty(), ZoneId.systemDefault()) }
    fun timelineWith(local: Map<String, Pair<RequestThreadItem, RequestThreadItem>>): ThreadTimeline =
        ThreadTimeline.of(entries, lateReplies, page?.withLocalRemainders(local)?.cards.orEmpty(), ZoneId.systemDefault())

    val isWorking: Boolean by derivedStateOf { entries.any { it.phase == Phase.Sending } }
    private var isLiveCompacting by mutableStateOf(false)
    /** Confirmed compaction in progress on the main session. */
    val isCompacting: Boolean get() = isLiveCompacting || page?.mainSession?.compacting == true
    val canStop: Boolean get() = stoppable != null
    /** The first ask still running, else the one Life runs that this phone did not send: its row and its key. */
    private val stoppable: Pair<String, String>?
        get() = asks.firstOrNull { it.phase == Phase.Sending && !isStopping(it.id) }?.let { it.id to it.key }
            ?: history.entries.lastOrNull { !it.isSettled && asks.none { ask -> ask.isIn(it) || ask.entry == it.id } }
                ?.takeUnless { isStopping(rowOf(it.id)) }?.let { record -> record.askKey?.let { rowOf(record.id) to it } }

    /** Whether he stopped this ask and Life has not ended it yet. */
    fun isStopping(row: String): Boolean = phone?.owedStops?.containsKey(row) == true

    /** The one message whose line says Life is at work: his newest still open. Words Life already said stay with the message they followed. */
    val working: ThreadEntry?
        get() = entries.lastOrNull {
            it.phase == Phase.Sending &&
                (isStopping(it.id) || it.id in streams || it.progress != null || (it.entry != null && it.at.isRecent()))
        }

    /** Whether Life is at work on something this phone does not hear, asked on another phone or before a restart: only
     * reading the thread again shows it move. Ten minutes with no new step, and it is left to the next read. */
    val isFollowing: Boolean get() = working?.let { it.id !in streams && (it.progress?.at ?: it.at).isRecent() } == true
    private fun Instant.isRecent() = isAfter(now().minusSeconds(FOLLOWED_SECONDS))

    /** What Life thinks he may say next, on the answer it was thought for alone. */
    private var suggestion by mutableStateOf<PromptSuggestion?>(null)
    val offeredSuggestion: String?
        get() = suggestion?.takeIf { offered ->
            entries.lastOrNull()?.let { it.phase == Phase.Answered && it.entry == offered.entry } == true && !isWorking
        }?.text

    /** The answer his next words reply to, until he sends or drops it. */
    var replyingTo by mutableStateOf<ThreadEntry?>(null)
    /** The question of an answer his next words answer ("Something else"), until he sends or drops it. */
    var answeringQuestion by mutableStateOf<QuestionReplyTarget?>(null)
    /** Answered or settled questions he opened again, by entry number. */
    private var reopenedQuestions by mutableStateOf<Map<Int, Set<Int>>>(emptyMap())

    /** Up to when he has read Life's words on this phone. */
    val readThrough: Instant? get() = phone?.readThrough

    /** Whether everything Life said since he last read is here: after days away the newest page alone leaves a gap above it,
     * which `loadEarlier` fills. Pages end by when he asked, and he reads by when Life answered: a day more covers an ask
     * still being answered when he last read. */
    val holdsAllUnread: Boolean get() {
        val read = readThrough ?: return true
        val before = cursor?.before ?: return true
        return runCatching { Instant.parse(before) }.getOrNull()?.let { it <= read.minus(Duration.ofDays(1)) } ?: false
    }

    /** Where the pages read so far end: a new one is a page more. */
    val earliestRead: HistoryCursor? get() = cursor

    /** He has read Life's words up to `through`: never past words this phone has not even loaded. */
    fun hasRead(through: Instant) {
        val side = phone ?: return
        if (side.readThrough?.let { through <= it } == true || !holdsAllUnread) return
        change { it.copy(readThrough = through) }
        save()
    }

    /** Where the thread is asked to go next, until it went. */
    var jump by mutableStateOf<Jump?>(null)
        private set
    private var jumps = 0L

    /** How many asks Life took from this phone, how many wait for it, how many answers began to show and how many asks failed: what the app says
     * and feels about them away from the thread. */
    var asksTaken by mutableIntStateOf(0)
        private set
    var asksHeld by mutableIntStateOf(0)
        private set
    var answersBegun by mutableIntStateOf(0)
        private set
    var answersLanded by mutableIntStateOf(0)
        private set
    var asksFailed by mutableIntStateOf(0)
        private set

    /** Whether older pages are left to read. */
    val hasEarlier: Boolean get() = cursor != null
    var isLoadingEarlier by mutableStateOf(false)
        private set
    private var cursor by mutableStateOf<HistoryCursor?>(null)
    /** Moved on when the newest page starts the older ones over: a page asked before it is dropped. */
    private var cursorTurn = 0
    private var hasScrolledBack = false
    private var headCursor: HistoryCursor? = null
    /** The entries read without a gap from the newest page back. */
    private var unbroken = emptySet<Int>()

    /** Whether the thread stands at its newest words, nothing moving (`ThreadScreen` says). */
    var isAtRest = true

    /** Whether the app is in front: behind, nothing is taken up again until he is back. */
    var isInFront = true
    private var isOpening = true
    private var lastPresence: Instant? = null
    /** Rows with a call under way: one each. */
    private val flying = mutableSetOf<String>()
    /** Rows waiting to be tried again by themselves. */
    private val pausing = mutableSetOf<String>()
    /** The asks this launch tried, by key: how one of them ends is news. */
    private val tried = mutableSetOf<String>()
    /** The asks he was told wait, by key: once each. */
    private val held = mutableSetOf<String>()
    /** The asks the flush under way tried; null while none is (`sendWaiting`). */
    private var flushed: MutableSet<String>? = null
    /** The Stops under way, by row, and those between two tries. */
    private val stops = mutableMapOf<String, Job>()
    private val pausingStops = mutableSetOf<String>()
    private var lostAsks = 0
    private var readTurn = 0L
    private var lastRead = 0L
    private var newestText: String? = null
    private val file = reads?.let(::HistoryFile)
    private var isRestored = false

    /** The connector of the pairing held now; another pairing than the last drops everything of the last. */
    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != phone?.pairingId) {
            startOver()
            phone = api?.pairingId?.let { PhoneSide.read(records, it) }
            // Cut off by the app's end: joined again under its key at the first read that finds Life.
            for (ask in asks) if (ask.phase == Phase.Sending) streams[ask.id] = LiveAnswer().apply { connection = LiveAnswer.Stage.Reconnecting }
        }
        return api
    }

    /** Whether `api`'s pairing is still the one held: an answer for another is dropped. */
    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    private fun startOver() {
        page = null; openDrafts = emptyMap(); matterRefs.clear(); problem = null; failuresInARow = 0; missedSince = null; outOfReachReason = null; isLiveCompacting = false
        history = History(); rows = emptyMap(); receipts = emptyMap(); reacted = emptyMap(); clearedReactions = emptySet(); reactionTokens.clear()
        streams.clear(); flying.clear(); pausing.clear(); tried.clear(); held.clear(); applyingSettings.clear()
        suggestion = null; replyingTo = null; answeringQuestion = null; reopenedQuestions = emptyMap(); jump = null
        asksTaken = 0; asksHeld = 0; answersBegun = 0; answersLanded = 0; asksFailed = 0
        cursor = null; headCursor = null; unbroken = emptySet(); hasScrolledBack = false; isLoadingEarlier = false
        cursorTurn++
        flushed = null; lostAsks = 0; newestText = null; isRestored = false; lastPresence = null
    }

    /** Clears revealed/hidden in-memory history and optionally disk caches while keeping unsent asks safe. */
    fun clearRevealedHistory(clearDisk: Boolean = true) {
        page = null
        openDrafts = emptyMap()
        matterRefs.clear()
        history = History()
        rows = emptyMap()
        suggestion = null
        newestText = null
        cursor = null
        headCursor = null
        unbroken = emptySet()
        hasScrolledBack = false
        cursorTurn++
        if (clearDisk) reads?.clear()
        isRestored = false
    }

    /** What the ask `entry`, not sent yet, waits for: Life itself, or only for Life to take the words before it. */
    fun waitsFor(entry: ThreadEntry): String {
        val isBehind = asks.takeWhile { it.id != entry.id }.any { it.phase == Phase.Sending && !isStopping(it.id) && streams[it.id]?.isTaken != true }
        return if (isBehind) "Goes after your message before it" else "Waiting for a connection"
    }

    // Reading

    /** Reads the thread again; false when it could not. What was read last stays on screen, on a failure too. */
    suspend fun refresh(): Boolean {
        val api = current() ?: return true
        restore(api)
        val turn = ++readTurn
        val readStarted = answers.beginRead()
        val askedAtMs = System.currentTimeMillis()
        val includeHidden = showsHiddenInLife()
        val epoch = hiddenEpoch()
        try {
            val text = api.readLifeConversationText(includeHidden = includeHidden)
            val newest = withContext(Dispatchers.Default) { LifeAPI.parseThread(text) }
            if (!holds(api) || epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return true
            pagesRead++
            problem = null
            failuresInARow = 0
            missedSince = null
            outOfReachReason = null
            answers.reached()
            // A read asked later already answered.
            if (turn < lastRead) return true
            lastRead = turn
            answers.saw(newest.cards, readStarted)
            keepOpenDrafts(newest)
            onRead(askedAtMs)
            // The same words change nothing, unless an ask of his still waits for its end.
            if (text != newestText || asks.isNotEmpty()) {
                newestText = text
                page = newest
                if (newest.mainSession?.compacting == false && !isWorking) isLiveCompacting = false
                suggestion = newest.suggestion
                seedCursor(newest)
                adopt(newest)
                if (!includeHidden && !showsHiddenInLife() && epoch == hiddenEpoch()) {
                    withContext(Dispatchers.IO) { reads?.write(api.pairingId, KEPT, text) }
                    file?.write(api.pairingId) { history }
                }
                if (!holds(api) || epoch != hiddenEpoch()) return true
            }
            read(api.pairingId, newest)
            sendWaiting(api)
            return true
        } catch (e: LifeError) {
            if (holds(api)) {
                problem = e.reason
                failuresInARow++
                // On every failure: a proxy's 502 while the computer is down came over a network this phone has again.
                when (e) {
                    LifeError.Unreachable -> {
                        val reason = if (!hasNetwork()) OutOfReachReason.Offline else OutOfReachReason.NotAnswering
                        outOfReachReason = reason
                        missedSince = missedSince ?: now().toEpochMilli()
                        // From the first miss: no send is offered on a doubt.
                        answers.lost(reason)
                    }
                    LifeError.UnknownPhone -> {
                        outOfReachReason = OutOfReachReason.UnknownPhone
                        missedSince = missedSince ?: now().toEpochMilli()
                        answers.lost(OutOfReachReason.UnknownPhone)
                    }
                    is LifeError.Refused -> {
                        outOfReachReason = null
                        missedSince = null
                    }
                    else -> {
                        if (!hasNetwork()) outOfReachReason = OutOfReachReason.Offline
                        else if (outOfReachReason == OutOfReachReason.Offline) outOfReachReason = OutOfReachReason.NotAnswering
                    }
                }
            }
            return false
        }
    }

    /** This phone lost its network: out of reach now, with no read to wait for. */
    fun lostNetwork() {
        if (current() == null) return
        missedSince = missedSince ?: now().toEpochMilli()
        failuresInARow = maxOf(failuresInARow, 2)
        outOfReachReason = OutOfReachReason.Offline
        answers.lost(OutOfReachReason.Offline)
    }

    /** What the phone kept, shown until Life answers. */
    private suspend fun restore(api: LifeAPI) {
        if (isRestored || reads == null) return
        isRestored = true
        val rawKept = withContext(Dispatchers.IO) { reads.read(api.pairingId, KEPT) }
        val kept = rawKept?.let { withContext(Dispatchers.Default) { runCatching { LifeAPI.parseThread(it) }.getOrNull() } }
        val older = file?.read(api.pairingId) ?: History()
        if (!holds(api)) return
        if (page == null) {
            page = kept
            kept?.let(::keepOpenDrafts)
            cursor = kept?.earlier
        }
        val seen = history.entries.map { it.id }.toSet()
        history = History((older.entries + kept?.entries.orEmpty()).associateBy { it.id }.values.filter { it.id !in seen } + history.entries)
            .forgetting(older).forgetting(history).sorted()
    }

    /** His Done or Later stands until Life says the reminder changed: a read begun before it can land after. */
    private fun Reminder?.isAnsweredSince(read: Reminder?) =
        this != null && read != null && state != Reminder.State.WAITING && read.state == Reminder.State.WAITING && read.revision <= revision

    /** A reminder has one ring on the thread, its newest, until it no longer matters: Life drops the others, and a page never says so. */
    private fun newestRings(entries: List<WireEntry>): List<WireEntry> {
        val newest = entries.filter { it.reminder != null }.groupBy { it.reminder!!.id }.mapValues { (_, rings) -> rings.maxOf { it.id } }
        return entries.filter { it.reminder == null || (newest[it.reminder.id] == it.id && !it.reminder.isOver(now())) }
    }

    private fun History.sorted() = copy(entries = entries.sortedBy { it.at })

    /** Takes in the newest page. An entry it lacks is only further back, never deleted: Life says what is (`deleted`). */
    private fun adopt(newest: ThreadPage) {
        val gone = History(deletedIds = newest.deleted.map { it.id }.toSet(), deletedKeys = newest.deleted.mapNotNull { it.askKey }.toSet())
        history = history.forgetting(gone)
        change { it.copy(asks = it.asks.filterNot { ask -> ask.key in history.deletedKeys || ask.entry in history.deletedIds }) }
        (streams.keys - asks.map { it.id }.toSet()).forEach(streams::remove)
        val known = history.entries.associateBy { it.id }
        // A read asked before Life answered can land after its answer came another way: what is settled stays so.
        val read = History(newest.entries).forgetting(history).entries.map { new ->
            known[new.id]?.takeIf { it.isSettled && !new.isSettled || it.reminder.isAnsweredSince(new.reminder) } ?: new
        }
        val ids = read.map { it.id }.toSet()
        val newestKnown = history.entries.lastOrNull()?.at
        history = history.copy(entries = newestRings(history.entries.filter { it.id !in ids } + read)).sorted()
        // Asked aloud since the last read: the thread goes to it, as to words sent here.
        val keys = asks.map { it.key }.toSet()
        if (newestKnown != null) read.filter {
            it.id !in known && it.at >= newestKnown && it.follows == null && (it.spoken != null || it.wakeStart != null) &&
                !it.words.isNullOrBlank() && it.askKey !in keys
        }.maxByOrNull { it.at }?.let { go(Jump.Target.Sent) }

        // Authoritative receipts stored on Life's records win over local ones; cache by askKey so refreshes keep them.
        val nextReceipts = receipts.toMutableMap()
        for (record in read) {
            val key = record.askKey
            val receipt = record.memoryReceipt
            if (key != null && receipt != null) nextReceipts[key] = receipt
        }
        receipts = nextReceipts

        for (ask in asks) {
            if (ask.id in flying) continue
            val record = read.firstOrNull { it.follows == null && (ask.isIn(it) || (it.id == ask.entry && (it.askKey == null || it.askKey == ask.key))) } ?: continue
            // Match receipt strictly by askKey (or take Life's authoritative stored receipt).
            val adoptedReceipt = record.memoryReceipt ?: record.askKey?.let { nextReceipts[it] }
            when {
                ask.phase == Phase.Answered -> if (record.isSettled) take(ask, record.id)
                // Life has it after all.
                ask.phase == Phase.Failed && ask.mayHaveGone -> take(ask, record.id)
                // His Stop never came, or came late: Life answered.
                ask.phase == Phase.Stopped && record.isSettled && record.error == null -> take(ask, record.id)
                // Its answer came by the record: the stream it was asked on had broken. Never by its words or its time.
                ask.isUnsettled && record.isSettled -> {
                    val hadBegun = streams.remove(ask.id)?.hasBegun == true
                    take(ask, record.id)
                    // One this launch never tried is history, not news.
                    if (ask.key !in tried) continue
                    if (record.error == LIFE_STOPPED) continue
                    if (record.error != null && !(record.words.isNullOrBlank() && HeyLifeCueRouter.isCalmWakeDismissal(record.error))) asksFailed++
                    else if (record.replyEntry == null) {
                        if (!hadBegun) answersBegun++
                        answersLanded++
                    }
                }
                ask.phase == Phase.Failed && record.error != null && (record.isBlocked || record.canContinue || record.failureAction != null || record.isVoiceUnverified) ->
                    update(ask.id) { ThreadEntry.of(record, it.id).copy(at = it.at, key = it.key, screen = it.screen, matter = it.matter, continues = it.continues, memoryReceipt = adoptedReceipt) }
                else -> update(ask.id) { it.copy(handed = record.handed, memoryReceipt = adoptedReceipt) }
            }
        }
        forgetEndedStops()
        save()
        drainNextQueuedAskIfIdle()
    }

    /** Lets go of the Stop of each row that ended. One of an ask this phone does not hold waits for Life's word. */
    private fun forgetEndedStops() {
        val owed = phone?.owedStops?.takeIf { it.isNotEmpty() } ?: return
        val left = owed.filter { (row, stop) ->
            val ask = asks.firstOrNull { it.id == row }
            val record = history.entries.firstOrNull { rowOf(it.id) == row }
            stop.key !in history.deletedKeys && (ask?.let { it.phase == Phase.Sending } ?: record?.let { !it.isSettled } ?: !stop.isConfirmed)
        }
        if (left.size != owed.size) change { it.copy(owedStops = left) }
    }

    /** Stops one under-way handed work row by entry and kind (`ask_life` `stop` + `handed`). Returns null on success, or an error line. */
    suspend fun stopHanded(rowId: String, kind: String): String? {
        val api = current() ?: return "Couldn't reach Life."
        val target = entries.firstOrNull { it.id == rowId } ?: return "Couldn't stop it."
        val number = target.entry ?: return "Couldn't stop it."
        return try {
            val result = api.stopHandedWork(number, kind)
            if (!holds(api)) return null
            if (result.done) {
                val outcome = result.outcome?.trim()?.ifEmpty { null } ?: "Stopped"
                fun List<Handed>.markStopped(): List<Handed> = map { h ->
                    if (h.kind == kind) h.copy(running = false, activity = "stopped", outcome = outcome, waiting = false, waitUntil = null)
                    else h
                }
                history = history.copy(
                    entries = history.entries.map { entry ->
                        if (entry.id == number) entry.copy(handed = entry.handed.markStopped()) else entry
                    },
                )
                update(rowId) { entry -> entry.copy(handed = entry.handed.markStopped()) }
                save()
                null
            } else {
                result.why ?: "Couldn't stop it."
            }
        } catch (e: LifeError) {
            e.message ?: "Couldn't reach Life."
        }
    }

    /** Life's record holds `ask` now, as its entry `entry`, in the same row. */
    /** "That was me" on a refused wake: Life runs the request in it, which arrives as an entry of its own a moment later. */
    suspend fun confirmVoice(rowId: String, start: Double, end: Double): Boolean {
        val api = current() ?: return false
        val number = entries.firstOrNull { it.id == rowId }?.entry ?: return false
        val newest = entries.maxOf { it.entry ?: 0 }
        val isAdded = api.confirmVoice(number, start, end)
        if (isAdded) scope.launch {
            repeat(15) {
                if (!holds(api) || !isInFront || entries.any { (it.entry ?: 0) > newest }) return@launch
                refresh()
                pause(2_000)
            }
        }
        return isAdded
    }

    /**
     * Owner reaction on an answer or late reply (row A078): never queued behind asks.
     * Resolves active pairing FIRST, searches both `entries` and `lateReplies`, rolls back on failure/refusal,
     * and reconciles successes with an authoritative `refresh()`.
     */
    fun react(rowId: String, emoji: String) {
        val api = current() ?: return
        val target = entries.firstOrNull { it.id == rowId }
            ?: lateReplies.firstOrNull { it.id == rowId }
            ?: return
        val number = target.entry ?: return
        val prevReacted = reacted[number]
        val wasCleared = number in clearedReactions
        val token = (reactionTokens[number] ?: 0) + 1
        reactionTokens[number] = token
        val next = toggleOwnerReaction(target.ownerReaction, emoji)
        if (next == null) {
            reacted = reacted - number
            clearedReactions = clearedReactions + number
        } else {
            clearedReactions = clearedReactions - number
            reacted = reacted + (number to next)
        }
        scope.launch {
            if (!holds(api)) return@launch
            val ok = api.reactToEntry(number, emoji)
            if (!holds(api) || reactionTokens[number] != token) return@launch
            if (!ok) {
                reacted = if (prevReacted != null) reacted + (number to prevReacted) else reacted - number
                clearedReactions = if (wasCleared) clearedReactions + number else clearedReactions - number
                return@launch
            }
            val refreshed = refresh()
            if (holds(api) && reactionTokens[number] == token && refreshed && next != null) {
                reacted = reacted - number
            }
        }
    }

    private fun take(ask: ThreadEntry, entry: Int) {
        rows = rows + (entry to ask.id)
        change { it.copy(asks = it.asks.filterNot { other -> other.id == ask.id }, matters = if (ask.matter == null) it.matters else it.matters + (entry to ask.matter)) }
    }

    private fun rowOf(entry: Int) = rows[entry] ?: "entry-$entry"

    /** The newest page starts the older ones over, unless he scrolled back and it still touches what he read. */
    private fun seedCursor(newest: ThreadPage) {
        val ids = newest.entries.map { it.id }.toSet()
        val touches = if (ids.isEmpty() || unbroken.isEmpty()) headCursor == newest.earlier else ids.any { it in unbroken }
        if (hasScrolledBack && touches) {
            unbroken = unbroken + ids
            return
        }
        if (cursor != newest.earlier) cursorTurn++
        cursor = newest.earlier
        headCursor = newest.earlier
        unbroken = ids
        hasScrolledBack = false
    }

    /** Reads the page before the oldest one, past at most ten with nothing in them (Life's pages are days, some quiet). */
    suspend fun loadEarlier() {
        val api = current() ?: return
        if (isLoadingEarlier) return
        isLoadingEarlier = true
        try {
            repeat(EMPTY_PAGES) {
                val from = cursor ?: return
                val turn = cursorTurn
                val includeHidden = showsHiddenInLife()
                val epoch = hiddenEpoch()
                val older = withContext(Dispatchers.Default) {
                    LifeAPI.parseThread(api.readLifeConversationText(from, includeHidden = includeHidden))
                }
                if (!holds(api) || turn != cursorTurn || cursor != from || epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return
                val known = history.entries.map { it.id }.toSet()
                val read = History(older.entries).forgetting(history).entries
                val ids = read.map { it.id }.toSet()
                unbroken = unbroken + ids
                history = history.copy(entries = history.entries.filter { it.id !in ids } + read).sorted()
                cursor = older.earlier
                hasScrolledBack = true
                if (!includeHidden && !showsHiddenInLife() && epoch == hiddenEpoch()) {
                    file?.write(api.pairingId) { history }
                }
                if (ids.any { it !in known }) return
            }
        } catch (_: LifeError) {
            // Pulled again, it is read again.
        } finally {
            if (holds(api)) isLoadingEarlier = false
        }
    }

    // Asking

    /** Follow-up messages queued behind an active turn, persisted in `PhoneSide`. */
    val queuedAsks: List<QueuedAsk> get() = phone?.queuedAsks.orEmpty()

    /** True while an ask is actively running or waiting offline ahead of queued follow-ups. One he stopped that has no
     * call out is never sent again, so nothing waits for it. */
    private val hasBlockingAsk: Boolean get() = entries.any { it.isUnsettled && !isLeftStopping(it) }
    private fun isLeftStopping(ask: ThreadEntry) = isStopping(ask.id) && ask.id !in flying && asks.any { it.id == ask.id }

    /** Queues a follow-up behind an active turn; sends immediately if Life is idle. */
    fun queueAsk(
        words: String,
        from: AskedFrom = AskedFrom(tab = THREAD_TAB),
        matter: String? = null,
        files: List<ThreadFile> = emptyList(),
    ): String? {
        current() ?: return null
        val said = words.trim()
        if (said.isEmpty() && files.isEmpty()) return null
        if (!hasBlockingAsk) {
            return ask(words, from = from, matter = matter, files = files)
        }
        val normalizedFrom = if (from == AskedFrom(tab = THREAD_TAB)) threadInView() else screenContextFor(from.open, from.tab, from.title, from.visible)
        val isPlainThreadAsk = normalizedFrom?.open == null && normalizedFrom?.title == null
        val reply = replyingTo?.takeIf { isPlainThreadAsk } ?: answeringQuestion?.entry?.takeIf { isPlainThreadAsk }
        val finalWords = if (normalizedFrom?.open != null && normalizedFrom.title != null && matter == null) {
            "About ${normalizedFrom.title}" + (if (said.isEmpty()) "" else ": $said")
        } else said
        val finalScreen = if (reply?.entry == null) normalizedFrom ?: AskedFrom(tab = THREAD_TAB)
        else Composer.replying(normalizedFrom ?: AskedFrom(), reply.entry, reply.words, reply.answer.orEmpty())
        val item = QueuedAsk(words = finalWords, files = files, from = finalScreen, matter = matter, at = now().truncatedTo(ChronoUnit.MILLIS))
        change { it.copy(queuedAsks = it.queuedAsks + item) }
        if (isPlainThreadAsk) {
            replyingTo = null
            answeringQuestion = null
        }
        save()
        return item.id
    }

    fun cancelQueuedAsk(id: String) {
        if (queuedAsks.none { it.id == id }) return
        change { it.copy(queuedAsks = it.queuedAsks.filterNot { q -> q.id == id }) }
        save()
    }

    fun takeQueuedAskForEdit(id: String): QueuedAsk? {
        val item = queuedAsks.firstOrNull { it.id == id } ?: return null
        change { it.copy(queuedAsks = it.queuedAsks.filterNot { q -> q.id == id }) }
        save()
        return item
    }

    fun sendQueuedAskNow(id: String) {
        val item = queuedAsks.firstOrNull { it.id == id } ?: return
        submitQueued(item)
    }

    fun drainNextQueuedAskIfIdle() {
        if (hasBlockingAsk) return
        val next = queuedAsks.firstOrNull() ?: return
        submitQueued(next)
    }

    private fun submitQueued(item: QueuedAsk) {
        if (item.words.isBlank() && item.files.isEmpty()) {
            change { it.copy(queuedAsks = it.queuedAsks.filterNot { q -> q.id == item.id }) }
            save()
            return
        }
        // Leave item queued if current() is null (disconnected/unpaired) so it is never silently lost.
        begin(item.words, item.from, item.key, matter = item.matter, files = item.files, removeQueuedId = item.id, at = item.at)
    }

    /** His words to Life, the files he sent up with them, or files alone. About a thing open on screen (`from.title`), they say so,
     * as on the iPhone; from the thread itself, what it shows him now. Null: nothing to send. */
    fun ask(
        words: String, from: AskedFrom = AskedFrom(tab = THREAD_TAB), matter: String? = null, continues: Int? = null, files: List<ThreadFile> = emptyList(),
        key: String = AskKey.written(), about: WireEntry.About? = null,
    ): String? {
        // First: another pairing drops what he was replying to.
        current() ?: return null
        val said = words.trim()
        if (said.isEmpty() && files.isEmpty()) return null
        val normalizedFrom = if (from == AskedFrom(tab = THREAD_TAB)) threadInView() else screenContextFor(from.open, from.tab, from.title, from.visible)
        val isPlainThreadAsk = normalizedFrom?.open == null && normalizedFrom?.title == null
        val reply = replyingTo?.takeIf { isPlainThreadAsk } ?: answeringQuestion?.entry?.takeIf { isPlainThreadAsk }
        val row = begin(
            if (normalizedFrom?.open != null && normalizedFrom.title != null && matter == null) "About ${normalizedFrom.title}" + (if (said.isEmpty()) "" else ": $said") else said,
            if (reply?.entry == null) normalizedFrom else Composer.replying(normalizedFrom ?: AskedFrom(), reply.entry, reply.words, reply.answer.orEmpty()),
            key, matter, continues, files, about = about,
        ) ?: return null
        if (isPlainThreadAsk) {
            replyingTo = null
            answeringQuestion = null
        }
        return row
    }

    /** The questions of `entry`'s answer as they stand, however much was said since (`LifeThread.questions(in:)`). */
    fun questions(entry: ThreadEntry): List<AskedQuestion> {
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

    private data class QuestionReplyRecord(
        val reply: Int,
        val words: String,
        val delivery: AskedQuestion.Delivery,
    )

    private fun answersGiven(number: Int, asked: List<LifeBlock.Question.Asked>): Map<Int, Pair<String, AskedQuestion.Delivery>> {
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

    private fun deliveryForSharedReply(shared: Int?, own: AskedQuestion.Delivery): AskedQuestion.Delivery {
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
    private fun questionReplies(number: Int): List<QuestionReplyRecord> {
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

    /** Whether he can tap any question in `entry`'s answer, however much was said since. */
    fun canAnswerQuestion(entry: ThreadEntry): Boolean =
        questions(entry).any { it.state == AskedQuestion.State.Open }

    /** His tap or written answer to question `at` of `entry`'s answer: sent immediately so Life begins working even
     * while other questions in the same block stay open. False when the question no longer waits. */
    fun answerOpenQuestion(at: Int, entry: ThreadEntry, words: String): Boolean {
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

    /** Single-question convenience overload returning the created ask row id. */
    fun answerOpenQuestion(entry: ThreadEntry, words: String): String? {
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

    private fun sendQuestionAnswer(
        at: Int,
        entry: ThreadEntry,
        number: Int,
        asked: List<LifeBlock.Question.Asked>,
        normalized: String,
    ): String? {
        val askedTail = wordsBeforeQuestions(entry).orEmpty().takeLast(ASKED_TAIL)
        val key = nextReplyKey(number)
        change { it.copy(asks = it.asks.filterNot { ask -> ask.key == key && ask.phase == Phase.Stopped && ask.entry == null }) }
        return begin(
            AskKey.questionWords(mapOf(at to normalized), asked),
            Composer.replying(threadInView(), number, entry.words, askedTail),
            key,
        )
    }

    /** He taps an answered line or "Not right?" on a settled one: the question opens again. */
    fun reopenQuestion(at: Int, entry: ThreadEntry) {
        val number = entry.entry ?: return
        reopenedQuestions = reopenedQuestions + (number to (reopenedQuestions[number].orEmpty() + at))
    }

    /** He leaves the thread: any answered question he opened again and left closes cleanly. */
    fun closeReopenedQuestions() {
        reopenedQuestions = emptyMap()
    }

    private fun nextReplyKey(number: Int): String {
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

    /** Question `at`'s own words, else the last paragraph before it, which asks it. */
    fun questionText(at: Int, entry: ThreadEntry): String? {
        val asked = askedQuestions(entry)
        asked.getOrNull(at)?.question?.let { return it }
        return wordsBeforeQuestions(entry)?.split("\n\n")?.lastOrNull()
    }

    private fun begin(
        words: String, screen: AskedFrom?, key: String, matter: String? = null, continues: Int? = null, files: List<ThreadFile> = emptyList(),
        removeQueuedId: String? = null, about: WireEntry.About? = null, at: Instant? = null,
    ): String? {
        val api = current() ?: return null
        val context = screen?.let { screenContextFor(it.open, it.tab, it.title, it.visible) }
        val entry = ThreadEntry(
            id = UUID.randomUUID().toString(), at = at ?: now().truncatedTo(ChronoUnit.MILLIS), phase = Phase.Sending, timeZone = ZoneId.systemDefault().id,
            words = words, files = files, key = key, matter = matter, continues = continues,
            screen = context, about = about ?: WireEntry.About.of(context) { page?.card(it) },
            answersQuestionsOf = AskKey.parseQuestion(key)?.entry,
        )
        suggestion = null
        change { side ->
            side.copy(
                asks = side.asks + entry,
                queuedAsks = if (removeQueuedId == null) side.queuedAsks else side.queuedAsks.filterNot { it.id == removeQueuedId },
            )
        }
        send(api, entry.id)
        return entry.id
    }

    /** The same words again, after Life couldn't answer: a new ask, unless Life may still hold the last one. */
    fun askAgain(row: String) {
        val api = current() ?: return
        val failed = entries.firstOrNull { it.id == row }?.takeIf { it.canAskAgain } ?: return
        if (asks.none { it.id == row }) {
            val entry = failed.entry ?: return
            change { it.copy(retiredEntries = it.retiredEntries + entry) }
            val about = failed.about
            ask(
                about?.own(failed.words) ?: failed.words,
                from = about?.let { AskedFrom(open = it.ref, tab = THREAD_TAB, title = it.title) } ?: AskedFrom(tab = THREAD_TAB),
                matter = failed.matter, files = failed.files, key = keyAgain(failed), about = about,
            )
            return
        }
        // A question's key may be another phone's answer, which stays.
        val retired = setOfNotNull(failed.key.takeUnless(AskKey::isQuestion))
        if (!failed.mayHaveGone) change { it.copy(retiredKeys = it.retiredKeys + retired, retiredEntries = it.retiredEntries + setOfNotNull(failed.entry)) }
        // A question's tap Life never replied to is still the answer to that question.
        val isUntaken = AskKey.isQuestion(failed.key) && failed.entry == null && !failed.isSpent
        update(row) {
            it.copy(
                phase = Phase.Sending, key = if (it.mayHaveGone || isUntaken) it.key else AskKey.again(it.key), entry = null, replyEntry = null,
                why = null, code = null, action = null, isVoiceUnverified = false, isSpent = false,
            )
        }
        send(api, row)
    }

    /** Takes up an ask cut while Life worked on it: new words naming it, so nothing it did runs twice. */
    fun continueAsk(row: String) {
        val cut = entries.firstOrNull { it.id == row }?.takeIf { it.isInterrupted } ?: return
        if (asks.any { it.continues == cut.entry && it.isUnsettled }) return
        ask("Continue", matter = cut.matter, continues = cut.entry, key = keyAgain(cut))
    }

    /** `entry`'s words again as a new ask, or going on with them. Life's record knows whether another phone tapped them. */
    private fun keyAgain(entry: ThreadEntry) = AskKey.again(entry.key.ifEmpty { history.entries.firstOrNull { it.id == entry.entry }?.askKey })

    private fun send(api: LifeAPI, row: String) {
        // He answered the thread as it stands: nothing in it is left to catch up on.
        ThreadUnread.lifeLastSpokeAt(timeline.lines)?.let(::hasRead)
        // Words before it still wait for Life: it goes after them.
        val isBehind = asks.any { it.id != row && it.isUnsettled && !isStopping(it.id) && it.id !in flying && streams[it.id]?.isTaken != true }
        go(Jump.Target.Sent)
        if (isBehind) update(row) { it.copy(phase = if (it.mayHaveGone) Phase.Sending else Phase.Waiting) }
        if (asks.any { it.id == row && it.phase == Phase.Sending }) streams.getOrPut(row) { LiveAnswer() }
        save()
        sendWaiting(api)
    }

    /** Lets go of an ask that waits for Life, which never got it. */
    fun drop(row: String) {
        if (row in flying || asks.none { it.id == row && it.phase == Phase.Waiting && !it.mayHaveGone }) return
        streams.remove(row)
        pausing -= row
        change { it.copy(asks = it.asks.filterNot { ask -> ask.id == row }) }
        save()
    }

    /** The ask in `row` is over by his Stop, on this phone's word: it never left, or Life took the Stop and has no answer. */
    private fun endStopped(row: String) {
        streams.remove(row)
        pausing -= row
        update(row) { it.copy(phase = Phase.Stopped, mayHaveGone = false) }
        change { it.copy(owedStops = it.owedStops - row) }
        save()
    }

    /** Stops the first ask still running, else the one Life runs that this phone did not send. */
    fun stop() {
        current() ?: return
        stoppable?.let { (row, key) -> stop(row, key) }
    }

    /** Stops the ask in `row`. */
    fun stop(row: String) {
        current() ?: return
        if (isStopping(row)) return
        val ask = asks.firstOrNull { it.id == row }
        when {
            ask?.phase == Phase.Waiting -> drop(row)
            ask != null -> if (ask.phase == Phase.Sending) stop(row, ask.key)
            else -> history.entries.firstOrNull { rowOf(it.id) == row && !it.isSettled }?.askKey?.let { stop(row, it) }
        }
    }

    /** His Stop on a notification, by the ask's key: whether Life confirmed it. Unconfirmed, it is still owed. */
    suspend fun stopNotified(key: String): Boolean {
        val api = current() ?: return false
        val row = asks.firstOrNull { it.key == key }?.id ?: history.entries.firstOrNull { it.askKey == key }?.let { rowOf(it.id) } ?: "stop-$key"
        if (!isStopping(row)) stop(row, key)
        stops[row]?.let { withTimeoutOrNull(NOTIFIED_STOP_MILLIS) { it.join() } }
        return holds(api) && phone?.owedStops?.get(row)?.isConfirmed != false
    }

    /** One that never left ends here. Any other may be with Life: its Stop is kept until Life confirms it, and its row says
     * "Stopping…" until then. */
    private fun stop(row: String, key: String) {
        val api = current() ?: return
        if (asks.any { it.id == row && !it.mayHaveGone } && row !in flying) return endStopped(row)
        // A try that waited to go is off; left here, it would hold the ask back if Life says it had ended already.
        pausing -= row
        change { it.copy(owedStops = it.owedStops + (row to OwedStop(key, now().truncatedTo(ChronoUnit.MILLIS)))) }
        save()
        sendStops(api)
    }

    /** Sends Life every Stop it has not confirmed, each until it does; one between two tries goes at once. */
    private fun sendStops(api: LifeAPI) {
        for ((row, stop) in phone?.owedStops.orEmpty()) {
            if (stop.isConfirmed || (stops[row]?.isActive == true && row !in pausingStops)) continue
            stops[row]?.cancel()
            pausingStops -= row
            stops[row] = scope.launch {
                var wait = 1_000L
                while (!sendStop(api, row) && isInFront && holds(api)) {
                    pausingStops += row
                    pause(wait)
                    pausingStops -= row
                    wait = minOf(wait * 2, LONGEST_PAUSE)
                }
            }
        }
    }

    /** One try of the Stop owed on `row`; false while it is still owed. */
    private suspend fun sendStop(api: LifeAPI, row: String): Boolean {
        val stop = phone?.owedStops?.get(row)?.takeUnless { it.isConfirmed } ?: return true
        val reply = api.askStop(AskRequest(stop = true, wroteAt = stop.at.takeIf { AskKey.isTapped(stop.key) }), stop.key)
        if (!holds(api) || !isStopping(row)) return true
        if (reply == null) return false
        if (reply.isDone) {
            change { it.copy(owedStops = it.owedStops + (row to stop.copy(isConfirmed = true))) }
            save()
            // Its stream says how it ended.
            if (row in flying) return true
        }
        // Life's record may already say: an answer that won the race, or an older computer that no longer has the turn.
        refresh()
        if (!holds(api) || !isStopping(row)) return true
        forgetEndedStops()
        val isHeld = asks.any { it.id == row && it.phase == Phase.Sending } && row !in flying
        when {
            !isStopping(row) -> save()
            reply.isDone -> if (isHeld) endStopped(row)
            // Its end is further back than the read: asked again under its key, Life only says it.
            reply.hasEnded -> { change { it.copy(owedStops = it.owedStops - row) }; save() }
            else -> return false
        }
        sendWaiting(api)
        return true
    }

    /** Whether an earlier ask under `ask`'s key still waits for its Stop, which would take this one too. */
    private fun isHeldByStop(ask: ThreadEntry) =
        phone?.owedStops.orEmpty().any { (row, stop) -> row != ask.id && stop.key == ask.key && !stop.isConfirmed }

    /** Sends what is still to go, in the order he wrote it, each once the one before is Life's: the one door of an ask. */
    private fun sendWaiting(api: LifeAPI) {
        sendStops(api)
        flushed?.let {
            // A try that failed just before this call is made once more, or it would hold back the words that came after it.
            it.retainAll(flying)
            return
        }
        val gone = mutableSetOf<String>()
        flushed = gone
        scope.launch {
            while (holds(api)) {
                // Those Life has hold back nothing; one of them whose connection was lost is joined again in its turn.
                val next = asks.firstOrNull { it.isUnsettled && !isStopping(it.id) && !isHeldByStop(it) && !(streams[it.id]?.isTaken == true && (it.id in flying || it.id in pausing || it.id in gone)) }?.id
                    ?: break
                // Under way another way, or out of reach again: what follows would only overtake it.
                if (next in flying || next in pausing || !gone.add(next)) break
                val taken = CompletableDeferred<Unit>()
                launch {
                    deliver(api, next) { taken.complete(Unit) }
                    taken.complete(Unit)
                }
                taken.await()
            }
            if (!holds(api)) return@launch
            flushed = null
            // What it held back waits, and says so.
            for (ask in asks) if (ask.phase == Phase.Sending && !ask.mayHaveGone && ask.id !in flying && !isStopping(ask.id)) {
                streams.remove(ask.id)
                update(ask.id) { it.copy(phase = Phase.Waiting) }
            }
            for (ask in asks) if (ask.phase == Phase.Waiting && held.add(ask.key)) asksHeld++
            save()
            drainNextQueuedAskIfIdle()
        }
    }

    /** One try of the ask in `row`, under its one key. `taken` runs at Life's first line about it. */
    private suspend fun deliver(api: LifeAPI, row: String, backoff: Long = 1_000, taken: () -> Unit = {}) {
        if (!holds(api)) return
        val ask = asks.firstOrNull { it.id == row }?.takeIf { it.isUnsettled && !isStopping(row) && !isHeldByStop(it) } ?: return
        if (!flying.add(row)) return
        pausing -= row
        tried += ask.key
        // On disk before it leaves: the app's end mid-call leaves an ask Life may have.
        update(row) { it.copy(phase = Phase.Sending, mayHaveGone = true) }
        save()
        val answer = streams.getOrPut(row) { LiveAnswer() }
        answer.attempt++
        if (answer.connection != null) answer.connection = LiveAnswer.Stage.Reconnecting
        val sent = phone?.changes.orEmpty()
        val request = AskRequest(
            catalog = com.ericedouard.life.blocks.LifeBlock.CATALOG,
            words = ask.words.ifEmpty { null }, files = ask.files.map { it.copy(size = null) }.ifEmpty { null },
            wroteAt = ask.at, screen = ask.screen?.let { screenContextFor(it.open, it.tab, it.title, it.visible) },
            matter = ask.matter, continues = ask.continues, phoneChanges = sent.ifEmpty { null },
        )
        val outcome: Result<Pair<AskResult, Boolean>> = coroutineScope {
            val lines = Channel<MainSessionLine>(Channel.UNLIMITED)
            val drawing = launch {
                var position = 0
                for (line in lines) {
                    if (!holds(api) || streams[row] !== answer) break
                    lostAsks = 0
                    if (!answer.isTaken) {
                        answer.isTaken = true
                        asksTaken++
                        if (isInFront) sendWaiting(api)
                    }
                    taken()
                    if (line is MainSessionLine.Thinking && line.entry != null) update(row) { it.copy(entry = line.entry) }
                    if (line is MainSessionLine.Compacting) isLiveCompacting = line.active
                    position++
                    // Each try hears every line again: only the ones after the last drawn are new.
                    if (position >= answer.lineCount) answer.connection = null
                    if (position <= answer.lineCount) continue
                    answer.lineCount = position
                    answer.draw(line)
                    if (answer.runs.isNotEmpty()) began(answer, row)
                }
            }
            try {
                val rawReply = api.askLife(request, ask.key) { lines.trySend(it) }
                Result.success(AskResult.parse(rawReply) to AppliedSettingTracker.replyHasSettingAct(rawReply))
            } catch (e: LifeError) {
                Result.failure(e)
            } finally {
                lines.close()
                drawing.join()
            }
        }
        flying -= row
        // Paired again, or he deleted it: nothing of it is drawn or kept.
        if (!holds(api) || streams[row] !== answer) return
        settle(api, row, ask.key, answer, outcome, sent, backoff, mayHaveGone = ask.mayHaveGone || answer.isTaken)
        if (asks.none { it.id == row && it.phase == Phase.Sending }) {
            streams.remove(row)
            change { it.copy(owedStops = it.owedStops - row) }
        }
        if (!isWorking) isLiveCompacting = false
        save()
        if (isInFront && asks.none { it.id == row && it.isUnsettled }) sendWaiting(api)
    }

    /** Refreshes settings once for a confirmed reply setting act, marking applied only after refresh succeeds on the same pairing. */
    private fun applySettingOnce(api: LifeAPI, changeId: String) {
        if (changeId.isBlank() || !holds(api)) return
        if (appliedSettings.hasApplied(api.pairingId, changeId)) return
        val inFlightKey = "${api.pairingId}|$changeId"
        if (!applyingSettings.add(inFlightKey)) return
        scope.launch {
            try {
                val ok = onSettingChanged(api.pairingId)
                if (ok && holds(api)) {
                    appliedSettings.markApplied(api.pairingId, changeId)
                }
            } finally {
                applyingSettings -= inFlightKey
            }
        }
    }

    /** `mayHaveGone`: Life may have the ask whatever this try met. Only its own result, which names its entry, says it ended. */
    private fun settle(
        api: LifeAPI, row: String, askKey: String, answer: LiveAnswer, outcome: Result<Pair<AskResult, Boolean>>,
        sent: List<PhoneChange>, backoff: Long, mayHaveGone: Boolean,
    ) {
        val isStopping = isStopping(row)
        val wasStopped = phone?.owedStops?.get(row)?.isConfirmed == true
        val error = outcome.exceptionOrNull()
        val parsed = outcome.getOrNull()
        when (val result = parsed?.first) {
            is AskResult.Reply -> {
                val receipt = MemoryReceipt.of(result.acts)
                val askKey = asks.firstOrNull { it.id == row }?.key
                if (receipt != null && askKey != null) receipts = receipts + (askKey to receipt)
                // One with no words of its own was answered on another message of his.
                update(row) {
                    it.copy(
                        phase = Phase.Answered, entry = result.entry, answer = result.text, answeredAt = now(), mayHaveGone = false,
                        replyEntry = if (result.text.isEmpty()) result.replyEntry else null,
                        memoryReceipt = receipt ?: it.memoryReceipt,
                        lifeReaction = result.reaction ?: it.lifeReaction,
                    )
                }
                if (result.text.isNotEmpty()) began(answer, row)
                if (asks.any { it.id == row && it.replyEntry == null }) answersLanded++
                // Life has the changes it carried; one noted meanwhile goes with his next words.
                change { it.copy(changes = it.changes - sent.toSet()) }
                if (parsed.second && askKey != null) applySettingOnce(api, askKey)
                if (isInFront && result.acts.any { it is MainSessionAct.LiveVoice }) onLiveVoiceAct(result.entry)
                scope.launch { refresh() }
            }
            is AskResult.Error if result.code != AskCode.SERVICE_UNREACHABLE -> end(row, wasStopped || result.what == LIFE_STOPPED, isQuiet = result.code == AskCode.WAKE_DISMISSED) {
                val isSpent = AskKey.isQuestion(it.key) && result.entry == null && result.code == null
                it.copy(
                    why = result.what, code = result.code, entry = result.entry, action = result.action, isSpent = isSpent,
                    mayHaveGone = mayHaveGone && result.entry == null && !isSpent,
                )
            }
            else -> when {
                error == LifeError.Unreachable && !wasStopped -> {
                    // Life may have it: the row stays, to stop or to hear once Life is back, never to let go.
                    if (mayHaveGone) answer.connection = LiveAnswer.Stage.Reconnecting
                    else update(row) { it.copy(phase = if (isStopping) Phase.Stopped else Phase.Waiting, mayHaveGone = false) }
                    readSoon(api)
                }
                error == null || error == LifeError.Unreachable || error is LifeError.StreamDropped || error is LifeError.TimedOut ->
                    if (wasStopped) end(row, true) { it.copy(mayHaveGone = mayHaveGone || error != LifeError.Unreachable) }
                    else if (!isStopping) takeUpAgain(api, row, answer, backoff)
                // An earlier try may be with Life: only its answer to the Stop ends this.
                isStopping && mayHaveGone && !wasStopped -> {}
                else -> end(row, wasStopped) {
                    it.copy(
                        why = if ((error as? LifeError.Refused)?.isInvalid == true) INVALID else (error as LifeError).reason,
                        code = null, action = null, mayHaveGone = mayHaveGone || (error is LifeError.Failed && error.hasGone),
                    )
                }
            }
        }
    }

    private fun end(row: String, wasStopped: Boolean, isQuiet: Boolean = false, why: (ThreadEntry) -> ThreadEntry) {
        update(row) { why(it).copy(phase = if (wasStopped) Phase.Stopped else Phase.Failed) }
        if (!wasStopped && !isQuiet) asksFailed++
        // Life's record says more of it: what it handed over, whether it can go on.
        scope.launch { refresh() }
    }

    /** Joins the same ask again after a pause, the thread read first: its answer may be there. A newer try, a stop or a
     * read that ended it lets this one go. */
    private fun takeUpAgain(api: LifeAPI, row: String, answer: LiveAnswer, backoff: Long) {
        answer.connection = LiveAnswer.Stage.Reconnecting
        pausing += row
        val attempt = answer.attempt
        fun isCurrent() = holds(api) && streams[row] === answer && answer.attempt == attempt && row in pausing
        scope.launch {
            pause(backoff)
            if (!isCurrent()) return@launch
            // Behind another app nothing is tried: the read of his coming back sends it.
            if (!isInFront) { pausing -= row; return@launch }
            refresh()
            if (isCurrent()) deliver(api, row, minOf(backoff * 2, LONGEST_PAUSE))
        }
    }

    /** One read soon, which sends what waits once it answers: Life may be back before the app reads again by itself. */
    private fun readSoon(api: LifeAPI) {
        val wait = minOf(1_000L shl minOf(lostAsks++, 5), LONGEST_PAUSE)
        scope.launch {
            pause(wait)
            if (isInFront && holds(api) && asks.any { it.isUnsettled && it.id !in flying }) refresh()
        }
    }

    private fun began(answer: LiveAnswer, row: String) {
        if (answer.hasBegun || asks.none { it.id == row }) return
        answer.hasBegun = true
        answersBegun++
    }

    /** His Done or Later on a ring: shown once Life holds it; false when it does not. */
    suspend fun answerReminder(reminder: Reminder, word: ReminderAnswer.Word): Boolean =
        answerReminder(ReminderAnswer(word, reminder), reminder)

    suspend fun answerReminder(answer: ReminderAnswer, reminder: Reminder): Boolean {
        val api = current() ?: return false
        if (!api.answerReminder(answer)) return false
        if (!holds(api)) return true
        val state = when (answer.answer) {
            ReminderAnswer.Word.DONE -> Reminder.State.DONE
            ReminderAnswer.Word.LATER -> Reminder.State.LATER
            ReminderAnswer.Word.STOP -> Reminder.State.STOPPED
            ReminderAnswer.Word.UNDO -> if (reminder.skipped != null) Reminder.State.WAITING else reminder.state
        }
        val isUndo = answer.answer == ReminderAnswer.Word.UNDO
        history = history.copy(entries = history.entries.map { entry ->
            val updatedRing = if (entry.reminder?.id == reminder.id && entry.reminder.ring == reminder.ring) {
                entry.reminder.copy(
                    state = state,
                    skipped = if (isUndo) null else entry.reminder.skipped,
                    undo = if (isUndo) null else entry.reminder.undo,
                )
            } else entry.reminder
            val updatedList = entry.reminders.map { row ->
                if (row.id == reminder.id && row.ring == reminder.ring) {
                    row.copy(
                        state = state,
                        skipped = if (isUndo) null else row.skipped,
                        undo = if (isUndo) null else row.undo,
                    )
                } else row
            }
            entry.copy(reminder = updatedRing, reminders = updatedList)
        })
        refresh()
        return true
    }

    // What the phone says of itself

    /** A page he opened, for his next words. */
    fun note(key: String, value: String) {
        current() ?: return
        change { it.copy(changes = it.changes.filterNot { c -> c.key == key } + PhoneChange(now().truncatedTo(ChronoUnit.MILLIS), key, value)) }
        save()
    }

    /** A permission as it stands: the first look is only remembered, and only a change is told. */
    fun noteState(key: String, value: String) {
        current() ?: return
        val before = phone?.known?.get(key)
        if (before == value) return
        change { it.copy(known = it.known + (key to value)) }
        if (before == null) save() else note(key, value)
    }

    /** He is about to ask: Life warms up, at most every 15 seconds. */
    fun keepWarm() {
        val api = current() ?: return
        if (missedSince != null || lastPresence?.isAfter(now().minusSeconds(WARM_SECONDS)) == true) return
        lastPresence = now()
        scope.launch { quietly { api.askLife(AskRequest()) } }
    }

    /** He left the app, not only turned the phone: coming back is an opening. */
    fun wentToBackground() { isOpening = true }

    /** He opened the app: once, and only while he does nothing in the thread (`isAtRest`), Life may have one thing to
     * say first. The thread is read again only when it did; a failure is silent, and Life keeps the day's message. */
    suspend fun opened(isAtRest: Boolean) {
        val api = current() ?: return
        if (!isOpening) return
        isOpening = false
        if (!isAtRest || isWorking || jump != null) return
        val answer = quietly { api.askLife(AskRequest(opened = true)) } ?: return
        val spoke = runCatching { LifeAPI.json.parseToJsonElement(answer).jsonObject["spoke"]?.jsonPrimitive?.booleanOrNull }.getOrNull()
        if (spoke == true && holds(api)) refresh()
    }

    // The scroll's jumps

    fun go(target: Jump.Target) { jump = Jump(++jumps, target) }

    fun went(jump: Jump) { if (this.jump == jump) this.jump = null }

    // This phone's side

    private inline fun change(to: (PhoneSide) -> PhoneSide) { phone = phone?.let(to) }

    private inline fun update(row: String, to: (ThreadEntry) -> ThreadEntry) =
        change { side -> side.copy(asks = side.asks.map { if (it.id == row) to(it) else it }) }

    private var saved: PhoneSide? = null

    private fun save() {
        val side = phone ?: return
        if (side == saved) return
        saved = side
        PhoneSide.write(records, side)
    }

    /** A call whose failure he never needs to hear of. */
    private suspend fun <T> quietly(call: suspend () -> T): T? = try { call() } catch (_: LifeError) { null }

    private companion object {
        /** The last page read, among what is kept (`ReadCache`). */
        const val KEPT = "thread"
        const val EMPTY_PAGES = 10
        const val ASKED_TAIL = 200
        const val LONGEST_PAUSE = 30_000L
        const val FOLLOWED_SECONDS = 600L
        const val WARM_SECONDS = 15L
        /** Within what Android gives a notification's action. */
        const val NOTIFIED_STOP_MILLIS = 8_000L
        const val INVALID = "Life couldn’t accept this message. Check the text and attachments, then try again."
    }
}
