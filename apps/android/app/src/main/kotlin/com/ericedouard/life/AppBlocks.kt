package com.ericedouard.life

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CardNotification
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.answers.isRedoing
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.cards.DraftAside
import com.ericedouard.life.cards.OwnInPlace
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.cards.copyCardTitle
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.cards.rowLongPressLaterEffect
import com.ericedouard.life.connector.ChatPicture
import com.ericedouard.life.matters.MatterRow
import com.ericedouard.life.matters.Matters
import com.ericedouard.life.messaging.ChatComposer
import com.ericedouard.life.messaging.ChatFace
import com.ericedouard.life.messaging.ChatPage
import com.ericedouard.life.messaging.ChatTarget
import com.ericedouard.life.messaging.Chats
import com.ericedouard.life.messaging.DraftLandingPage
import com.ericedouard.life.messaging.HeldSendLine
import com.ericedouard.life.messaging.InlineCodes
import com.ericedouard.life.messaging.NotifiedDraft
import com.ericedouard.life.messaging.OwnerCodes
import com.ericedouard.life.messaging.OwnerCodesPage
import com.ericedouard.life.messaging.SendRecovery
import com.ericedouard.life.messaging.heldSendOf
import com.ericedouard.life.messaging.isRemovedByHisOwn
import com.ericedouard.life.messaging.openRecovery
import com.ericedouard.life.messaging.target
import com.ericedouard.life.messaging.toPageTarget
import com.ericedouard.life.settings.ComputerState
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.phone.PendantSettingsRows
import com.ericedouard.life.settings.phone.isMyConversationsChosen
import com.ericedouard.life.shell.Page
import kotlinx.coroutines.delay
import com.ericedouard.life.thread.GroupedThreadRequestRow
import com.ericedouard.life.thread.RequestSettles
import com.ericedouard.life.thread.ThreadRequestPresentation
import com.ericedouard.life.thread.ThreadRequestVolume
import com.ericedouard.life.thread.isDrawnInline
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.voice.VoicesPage
import com.ericedouard.life.voice.VoicesRow
import com.ericedouard.life.voice.openVoiceRefs
import java.time.Instant

/** Cards and matters Life lists, in its order, each once: inline-safe requests render through [GroupedThreadRequestRow]
 * planned by [ThreadRequestVolume.plan], matching iOS `CardList.swift` and `ThreadScreen.kt`. */
@Composable
internal fun ThreadItemsBlock(app: App, refs: List<String>) {
    val page = app.thread.page
    val context = LocalContext.current
    val clock = hisClock()
    val gone by app.discards.gone.collectAsStateWithLifecycle()
    val queued by app.store.answers.queued.collectAsStateWithLifecycle()
    val states by app.store.answers.states.collectAsStateWithLifecycle()
    val savingRefs by app.store.answers.savingRefs.collectAsStateWithLifecycle()
    val queuedRefs = remember(queued) { queued.mapTo(mutableSetOf()) { it.request.ref } }
    val voiceCount = openVoiceRefs(page?.cards.orEmpty(), queuedRefs).size
    // Fold individual VOICE card refs into the single "voices" row (matching iOS `CardRow.swift:25`).
    val folded = refs.map { ref ->
        val card = page?.card(ref)
        if (card?.card?.group == RequestForOwnerGroup.VOICE) "voices" else ref
    }
    val listed = folded.distinct().filter {
        (it == "voices" && voiceCount > 0) || page?.card(it) != null || Matters.hasPage(it)
    }
    LaunchedEffect(listed, page) {
        for (ref in listed) if (ref != "voices" && page?.card(ref) == null && app.matters[ref] == null) app.matters.read(ref)
    }
    if (listed.isEmpty()) return QuietNote("What Life lists here isn’t on this phone.")

    val nowInstant = remember(listed, queuedRefs) { Instant.now() }
    val volumeByRef = remember(listed, page, queuedRefs, gone) {
        val items = mutableListOf<ThreadRequestVolume.Item>()
        var otherRows = 0
        for (ref in listed) {
            val liveRef = page?.let { RequestThreadItem.latestRef(ref, it::card) } ?: ref
            val card = page?.card(liveRef) ?: page?.card(ref)
            if (card != null) {
                val presentation = ThreadRequestPresentation.evaluate(
                    ask = card,
                    latestRef = liveRef,
                    isWithdrawn = card.closed?.withdrawn != null,
                    isQueued = card.ref in queuedRefs,
                    isDiscarded = card.isDiscarded(gone),
                )
                items += ThreadRequestVolume.Item(ask = card, presentation = presentation)
            } else {
                otherRows += 1
            }
        }
        ThreadRequestVolume.plan(items = items, otherRowsCount = otherRows, isIndependentRun = false)
            .associateBy { it.ref }
    }
    // Primary cream verb pill applies only when exactly one open request is present (excluding settled cards and matters).
    val openCount = listed.count { ref ->
        ref == "voices" || (page?.card(RequestThreadItem.latestRef(ref, page::card)) ?: page?.card(ref))?.isAnswerable == true
    }
    val isSoloOpen = openCount == 1
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (ref in listed) {
            if (ref == "voices") {
                VoicesRow(voiceCount, isSoloOpen = isSoloOpen) { app.pages.open(VoicesPage()) }
                continue
            }
            // An ending check goes by its matter's ref: held, it is the card.
            val liveRef = page?.let { RequestThreadItem.latestRef(ref, it::card) } ?: ref
            val card = page?.card(liveRef) ?: page?.card(ref)
            if (card != null) {
                val planned = volumeByRef[card.ref]
                val isBusy = states[card.ref]?.isRunning == true ||
                    card.ref in queuedRefs ||
                    card.ref in savingRefs ||
                    card.card?.isRedoing == true
                val later = rowLongPressLaterEffect(card, isQueued = card.ref in queuedRefs, now = nowInstant, clock = clock)
                RequestSettles(card to planned, { (shown, plan) -> shown.isDrawnInline(plan) }) { (shown, plan) ->
                    if (plan != null && shown.isDrawnInline(plan)) {
                        GroupedThreadRequestRow(
                            app = app,
                            ask = shown,
                            presentation = plan.presentation,
                            plannedMode = plan.mode,
                            isBusy = isBusy,
                            laterEffect = later,
                            onDismiss = null,
                            isSoloOpen = isSoloOpen,
                            isSentOnRecord = card.closed?.sent != null,
                        )
                    } else {
                        CardRow(
                            shown,
                            app.store.answers,
                            shown.isDiscarded(gone),
                            laterEffect = later,
                            onLater = if (later != null) ({ app.thread.answers.tell(AnswerRequest.later(shown.ref)) }) else null,
                            onCopyTitle = { title -> copyCardTitle(context, title) { app.toasts.say("Copied") } },
                            verb = if (shown.isAnswerable) ThreadRequestPresentation.verb(shown, ThreadRequestPresentation.Row) else null,
                            isSoloOpen = isSoloOpen,
                        ) { app.pages.open(app.cardPage(ref)) }
                    }
                }
            } else {
                MatterRow(app, ref, app.matters[ref]?.name)
            }
        }
    }
}

/** Messaging bridge used by `CardPage` so `cards/` need not import `messaging/`. */
internal class CardChatBridge(
    val isDraftFaded: Boolean,
    val replacing: DraftAside?,
    val own: OwnInPlace?,
    val openFullChat: (() -> Unit)?,
    val editsInComposer: Boolean,
    val composer: (@Composable () -> Unit)?,
    val partyPicture: @Composable (Party) -> ImageBitmap?,
)

@Composable
internal fun App.rememberCardChatBridge(
    ask: RequestThreadItem?,
    activeRef: String,
    isOutOfReach: Boolean,
    isRunning: Boolean,
    hasConfirmedTick: Boolean,
): CardChatBridge {
    val draftCard = ask?.let { it.card ?: it.asked }
    val chatOfDraft = draftCard?.let(NotifiedDraft::chatOf)?.let { ChatTarget(chat = it.ref) }?.takeIf { it.toPageTarget() != null }
    val chatPage = remember(chatOfDraft) { chatOfDraft?.let { chats.page(it) } }
    if (chatOfDraft != null) LaunchedEffect(chatOfDraft, isOutOfReach) {
        while (!isOutOfReach) {
            chats.prepareToSend(chatOfDraft)
            if (chatPage?.chat != null && chats.list.newest != null) break
            delay(Chats.RETRY_MILLIS)
        }
    }
    val replacing = replacing(activeRef)
    val isDraftFaded = ask?.isAnswerable == true && !isRunning && !hasConfirmedTick && (
        replacing != null || chatPage != null && draftEdits.activeEdit() == null && draftEdits.changingRef == null &&
            isRemovedByHisOwn(draftCard?.draft, chatPage.effectiveTarget)
        )
    return CardChatBridge(
        isDraftFaded = isDraftFaded,
        replacing = replacing,
        own = ownInPlaceOf(activeRef),
        openFullChat = chatOfDraft?.let { target -> { pages.open(ChatPage(target, draftCard?.head?.name)) } },
        editsInComposer = chatPage != null,
        composer = if (chatPage != null && draftEdits.answer?.ref != activeRef) ({
            ChatComposer(
                this@rememberCardChatBridge,
                chatPage,
                chats.run { list.rows + archived.rows }.firstOrNull { it.target == chatPage.effectiveTarget },
                ask,
            )
        }) else null,
        partyPicture = { party ->
            val id = party.picture?.id
            if (id != null) LaunchedEffect(id) { chats.pictures.want(listOf(id)) }
            id?.let(chats.pictures::get)
        },
    )
}

/** Composable held-send notice for a card, bridged so `cards/` need not import `messaging/`. */
@Composable
internal fun App.heldSendLineOf(card: RequestForOwner?, hidePair: Boolean = false): (@Composable () -> Unit)? {
    val held = heldSendOf(card)
        ?.let { if (hidePair && it.recovery == SendRecovery.Pair) it.copy(recovery = null) else it }
        ?: return null
    return { HeldSendLine(held, onRecover = ::openRecovery) }
}

/** Returns [DraftLandingPage] for an open plain chat draft with a known chat, or null otherwise. */
internal fun draftLandingPageOrNull(card: RequestForOwner): Page? =
    if (CardNotification.isDraftReady(card) && NotifiedDraft.of(card) is NotifiedDraft.Chat) {
        DraftLandingPage(card.ref, card.draft?.to)
    } else null

/** Renders the Codes and passwords page without requiring `settings/` to import `messaging/`. */
@Composable
internal fun App.OwnerCodesContent(padding: PaddingValues) =
    OwnerCodesPage(codes, padding) { openFromWords(it) }

/** Renders cited or searched inline vault codes without requiring `blocks/` or `shell/` to import `messaging/`. */
@Composable
internal fun App.InlineCodesForMarkdown(markdown: String) =
    InlineCodes(codes, codes.cited(markdown)) { openFromWords(it) }

@Composable
internal fun App.InlineCodesForSearch(query: String) =
    InlineCodes(codes, codes.matching(query), search = true) { openFromWords(it) }

/** Preloads chat pictures and draws a chat face for Settings without `settings/` importing `messaging/`. */
internal suspend fun App.wantChatPictures(ids: List<String>) = chats.pictures.want(ids)

@Composable
internal fun App.ChatFaceView(name: String, picture: ChatPicture?, partyKind: String?, isGroup: Boolean) =
    ChatFace(name, picture, partyKind, emptyList(), chats.pictures, isGroup, size = 40.dp)

/** Pendant settings rows bridge so `pendant/` stays decoupled from `settings/`. */
@Composable
internal fun App.PendantSettingsSection() {
    val settingsModel = store.settingsModel
    val view = settingsModel.view
    val problem = settingsModel.problem
    if (view != null) {
        PendantSettingsRows(this, view)
    } else if (problem != null) {
        com.ericedouard.life.pendant.Said(problem)
        TryAgain(this, "Try again")
    }
}

internal val App.isPendantLifeReached: Boolean? get() = isLifeReached

internal fun App.hasUnheardVoiceAlertsForDay(now: Long): Boolean {
    val settingsModel = store.settingsModel
    return isMyConversationsChosen(settingsModel.view, settingsModel::shown) &&
        newVoices.hasUnheardForADay(Instant.ofEpochMilli(now))
}

internal fun App.openNewVoicesSettings() = openSettings(SettingsOpening(listOf(SettingsPath.NewVoices)))

@Composable
internal fun App.remainingPendantComputerSteps(): List<String> {
    val steps by produceState(emptyList<String>()) {
        value = store.settingsModel.refresh()?.macSteps.orEmpty()
            .filter { it.section == "pendant" && it.needsHim }
            .map { listOfNotNull(it.label, it.caption).joinToString("\n") }
    }
    return steps
}

/** Whether Life answers this phone; null until it was asked. */
internal val App.isLifeReached: Boolean?
    get() = when {
        thread.outOfReachSince != null || store.settingsModel.problem != null -> false
        store.settingsModel.view != null -> true
        else -> null
    }

internal val App.connectionWord: String? get() = when (isLifeReached) { true -> "Connected"; false -> "Not connected"; null -> null }

/** His computer as every screen says it now. */
internal val App.computerState: ComputerState get() = ComputerState.of(store.settingsModel.view, isLifeReached, sleptComputer.isAsleep)

/** His own message in the place of draft `ref`, null when none is. */
internal fun App.replacing(ref: String): DraftAside? = thread.replacedInView(ref)?.let { ended ->
    ended.ownMessageLine?.let { DraftAside.Ended(it, isSent = ended.ownMessage?.isSent == true) }
} ?: DraftAside.Replaced.takeIf { ref in chats.replacedDrafts }

/** His words in that draft's place, as Life has them once it went; null when none is, or Life has none to show. */
internal fun App.ownInPlaceOf(ref: String): OwnInPlace? = when (val aside = replacing(ref)) {
    null -> null
    else -> (thread.replacedInView(ref)?.ownMessage?.words ?: chats.replacedDrafts[ref])
        ?.let { OwnInPlace(it, isGoing = aside == DraftAside.Replaced) }
}
