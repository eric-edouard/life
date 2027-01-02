package com.ericedouard.life

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.view.accessibility.AccessibilityManager
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.Discards
import com.ericedouard.life.answers.DraftEditStore
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.MatterHoldLease
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.isBrokenSetup
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.cards.AppointmentPage
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.messaging.ChatMarksChange
import com.ericedouard.life.messaging.ChatTarget
import com.ericedouard.life.messaging.changeHiddenInLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.home.readNextCalendarEvent
import com.ericedouard.life.matters.holdMatter
import com.ericedouard.life.settings.openComputerSetup
import com.ericedouard.life.settings.readDesignCatalog
import com.ericedouard.life.thread.PluginChatPage
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationCapture
import com.ericedouard.life.dictation.DictationEnding
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.MediaCodecOpusEncoder
import com.ericedouard.life.dictation.OnDeviceSpeech
import com.ericedouard.life.dictation.PhoneThenComputer
import com.ericedouard.life.dictation.consumeDictationLanded
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.evidence.EvidenceReads
import com.ericedouard.life.files.FileIntake
import com.ericedouard.life.files.FileTray
import com.ericedouard.life.files.OPENED
import com.ericedouard.life.health.HealthStep
import com.ericedouard.life.home.HomeGlance
import com.ericedouard.life.home.HomeWidget
import com.ericedouard.life.location.LocationStep
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.matters.MatterHistoryPage
import com.ericedouard.life.matters.MatterInstructionsPage
import com.ericedouard.life.matters.MatterPage
import com.ericedouard.life.matters.Matters
import com.ericedouard.life.matters.ProjectPage
import com.ericedouard.life.messaging.CHAT_FILES_DIR
import com.ericedouard.life.messaging.ArchivedChatsPage
import com.ericedouard.life.messaging.ChatNotificationCopy
import com.ericedouard.life.messaging.ChatNotificationPayload
import com.ericedouard.life.messaging.ChatPage
import com.ericedouard.life.messaging.ChatRef
import com.ericedouard.life.messaging.ChatSendDoor
import com.ericedouard.life.messaging.Chats
import com.ericedouard.life.messaging.DraftLandingPage
import com.ericedouard.life.messaging.MessageRef
import com.ericedouard.life.messaging.OwnerComposedMessage
import com.ericedouard.life.messaging.target
import com.ericedouard.life.onboarding.Setup
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingModel
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.pendant.PairPendantPage
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.pendant.PendantStep
import com.ericedouard.life.pendant.ReplacePendantPage
import com.ericedouard.life.people.People
import com.ericedouard.life.people.PersonPage
import com.ericedouard.life.pluginchat.PluginChatModel
import com.ericedouard.life.search.Find
import com.ericedouard.life.search.Kind
import com.ericedouard.life.push.ForegroundNotificationRouter
import com.ericedouard.life.push.LiveNotificationSnapshot
import com.ericedouard.life.push.Push
import com.ericedouard.life.push.PushKind
import com.ericedouard.life.screen.ComputerScreenPage
import com.ericedouard.life.settings.phone.AndroidDeviceSignals
import com.ericedouard.life.settings.phone.CrashAndErrorReporter
import com.ericedouard.life.settings.phone.LookChanges
import com.ericedouard.life.settings.phone.PhoneReport
import com.ericedouard.life.settings.networks.NetworkSignIn
import com.ericedouard.life.sealedpage.ArtifactPreviewPage
import com.ericedouard.life.sealedpage.ArtifactRef
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.settings.HiddenInLife
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.HiddenRevealController
import com.ericedouard.life.settings.PrivacyPage
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPathPage
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.shouldPublishHomeGlance
import com.ericedouard.life.settings.PairPage
import com.ericedouard.life.settings.phone.PhoneSettings
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsFind
import com.ericedouard.life.settings.SettingsLinkEnd
import com.ericedouard.life.settings.endOfLink
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPage
import com.ericedouard.life.settings.phone.SleptComputer
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.share.Shared
import com.ericedouard.life.share.canTakeShares
import com.ericedouard.life.shell.LifeRef
import com.ericedouard.life.shell.LinkAction
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.ScreenLink
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.shell.WaitingLink
import com.ericedouard.life.signin.offerOn
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.DismissedThreadAppearances
import com.ericedouard.life.thread.EntryToShow
import com.ericedouard.life.thread.FieldWords
import com.ericedouard.life.thread.Jump
import com.ericedouard.life.thread.NotificationsStep
import com.ericedouard.life.thread.QuestionReplyTarget
import com.ericedouard.life.thread.Reply
import com.ericedouard.life.thread.THREAD_TAB
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.thread.add
import com.ericedouard.life.thread.openFix
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.ui.Design
import com.ericedouard.life.unlock.UnlockPage
import com.ericedouard.life.update.LaterVersion
import com.ericedouard.life.update.installedVersion
import com.ericedouard.life.watch.WatchSnapshotBuilder
import com.ericedouard.life.voice.NewVoices
import com.ericedouard.life.voice.OwnerVoice
import com.ericedouard.life.voice.RecordVoicePage
import com.ericedouard.life.voice.VOICE_SAMPLE_DIR
import com.ericedouard.life.voice.VoicesPage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import java.io.File
import java.time.Instant
import java.util.UUID

/** What the app holds while it runs, kept through a rotation, a fold or a resize: its models, its pages, its toasts. */
class App(application: Application) : AndroidViewModel(application) {
    private val onReset = mutableListOf<() -> Unit>()
    private fun registerReset(block: () -> Unit) {
        onReset += block
    }
    private fun <T> T.resetWith(block: T.() -> Unit): T = apply { registerReset { block() } }

    val store = Store.of(application).also { s ->
        s.onLiveVoiceRefreshThread = { viewModelScope.launch { thread.refresh() } }
        s.onBeforeLiveVoiceStart = { dictationHost.stop() }
    }
    val pages = TabbedPages(
        surfaceOf = ::pageSurface,
        onTopChanged = { draftEdits.closeAnswer() },
        usagePeriod = { store.diagnosticConsent.usagePeriod },
        onDwell = { surface, prevSurface, dwellSeconds ->
            store.reportProgress(
                PhoneReport.screenDwell(
                    surface = surface,
                    dwellSeconds = dwellSeconds,
                    prevSurface = prevSurface,
                    phoneBuild = store.phoneBuild,
                ),
            )
        },
        onPageRemoved = { page ->
            if (page == PluginChatPage) pluginChat.onPageClosed()
        },
    )
    val toasts = Toasts().resetWith { clear() }
    /** Undo stays as long as he set Android to leave what can be tapped, as its toast does. */
    private val undoMillis: Long
        get() = getApplication<Application>().getSystemService(AccessibilityManager::class.java)
            .getRecommendedTimeoutMillis(Discards.UNDO_MILLIS.toInt(), AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS).toLong()
    val discards = Discards(store.answers, store.scope, undoTime = { delay(undoMillis) }).resetWith { clear() }
    private fun currentDismissalScope(): String? =
        store.pairing.load()?.let { DismissedThreadAppearances.pairingScope(it.endpoint.origin, it.endpoint.clientId) }
    /** Pairing-scoped quiet thread dismissals (`#5489`), holding opaque SHA-256 digests only. */
    var dismissedAppearances by mutableStateOf(DismissedThreadAppearances(scope = currentDismissalScope()))
        private set
    private var dismissalsRestored = false
    private var dismissalsDirtyBeforeRestore = false
    private val matterHoldLease = MatterHoldLease(
        scope = store.scope,
        hold = { matter, isHis ->
            val api = store.api() ?: return@MatterHoldLease false
            runCatching { api.holdMatter(matter, isHis); true }.getOrDefault(false)
        },
        pairing = { store.pairing.load()?.pairingId },
    )
    /** Shared hand-edit draft store across cards, matters, and chats (Order T5: A161, A162). */
    val draftEdits = DraftEditStore(
        lease = matterHoldLease,
        pairing = { store.pairing.load()?.pairingId },
    ).resetWith { startOver() }
    val hidden: HiddenRevealController = HiddenRevealController(onPurge = ::purgeHiddenCaches).resetWith { resetForBackground() }
    private val hiddenPageViews = mutableMapOf<String, String>().resetWith { clear() }
    val hiddenInLife: HiddenInLife? get() = store.settingsModel.view?.hiddenInLife

    /** Opens a hidden person, chat, or matter from Settings and ties its view token to its stack entry (#5468). */
    fun openHiddenPage(page: Page) {
        if (pages.top.page == page) return
        val token = hidden.beginView()
        pages.open(page)
        hiddenPageViews.put(pages.top.id, token)?.let(hidden::endView)
    }
    val thread: ThreadModel = ThreadModel(
        store::api,
        store.answers,
        viewModelScope,
        store.askRecords,
        store.reads,
        { store.network.isThere },
        onSettingChanged = { pairingId ->
            store.pairing.load()?.pairingId == pairingId &&
                store.settingsModel.refresh()?.let { it.readFrom == pairingId } == true
        },
        showsHiddenInLife = { hidden.showsHiddenInLife },
        hiddenEpoch = { hidden.epoch },
        onLiveVoiceAct = { store.startLiveVoiceAskedIn(it) },
    ) { pairingId, page ->
        val activeScope = store.pairing.load()?.takeIf { it.pairingId == pairingId }?.let {
            DismissedThreadAppearances.pairingScope(it.endpoint.origin, it.endpoint.clientId)
        }
        if (activeScope != null && currentDismissalScope() == activeScope) {
            val base = if (dismissedAppearances.scope == activeScope) dismissedAppearances else DismissedThreadAppearances(scope = activeScope)
            val pruned = base.prune(page.cards)
            if (pruned != dismissedAppearances) {
                dismissedAppearances = pruned
                if (dismissalsRestored) {
                    withContext(Dispatchers.IO) { store.dismissedAppearances.save(pruned) }
                } else {
                    dismissalsDirtyBeforeRestore = true
                }
            }
        }
        if (shouldPublishHomeGlance(hidden.showsHiddenInLife)) {
            val now = System.currentTimeMillis()
            lastHomeThreadRead.value = Triple(pairingId, page, now)
        }
        val inFront = pages.isThreadInFront && !setup.isShowing
        store.isThreadVisible = thread.isInFront && inFront
        if (activeScope != null) store.presses.follow(page.entries)
        val wakeUpdates = page.entries.mapNotNull { entry ->
            val ws = entry.wakeStart ?: return@mapNotNull null
            val step = entry.progress?.let { listOf(it.verb, it.what).filter(String::isNotBlank).joinToString(" ").ifEmpty { null } }
            com.ericedouard.life.spokenask.HeyLifeThreadUpdate(
                wakeStartMs = ws.toEpochMilli(),
                entry = entry.id,
                answer = entry.answer,
                error = entry.error,
                canContinue = entry.canContinue,
                step = step,
            )
        }
        store.syncHeyLifeEntries(wakeUpdates, store.currentVoicePairingId())
        pendingLiveVoiceEntryId?.let { targetId ->
            if (tryStartLiveVoiceFromPage(targetId, page)) pendingLiveVoiceEntryId = null
        }
        // Asked by the pendant, whichever device heard it: the phone he is looking at hears better.
        page.entries.filter { it.startsLiveVoice && it.wakeStart != null }.maxByOrNull { it.id }?.let { tryStartLiveVoiceFromPage(it.id, page) }
        withContext(Dispatchers.IO) {
            // An ask may end after he left the app, or behind a page: only the thread in front tells him.
            if (inFront) {
                store.told.shown(pairingId, page)
                store.cardsTold.shown(pairingId, page)
            }
        }
        refreshHomeEvent()
    }
    /** The app's end ends the wait too, so nothing waits for ever. */
    private val showUnlock: suspend () -> Unit = { viewModelScope.launch { pages.openUntilLeft(UnlockPage) }.join() }
    /** A push came: he reads it here, when his thread is in front. */
    private val showInFront: suspend () -> Boolean = {
        withContext(Dispatchers.Main) { thread.isInFront && thread.refresh() && pages.isThreadInFront && !setup.isShowing }
    }
    private val foregroundRouter = ForegroundNotificationRouter()

    /** Foreground presentation for non-thread pushes (`hostUpdate.available`, `voice.waiting`), suppressing banners on visible destinations. */
    private val onForegroundPush: suspend (Push) -> Boolean = { push ->
        withContext(Dispatchers.Main) {
            if (!thread.isInFront) return@withContext false
            val route = when (push.kind) {
                PushKind.COMPUTER_UPDATE -> ForegroundNotificationRouter.Route.HostUpdate
                PushKind.HOST_MOVING -> ForegroundNotificationRouter.Route.HostMove
                PushKind.PENDANT_WAITS -> ForegroundNotificationRouter.Route.Pendant
                else -> return@withContext false
            }
            val top = pages.top.page
            val context = ForegroundNotificationRouter.Context(
                isOnMainThread = pages.isThreadInFront && !setup.isShowing,
                isCardDestinationVisible = top is CardPage,
                isPendantVisible = top is PendantPage,
                isHostUpdatesVisible = top == SettingsPathPage(SettingsPath.Updates),
            )
            if (push.kind == PushKind.COMPUTER_UPDATE) {
                viewModelScope.launch { hostUpdates.refresh() }
            }
            val decision = foregroundRouter.decide(
                event = ForegroundNotificationRouter.Event(
                    identifier = push.pushId ?: push.kind.wire,
                    title = push.kind.title,
                    body = push.kind.body,
                    route = route,
                    kind = push.kind.wire,
                ),
                context = context,
                now = Instant.now(),
            )
            decision.toast?.let { spec ->
                val action = when (spec.route) {
                    ForegroundNotificationRouter.Route.HostUpdate -> Toast.Action("Open") { openSettingsAt("computer/updates") }
                    ForegroundNotificationRouter.Route.HostMove -> Toast.Action("Connect") { openHostMoveScanner(autoScan = true) }
                    ForegroundNotificationRouter.Route.Pendant -> Toast.Action("Open") { pages.open(PendantPage) }
                    else -> null
                }
                toasts.post(Toast(spec.title, detail = spec.detail, action = action), spec.subjectKey)
            }
            true
        }
    }

    /** Foreground routing for incoming chat messages: suppress on visible chat/list, toast elsewhere unless quiet. */
    private val onForegroundChat: suspend (Push, ChatNotificationPayload) -> Boolean = { push, payload ->
        withContext(Dispatchers.Main) {
            if (!thread.isInFront) return@withContext false
            val top = pages.top
            val chatPage = top.page as? ChatPage
            val isSameChat = chatPage != null && (
                chatPage.target.chat == payload.chatRef ||
                    (payload.person != null && chatPage.target.person == payload.person)
                )
            val context = ForegroundNotificationRouter.Context(
                isOnMainThread = pages.isThreadInFront && !setup.isShowing,
                isChatDestinationVisible = isSameChat,
                isMessagingListVisible = top.tab == Tab.Messaging && top.page == null && !setup.isShowing,
                visibleChatRef = chatPage?.target?.chat,
            )
            val decision = foregroundRouter.decide(
                event = ForegroundNotificationRouter.Event(
                    identifier = payload.pushId,
                    title = ChatNotificationCopy.title(payload),
                    subtitle = ChatNotificationCopy.summaryBody(payload),
                    route = ForegroundNotificationRouter.Route.ChatMessage(
                        pushId = payload.pushId,
                        chatRef = payload.chatRef,
                        newestMessageId = payload.newestKey,
                    ),
                    kind = PushKind.CHAT_MESSAGE.wire,
                    isQuiet = push.level == PushLevel.PASSIVE || payload.isAlreadyRead,
                ),
                context = context,
                now = Instant.now(),
            )
            decision.toast?.let { spec ->
                val action = Toast.Action("Open") { openRef(payload.chatRef) }
                toasts.post(Toast(spec.title, detail = spec.detail, action = action), spec.subjectKey)
            }
            true
        }
    }
    val pairing = PairingModel(store.pairing, AppMacLink.of(application), viewModelScope, readThread = ::paired)

    /** Setup's steps, in the order they are asked: a feature adds its own here. */
    val setup: Setup = Setup(
        listOf(NotificationsStep, PendantStep, LocationStep, HealthStep),
        { store.setup.record },
        { store.setup.record = it },
        isDone = { it.isDone(this) },
        loadCursor = { store.setup.cursor },
        saveCursor = { store.setup.cursor = it },
        usagePeriod = { store.diagnosticConsent.usagePeriod },
        reportProgress = store::reportProgress,
    ).resetWith { resetWalk() }

    /** Setup fills the screen, but for the pages that open over it (`opensOverSetup`). */
    fun isInSetup(pairedWith: PairingStatus): Boolean =
        pairedWith.life != null && setup.isShowing && pairing.offer == null && !opensOverSetup(pages.top.page)

    private val fields = FieldWords(store.askRecords).resetWith { clear() }

    /** The words in the Ask Life field that speaks to `subject` (a card's ref; empty: the thread): kept while he looks
     * elsewhere, and once he left the app too. */
    fun draft(subject: String): TextFieldState = fields.of(subject)

    /** The photos and files in those fields. */
    val tray = FileTray(store.files, store::api, viewModelScope).resetWith { open() }
    private val intake = FileIntake(application, toasts)

    /** Puts what he picked or took in the field that speaks to `subject`, copied first; `copied` runs once it is, or could not be. */
    fun attach(subject: String, uris: List<Uri>, from: FileIntake.From, copied: () -> Unit = {}) {
        val pairingId = store.api()?.pairingId
        viewModelScope.launch {
            val home = File(getApplication<Application>().cacheDir, "$ADDING/${UUID.randomUUID()}")
            try {
                val items = intake.take(uris, home, from)
                // Paired again meanwhile: he picked them for another Life.
                if (items.isNotEmpty() && pairingId == store.api()?.pairingId && !tray.put(items, subject)) sayNotKept()
            } finally {
                home.deleteRecursively()
                copied()
            }
        }
    }

    /** Copies files he picked or photographed for the side chat into its ephemeral cache (never `files.waiting`). */
    fun attachPluginChat(uris: List<Uri>, from: FileIntake.From, copied: () -> Unit = {}) {
        val pairingId = store.api()?.pairingId ?: return copied()
        viewModelScope.launch {
            val home = File(getApplication<Application>().cacheDir, "$ADDING/${UUID.randomUUID()}")
            try {
                val items = intake.take(uris, home, from)
                if (items.isNotEmpty() && pairingId == store.api()?.pairingId && !pluginChat.addFiles(items)) sayNotKept()
            } finally {
                home.deleteRecursively()
                copied()
            }
        }
    }

    /** The thread's field is asked to take the keyboard, until it did. */
    var wantsField by mutableStateOf(false)

    /** Whether the thread's session pill is open, over Life's model and his agents. */
    var isSessionPillOpen by mutableStateOf(false)

    /** How a dictation of the thread's ended while he was elsewhere, until the bar has said so. */
    internal var dictationEnding by mutableStateOf<DictationEnding?>(null)

    /** App-wide dictation, going on wherever he goes. */
    val dictationHost: DictationHost by lazy {
        DictationHost(
            newDictation(), viewModelScope, newPage = ::newDictation,
            landAside = { engine, landed ->
                val words = draft("")
                var isSent = false
                val hasLanded = consumeDictationLanded(
                    engine, landed, words, expectedTarget = "thread", onAutoSend = { isSent = sendAside(words) },
                )
                if (hasLanded && !pages.isThreadOnTop && landed.words.isNotBlank()) {
                    dictationEnding = when {
                        isSent -> DictationEnding.Sent
                        landed.isSendAsked -> DictationEnding.NotSent
                        else -> DictationEnding.Kept
                    }
                }
            },
            isAwayFromThread = { !pages.isThreadOnTop },
        ) { store.resetComposerUpload() }.also { it.showOutside(getApplication()) { store.isAppInFront } }
    }

    /** Sends the thread's dictated words from wherever he is. What a tap would have to look at first stays in the field. */
    private fun sendAside(words: TextFieldState): Boolean {
        val files = tray.of("")
        if (files.any { it.sent == null } || hostMove.isMoving || thread.answeringQuestion != null || thread.replyingTo != null) return false
        if (thread.ask(words.text.toString(), AskedFrom(tab = THREAD_TAB), null, files = files.mapNotNull { it.sent }) == null) return false
        tray.asked("")
        sent(words)
        return true
    }

    private fun newDictation(): Dictation {
        lateinit var engine: Dictation
        val speech = PhoneThenComputer(
            languages = { OnDeviceSpeech.languages(getApplication()) },
            hear = { pcm, language -> OnDeviceSpeech.hear(getApplication(), pcm, language) },
            fetchModel = { OnDeviceSpeech.fetchModel(getApplication(), it) },
        )
        engine = Dictation(
            scope = viewModelScope,
            begin = { ended ->
                dictationHost.yieldTo(engine)
                store.composerUpload(engine)?.begin()
                val target = engine.recoveryTarget ?: "thread"
                store.dictationCapture.begin(target, ended, keepRecovery = engine.keepsRecovery)
            },
            transcribe = { audio ->
                val upload = store.composerUpload(engine)
                speech.words(
                    engine.localPcm(audio),
                    hasComputerAnswered = engine.state.value.heardSoFar != null,
                    computer = upload?.let {
                        suspend {
                            val ogg = if (DictationCapture.isOggAudio(audio)) audio else MediaCodecOpusEncoder.encode(audio)
                            val words = it.words(ogg, isPreview = false)
                            Dictation.Written(words.text, isUnsure = words.isUnsure, isFromHost = true)
                        }
                    },
                )
            },
            isPermissionRefused = { store.dictationCapture.isPermissionRefused() },
            listenAhead = { ogg ->
                store.composerUpload(engine)?.words(ogg, isPreview = true)?.text
            },
            recoveryStore = store.dictationRecovery,
            onCancel = { store.scope.launch { store.composerUpload(engine)?.reset() } },
        ).apply {
            configure(Dictation.Target.Composer, suspending = false)
            settled = { store.reportDictationFailure(speech.trace, it.code) }
        }
        return engine
    }

    /** True while a Settings wording editor holds half-typed changes so shares and `talk` links wait. */
    var hasUnsavedWordingEdit by mutableStateOf(false)

    /** Puts `words` in the thread's field, after any he already typed, for him to change and send. */
    fun write(words: String) {
        draft("").add(words)
        wantsField = true
    }

    /** "Ask Life" on the app's icon: his thread, its field under the keyboard. Unpaired or in setup, only the app. */
    fun ask() {
        setup.makeWay()
        if (store.pairing.status.value.life == null || setup.isShowing) return
        pages.closeAll(Tab.Life)
        wantsField = true
    }

    /** What another app shared, words and files, goes to the thread's field, for him to read, change and send. */
    fun share(intent: Intent) {
        val shared = Shared.of(intent)
        if (shared.isEmpty) return toasts.post(Toast("There was nothing Life can take.", tone = Toast.Tone.Problem))
        setup.makeWay()
        if (canTakeShares) {
            pages.closeAll(Tab.Life)
            thread.go(Jump.Target.Bottom)
        }
        viewModelScope.launch {
            if (!store.shares.add(shared.words) { intake.take(shared.files, it, FileIntake.From.Share) }) return@launch sayNotKept()
            if (canTakeShares) {
                takeShares()
                wantsField = true
            } else if (store.shares.waiting().isNotEmpty()) {
                toasts.say("What you shared waits in the Life chat")
            }
        }
    }

    private fun sayNotKept() {
        val isFull = getApplication<Application>().filesDir.usableSpace < FULL_BYTES
        toasts.post(Toast(if (isFull) "This phone is full." else "Life couldn’t save it.", tone = Toast.Tone.Problem))
    }

    private val canTakeShares get() = canTakeShares(store.pairing.status.value, setup.isShowing, pairing.offer, hasUnsavedWordingEdit)

    private fun takeShares() {
        if (canTakeShares) store.shares.moveTo(draft(""), fields::keep) { tray.put(it, "") }
    }

    /** His next words answer this answer of Life's; the words already in the field stay. */
    fun reply(entry: ThreadEntry) {
        thread.answeringQuestion = null
        thread.replyingTo = entry
        wantsField = true
    }

    /** "Something else": his next words in the field answer question `question` of `entry`'s answer. */
    fun answerInOwnWords(entry: ThreadEntry, question: Int) {
        thread.replyingTo = null
        val quote = thread.questionText(question, entry)
            ?.let { AnswerPart.plainText(listOf(AnswerPart.Words(it))) }
            ?.trim()
            ?.ifEmpty { null }
            ?: "Life’s question"
        thread.answeringQuestion = QuestionReplyTarget(entry = entry, question = question, quote = quote)
        wantsField = true
    }

    /** Words he typed on a notification of the thread, once: sent as if typed there. Without its pairing they wait in the field, never lost. */
    private fun replied(reply: Reply) {
        // Drop a stale pairing's notification reply without placing its words into the new pairing's field.
        val isIts = store.pairing.load()?.pairingId == reply.pairingId
        store.replyStore.clear()
        if (!isIts) return
        setup.makeWay()
        pages.closeAll(Tab.Life)
        if (thread.ask(reply.words, reply.context, key = reply.key) == null) write(reply.words)
    }

    /** The words of `field` are Life's or on disk as an ask: gone from it at once, there too, so no crash brings them back. */
    fun sent(field: TextFieldState) {
        field.clearText()
        fields.keep()
    }

    /** He left the app, or it is made again (`isLeaving` false: a rotation, a fold). */
    fun wentAway(isLeaving: Boolean) {
        fields.keep()
        if (!isLeaving) return
        discards.endAll()
        draftEdits.onBackground()
        thread.wentToBackground()
        tray.left()
        codes.lock()
        if (hidden.resetForBackground()) {
            pages.closeAll()
        } else {
            val currentHidden = hiddenInLife
            if (currentHidden != null && !currentHidden.isEmpty && hasOpenHiddenPage(currentHidden)) {
                purgeHiddenCaches(clearDetails = true)
                pages.closeAll()
            }
        }
    }

    /** What a failed ask needs, on his computer: its page of AI accounts. */
    fun openAccountsOnComputer() = openOnComputer("agents")

    /** Opens setup step `step` on his computer, and says whether it opened. */
    fun openOnComputer(step: String) {
        viewModelScope.launch {
            try {
                store.api()?.openComputerSetup(step) ?: return@launch
                toasts.say("Open on your computer")
            } catch (e: LifeError) {
                toasts.post(Toast("It didn’t open on your computer.", detail = e.reason, tone = Toast.Tone.Problem))
            }
        }
    }

    /** A link opened while the phone cannot read its pairing. */
    private val waitingLink = WaitingLink()

    val evidence = EvidenceReads(store::api).resetWith { forget() }
    val pluginChat = PluginChatModel(store::api, viewModelScope, cacheRoot = application.cacheDir).resetWith { forget() }
    val people = People(
        store::api,
        cache = store.reads,
        showsHiddenInLife = { hidden.showsHiddenInLife },
        hiddenEpoch = { hidden.epoch },
        isPersonHidden = { hiddenInLife?.personRefs?.contains(it) == true },
        isHiddenKnown = { hiddenInLife != null },
    ).resetWith { forget(clearDisk = false) }
    val matters = Matters(store::api, viewModelScope, hiddenEpoch = { hidden.epoch }).resetWith { forget() }
    val chats = Chats(
        store::api,
        isOutOfReach = { thread.outOfReachSince != null },
        outOfReachReason = { thread.outOfReachReason },
        chatFilesDir = File(application.cacheDir, CHAT_FILES_DIR),
        cache = store.reads,
        unsureUnsendsFile = File(application.filesDir, "unsure-unsends.json"),
        unsureForwardsFile = File(application.filesDir, "unsure-forwards.json"),
        showsHiddenInLife = { hidden.showsHiddenInLife },
        hiddenEpoch = { hidden.epoch },
        sendDoor = object : ChatSendDoor {
            override suspend fun askAndSend(
                card: OwnerComposedMessage,
                isReachable: () -> Boolean,
                sameSecond: () -> List<String>,
                asked: (ref: String, cardVersion: String) -> Unit,
            ) = store.answers.askAndSendTyped(card, isReachable, sameSecond, asked)

            override suspend fun answerCard(
                ref: String,
                cardVersion: String,
                isReachable: () -> Boolean,
            ) = store.answers.answerTypedCard(ref, cardVersion, isReachable = isReachable)

            override suspend fun answerDraft(
                answer: ChatAnswer,
                isReachable: () -> Boolean,
            ) = store.answers.answerDraftCard(answer.request, isSend = answer is ChatAnswer.Card, isReachable = isReachable)
        },
    ) {
        store.settings.phone.value.messagingRows == PhoneSettings.MessagingRows.Person
    }.resetWith { forget() }
    internal val codes = com.ericedouard.life.messaging.OwnerCodes(
        viewModelScope, store::api, application.noBackupFilesDir, store.ownerPrompt, chats,
    ).resetWith { disconnect() }
    val laterVersion = LaterVersion(installedVersion(application), store::api).resetWith { forget() }
    val hostUpdates = store.hostUpdates { laterVersion.offered }.resetWith { forget() }
        .also { updates -> store.isUpdatingComputerCheck = { updates.isUpdatingComputer } }
    val hostMove get() = store.hostMove
    init { registerReset { store.hostMove.syncPairing() } }

    /** Opens the pairing scanner directly (zero Settings hunt, zero unpairing) when moving to a new computer. */
    fun openHostMoveScanner(autoScan: Boolean) {
        pairing.autoScanNext = autoScan
        pages.open(PairPage)
    }
    /** Whether the phone update panel shows: a computer that goes first is updated first (`HostUpdates.Next`). */
    val hasNewVersion: Boolean get() = laterVersion.offered != null && hostUpdates.isPhonesTurn

    /** The entry a link asked for: the thread shows it once it holds it. */
    var entryToShow by mutableStateOf<EntryToShow?>(null)
    private var homeEventReadAt = 0L
    private val lastHomeThreadRead = kotlinx.coroutines.flow.MutableStateFlow<Triple<String, ThreadPage, Long>?>(null)

    var design by mutableStateOf(Design.builtIn)
        private set
    val voice = OwnerVoice(store::ownerVoice, store::api, store.scope).resetWith { forget() }
    val newVoices = NewVoices(store::newVoices).resetWith { forget() }
    val sleptComputer = SleptComputer(viewModelScope) { store.settingsModel.landed }.resetWith { forget() }
    val networkSignIn = NetworkSignIn(store::api, viewModelScope) {
        refreshSettings()
        store.networks.readAgain()
    }
    val look = LookChanges(store::api, viewModelScope, ::tookLook).resetWith { forget() }

    private val faceBitmap: (com.ericedouard.life.answers.Party) -> android.graphics.Bitmap? = { party ->
        party.picture?.id?.let { chats.pictures[it]?.asAndroidBitmap() }
    }
    private val chatPictureBitmap: (String) -> android.graphics.Bitmap? = { id ->
        chats.pictures[id]?.asAndroidBitmap()
    }

    /** What stands in front of him, for words he says rather than types here: the thread's rows only with nothing over them, a
     * page by its ref alone, and nothing from under a sheet or menu, a locked phone or another app. */
    private val stopInThread: suspend (String) -> Boolean = thread::stopNotified
    private val screenInFront: () -> AskedFrom? = {
        screenInFrontOf(
            pages.top,
            isInFront = pages.isInFront && hasWindowFocus && !setup.isShowing,
            latestCard = { ref -> thread.page?.let { RequestThreadItem.latestRef(ref, it::card) } ?: ref },
        ) { thread.rowsInView() }
    }

    /** Whether the app's own window has the focus: a sheet, a dialog or a menu is a window of its own and takes it. */
    var hasWindowFocus = false
    init {
        chats.invalidateCode = codes::invalidate
        viewModelScope.launch {
            snapshotFlow { thread.outOfReachReason }.collect {
                if (it == com.ericedouard.life.connector.OutOfReachReason.UnknownPhone) codes.revoke()
            }
        }
        viewModelScope.launch {
            store.pairing.status.collect { status ->
                codes.pair(!status.isPairedWithLife && Half.Life !in status.unknown)
                hiddenInLife?.let { codes.updateHidden(it.chatRefs + it.personRefs) }
            }
        }
        viewModelScope.launch {
            snapshotFlow { hiddenInLife }.collect { hidden ->
                hidden?.let { codes.updateHidden(it.chatRefs + it.personRefs) }
            }
        }
        store.readScreenInFront = screenInFront
        store.stopInThread = stopInThread
        thread.onRead = chats::readThread
        store.showInFront = showInFront
        store.showUnlock = showUnlock
        store.onForegroundPush = onForegroundPush
        store.onForegroundChat = onForegroundChat
        store.showsHiddenInLife = { hidden.showsHiddenInLife }
        store.hiddenEpoch = { hidden.epoch }
        store.faceBitmap = faceBitmap
        store.chatPictureBitmap = chatPictureBitmap
        CrashAndErrorReporter.installUncaughtHandler(
            consent = store.diagnosticConsent,
            build = AndroidDeviceSignals.currentBuild(),
        )
        viewModelScope.launch(Dispatchers.IO) {
            store.flushReports()
            store.maybeSendHeartbeat()
        }
        if (store.pairing.status.value.let { it.life != null || Half.Life in it.unread }) setup.beginClosed()
        // Release hidden page view tokens as soon as those pages leave either tab's stack (#5468).
        viewModelScope.launch {
            snapshotFlow { Tab.entries.flatMap { pages.stack(it) }.mapTo(mutableSetOf()) { it.id } }.collect { openIds ->
                hiddenPageViews.keys.filterNot { it in openIds }.forEach { shownId ->
                    hiddenPageViews.remove(shownId)?.let(hidden::endView)
                }
            }
        }
        // Life no longer knows this phone: nothing of it stays, on screen or on disk.
        viewModelScope.launch {
            store.pairing.status.map { it.isPairedWithLife }.distinctUntilChanged().drop(1).collect { if (!it) forget() }
        }
        // Surface any unlanded thread dictation recovery clip once paired (never auto-uploading it).
        viewModelScope.launch {
            store.pairing.status.map { it.isPairedWithLife }.distinctUntilChanged().collect { isPaired ->
                if (isPaired) restoreThreadDictationRecovery()
            }
        }
        // Voice-only re-pair or unpair drops cached owner-voice status and candidate clips immediately.
        viewModelScope.launch {
            store.voicePairingIdFlow.drop(1).collect {
                voice.forget()
                newVoices.forget()
            }
        }
        // His thread was read after Sleep now: the computer may be awake, and its settings say how.
        viewModelScope.launch { snapshotFlow { thread.pagesRead }.collect { if (sleptComputer.isAsleep) store.settingsModel.refresh() } }
        // Said on another phone, or in Settings.
        viewModelScope.launch {
            store.settings.phone.map { it.hasNoPendant }.distinctUntilChanged().collect { it?.let(setup::setNoPendant) }
        }
        viewModelScope.launch {
            combine(store.pairing.status, snapshotFlow { Triple(setup.isShowing, pairing.offer, hasUnsavedWordingEdit) }) { _, _ -> }.collect {
                tray.open()
                takeShares()
            }
        }
        // Life answered: what waited for it goes, and what his thread shows no more goes from this phone.
        viewModelScope.launch {
            snapshotFlow { thread.pagesRead }.drop(1).collect {
                tray.goAgain()
                tray.keepSent(keptFileIds(thread.entries))
            }
        }
        viewModelScope.launch { store.savedLogins.offerOn(toasts, viewModelScope) }
        viewModelScope.launch { store.pairing.status.collect { status -> waitingLink.due(status, pairing.isUnderWay)?.let(::openLink) } }
        // Live voice asks (Listening, Transcribing, pre-entry Answering) publish directly to the live notification.
        viewModelScope.launch {
            var lastAskId: String? = null
            store.heyLife.state.collect { ask ->
                val pairingId = store.pairing.load()?.pairingId
                if (ask == null || pairingId == null) {
                    val previous = lastAskId
                    if (previous != null && pairingId != null) store.liveNotifications.clearIfShowing(pairingId, previous)
                    lastAskId = null
                    return@collect
                }
                val nowMs = System.currentTimeMillis()
                lastAskId = ask.id
                store.liveNotifications.publish(
                    LiveNotificationSnapshot.fromAsk(
                        pairingId = pairingId,
                        ask = ask,
                        lastUpdatedMs = nowMs,
                        nowMs = nowMs,
                    ),
                )
            }
        }
        viewModelScope.launch {
            snapshotFlow { store.agents.work to store.agents.workPairingId }.collect { (work, workPairingId) ->
                val w = work ?: return@collect
                val originPairingId = workPairingId ?: return@collect
                val activeLive = store.liveNotifications.current
                val hasActiveAsk = activeLive != null && activeLive.isOngoing && !activeLive.id.startsWith("agents:")
                val nowMs = System.currentTimeMillis()
                if (!hasActiveAsk && store.pairing.load()?.pairingId == originPairingId) {
                    val agentSnap = LiveNotificationSnapshot.fromAgentWork(originPairingId, w, nowMs, nowMs)
                    if (agentSnap != null) {
                        store.liveNotifications.publish(agentSnap)
                    } else if (activeLive?.id?.startsWith("agents:") == true) {
                        store.liveNotifications.clearIfShowing(originPairingId, activeLive.id)
                    }
                }
                if (!shouldPublishHomeGlance(hidden.showsHiddenInLife)) return@collect
                withContext(Dispatchers.IO) {
                    val current = store.pairing.load()?.takeIf { it.pairingId == originPairingId } ?: return@withContext
                    if (!shouldPublishHomeGlance(hidden.showsHiddenInLife)) return@withContext
                    val nextWork = HomeGlance.workOf(w, System.currentTimeMillis())
                    store.watchRelay.updateWork(originPairingId, nextWork.readAt, nextWork.doing, hidden.showsHiddenInLife)
                    if (store.homeGlance.update(originPairingId, current.endpoint.origin, current.endpoint.clientId) { it.copy(work = nextWork) }) {
                        HomeWidget.refresh(getApplication())
                    }
                }
            }
        }
        // Single serialized publisher combining latest thread read and local answer/discard state so an older read never overwrites a newer local settlement.
        viewModelScope.launch {
            combine(lastHomeThreadRead, discards.gone, store.answers.queued, store.answers.states) { read, gone, queued, states ->
                read?.let { (pairingId, page, readAt) ->
                    HomeCardInputs(pairingId, page, readAt, gone, queued.mapTo(mutableSetOf()) { it.request.ref }, states)
                }
            }.collect { inputs ->
                val it = inputs ?: return@collect
                withContext(Dispatchers.IO) {
                    publishHomeCards(it.pairingId, it.page, it.readAt, it.gone, it.queuedRefs, it.states)
                }
            }
        }
        viewModelScope.launch { store.reply.collect { if (it != null && store.reply.compareAndSet(it, null)) replied(it) } }
        // A link nobody said yes to goes as its page closes. One he did goes on, and says how it ended.
        viewModelScope.launch {
            var wasOnPairing = false
            snapshotFlow { pages.isOpen(PairPage) to pairing.isUnderWay }.collect { (isOnPairing, isUnderWay) ->
                if (!isOnPairing && !isUnderWay) pairing.leave(wasSeen = wasOnPairing)?.let(toasts::post)
                wasOnPairing = isOnPairing
            }
        }
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                store.reads.dropOthers()
                store.files.dropOthers()
                store.dismissedAppearances.dropOthers()
                val scope = currentDismissalScope()
                val savedDismissals = store.dismissedAppearances.load(scope)
                withContext(Dispatchers.Main) {
                    if (currentDismissalScope() == scope) {
                        val base = if (dismissedAppearances.scope == scope) dismissedAppearances else DismissedThreadAppearances(scope = scope)
                        val merged = base.mergeMatching(savedDismissals)
                        val shouldSave = dismissalsDirtyBeforeRestore || merged != savedDismissals
                        dismissedAppearances = merged
                        dismissalsRestored = true
                        dismissalsDirtyBeforeRestore = false
                        if (shouldSave) {
                            withContext(Dispatchers.IO) { store.dismissedAppearances.save(merged) }
                        }
                    }
                }
                store.clipAudio.clearOthers(store.currentVoicePairingId())
                // What the app's end cut as it was copied, left open, kept for a chat page, or recorded as a voice sample.
                for (cut in listOf(ADDING, OPENED, CHAT_FILES_DIR, VOICE_SAMPLE_DIR)) File(application.cacheDir, cut).deleteRecursively()
                store.api()?.let { store.reads.read(it.pairingId, DESIGN) }
            }?.let(Design::of)?.let { design = it }
        }
    }

    override fun onCleared() {
        codes.disconnect()
        pluginChat.forget()
        // Another one may have taken its place.
        if (store.readScreenInFront === screenInFront) store.readScreenInFront = null
        if (store.stopInThread === stopInThread) store.stopInThread = null
        if (store.showInFront === showInFront) store.showInFront = null
        if (store.showUnlock === showUnlock) store.showUnlock = null
        if (store.onForegroundPush === onForegroundPush) store.onForegroundPush = null
        if (store.onForegroundChat === onForegroundChat) store.onForegroundChat = null
        if (store.faceBitmap === faceBitmap) store.faceBitmap = null
        if (store.chatPictureBitmap === chatPictureBitmap) store.chatPictureBitmap = null
    }

    /** Surfaces any unlanded thread dictation recovery clip once paired (never auto-uploading it). */
    private suspend fun restoreThreadDictationRecovery() {
        val recovered = withContext(Dispatchers.IO) {
            val pending = store.dictationRecovery.latestPending("thread") ?: return@withContext null
            val pcm = runCatching { store.dictationRecovery.loadPcm(pending.id) }.getOrNull()?.takeIf { it.isNotEmpty() }
                ?: return@withContext null
            Triple(pending.id, pcm, pending.createdAtMs)
        } ?: return
        if (store.pairing.status.value.isPairedWithLife && dictationHost.owner == ComposerOwner.Thread) {
            dictationHost.restorePendingRecovery(recovered.first, recovered.second, createdAtMs = recovered.third)
        }
    }

    /** Paired with Life, perhaps another: every page of the last one closes but the pairing page, which says how pairing goes.
     * Why his thread did not read, or null. */
    private suspend fun paired(): String? {
        val computer = store.pairing.load()?.endpoint?.let { it.macLink?.mac ?: it.origin }
        setup.begin(on = computer)
        forget(kept = PairPage)
        viewModelScope.launch { codes.pair() }
        viewModelScope.launch { restoreThreadDictationRecovery() }
        viewModelScope.launch { store.settingsModel.refresh() }
        viewModelScope.launch { readLook() }
        viewModelScope.launch { laterVersion.read() }
        store.proveWebAddress()
        return if (thread.refresh()) null else thread.problem
    }

    /** "Open Life" at setup's end: his thread, whatever was open behind. */
    fun finishSetup() {
        pages.closeAll()
        setup.close()
        viewModelScope.launch { store.settingsModel.refresh() }
        refresh()
    }

    /** Whether he has no pendant, for Life too (`phone.noPendant`), so it stops asking about one. */
    fun sayNoPendant(hasNone: Boolean) {
        setup.setNoPendant(hasNone)
        store.scope.launch {
            val save = store.settingsModel.save(PhoneSettings.NO_PENDANT, JsonPrimitive(hasNone))
            if (save is SettingSave.Refused || save is SettingSave.Unknown) toasts.say("Your computer wasn’t told about your pendant.")
        }
    }

    private suspend fun forget(kept: Page? = null) {
        pages.closeAll(kept)
        onReset.forEach { it() }
        dismissalsRestored = false
        dismissalsDirtyBeforeRestore = false
        dismissedAppearances = DismissedThreadAppearances(scope = currentDismissalScope())
        com.ericedouard.life.messaging.clearCopiedPhotos(getApplication<Application>().cacheDir)
        entryToShow = null
        hasUnsavedWordingEdit = false
        dictationHost.onPairingChanged()
        dictationEnding = null
        homeEventReadAt = 0L
        lastHomeThreadRead.value = null
        design = Design.builtIn
        store.playback.forget()
        store.pairedApps.forget()
        store.connectedLives.forget()
        store.profileChanges.forget()
        withContext(Dispatchers.IO) {
            store.reads.dropOthers()
            store.files.dropOthers()
            store.dismissedAppearances.clear()
            store.clipAudio.clear()
            runCatching { File(getApplication<Application>().cacheDir, VOICE_SAMPLE_DIR).deleteRecursively() }
            store.homeGlance.clear()
            store.watchRelay.clear()
            HomeWidget.refresh(getApplication())
        }
    }

    private data class HomeCardInputs(
        val pairingId: String,
        val page: ThreadPage,
        val readAt: Long,
        val gone: Map<String, com.ericedouard.life.answers.AnswerRequest>,
        val queuedRefs: Set<String>,
        val states: Map<String, com.ericedouard.life.answers.ActionState>,
    )

    private fun publishHomeCards(
        pairingId: String,
        page: ThreadPage,
        readAt: Long,
        gone: Map<String, AnswerRequest>,
        queuedRefs: Set<String>,
        answerStates: Map<String, ActionState>,
    ) {
        val current = store.pairing.load()?.takeIf { it.pairingId == pairingId } ?: return
        if (!shouldPublishHomeGlance(hidden.showsHiddenInLife)) return
        val cards = HomeGlance.cardsOf(page, readAt, current.endpoint.origin, current.endpoint.clientId) { ask ->
            HomeGlance.isLocallyHandled(ask, ask.isDiscarded(gone), queuedRefs, answerStates)
        }
        WatchSnapshotBuilder.cardsOf(page, readAt, hidden.showsHiddenInLife) { ask ->
            HomeGlance.isLocallyHandled(ask, ask.isDiscarded(gone), queuedRefs, answerStates)
        }?.let { (at, count, items) ->
            store.watchRelay.updateCards(pairingId, at, count, items, hidden.showsHiddenInLife)
        }
        if (store.homeGlance.update(pairingId, current.endpoint.origin, current.endpoint.clientId) { it.copy(cards = cards) }) {
            HomeWidget.refresh(getApplication())
        }
    }

    private fun refreshHomeEvent() {
        if (!shouldPublishHomeGlance(hidden.showsHiddenInLife)) return
        val asked = System.currentTimeMillis()
        if (asked - homeEventReadAt < HomeGlance.EVENT_READS_EVERY_MILLIS) return
        homeEventReadAt = asked
        viewModelScope.launch {
            val current = withContext(Dispatchers.IO) { store.pairing.load() } ?: return@launch
            val read = runCatching { store.api()?.takeIf { it.pairingId == current.pairingId }?.readNextCalendarEvent() }.getOrNull() ?: return@launch
            withContext(Dispatchers.IO) {
                if (store.pairing.load()?.pairingId != current.pairingId) return@withContext
                if (!shouldPublishHomeGlance(hidden.showsHiddenInLife)) return@withContext
                val event = HomeGlance.NextEvent(readAt = asked, event = HomeGlance.eventOf(read.event))
                store.watchRelay.updateEvent(current.pairingId, asked, WatchSnapshotBuilder.eventOf(event.event), hidden.showsHiddenInLife)
                if (store.homeGlance.update(current.pairingId, current.endpoint.origin, current.endpoint.clientId) { it.copy(nextEvent = event) }) {
                    HomeWidget.refresh(getApplication())
                }
            }
        }
    }

    /** The look he set, as Life keeps it. Unreachable, or a catalog this build cannot draw whole: it stays as it is. */
    suspend fun readLook() {
        val api = store.api() ?: return
        try {
            // Never between a change of his and its answer: what it read would be older.
            look.inTurn { tookLook(api, api.readDesignCatalog()) }
        } catch (_: LifeError) {
        }
    }

    private suspend fun tookLook(api: LifeAPI, text: String) {
        // Paired again meanwhile: another Life's answer.
        if (store.pairing.load()?.pairingId != api.pairingId) return
        design = Design.of(text) ?: return
        withContext(Dispatchers.IO) { store.reads.write(api.pairingId, DESIGN, text) }
    }

    /** Settings, then the page `place` names: static links (`computer/updates`, etc.) open at once even before Settings loads. */
    private fun openSettingsAt(place: String?) {
        if (place == "computer/updates") {
            pages.replace(SettingsPathPage(SettingsPath.Updates))
            return
        }
        pages.replace(SettingsPage)
        if (place == null) return
        val model = store.settingsModel
        SettingsMap.openingOfLink(place, model.view)?.let {
            openSettings(it)
            return
        }
        viewModelScope.launch {
            launch { model.refresh() }
            when (val end = model.endOfLink(place, pages)) {
                is SettingsLinkEnd.Opens -> openSettings(end.opening)
                SettingsLinkEnd.IsNowhere -> toasts.say("This setting isn’t available here.")
                SettingsLinkEnd.Left -> {}
            }
        }
    }

    /** He asks for his settings again. */
    fun refreshSettings() {
        viewModelScope.launch { readSettings() }
    }

    suspend fun readSettings() {
        thread.refresh()
        store.settingsModel.refresh()
        store.settingsModel.refreshIntegrations()
    }

    /** Check, on the card `ref`: Life reads it again and says whether his answer came. */
    fun check(ref: String) {
        viewModelScope.launch {
            if (!thread.refresh()) return@launch toasts.say("Life can’t say yet. Try again when your computer answers.")
            val card = thread.page?.card(ref) ?: return@launch
            if (store.answers.isLifesDoubt(card)) toasts.say("Life isn’t sure it went. Look for it before you answer again.")
            else store.answers.checked(card)
        }
    }

    /** Discard, on a card or chat draft: the draft goes from every page at once, and Life hears it once its Undo is over. */
    fun discard(
        option: RequestForOwner.Option,
        card: RequestForOwner,
        cardNow: () -> RequestForOwner? = { thread.page.cardToAnswer(card.ref) },
    ) {
        val about = "discard-${card.ref}"
        draftEdits.setAside(card.ref)
        val isGone = discards.discard(
            option, card, DRAWN_DRAFT_FIELDS, cardNow = cardNow, ended = {
                toasts.withdraw(about)
                draftEdits.forget(card.ref)
            },
            refused = { why -> toasts.post(Toast("Draft not discarded", detail = why, tone = Toast.Tone.Problem)) },
            unsure = { why -> toasts.post(Toast("Life may not have discarded it", detail = why, tone = Toast.Tone.Problem)) },
        )
        if (!isGone) return
        val undo = Toast.Action("Undo") {
            discards.undo(card.ref)
            toasts.withdraw(about)
        }
        toasts.post(Toast("Draft discarded", action = undo), about, Discards.UNDO_MILLIS)
        if (pages.top.page == CardPage(card.ref)) pages.back()
    }

    /** Quietly hides an open card's current appearance from the thread until its version or evidence changes (`#5489`). */
    fun dismissFromThread(ask: RequestThreadItem) {
        val scope = currentDismissalScope() ?: return
        val base = if (dismissedAppearances.scope == scope) dismissedAppearances else DismissedThreadAppearances(scope = scope)
        val next = base.dismiss(ask)
        if (next == base) return
        dismissedAppearances = next
        if (dismissalsRestored) {
            viewModelScope.launch(Dispatchers.IO) { store.dismissedAppearances.save(next) }
        } else {
            dismissalsDirtyBeforeRestore = true
        }
        val about = "dismiss-${ask.ref}"
        val undo = Toast.Action("Undo") {
            undoDismissFromThread(ask.ref)
            toasts.withdraw(about)
        }
        toasts.post(Toast("Hidden from thread", action = undo), about, Discards.UNDO_MILLIS)
    }

    /** Restores a quietly hidden card appearance in the thread (`#5489`). */
    fun undoDismissFromThread(ref: String) {
        val scope = currentDismissalScope() ?: return
        if (dismissedAppearances.scope != scope) return
        val next = dismissedAppearances.undo(ref)
        if (next == dismissedAppearances) return
        dismissedAppearances = next
        if (dismissalsRestored) {
            viewModelScope.launch(Dispatchers.IO) { store.dismissedAppearances.save(next) }
        } else {
            dismissalsDirtyBeforeRestore = true
        }
    }

    /** Saves the active hand edit without sending; restores words on refusal and refreshes on success (A161). */
    fun commitDraftEdit(onSaved: (() -> Unit)? = null) {
        val submission = draftEdits.commit() ?: return
        val request = submission.toAnswerRequest() ?: return
        val capturedPairing = store.pairing.load()?.pairingId
        viewModelScope.launch {
            draftEdits.waitForHandBack(submission.edit.matter)
            val state = store.answers.editDraft(request)
            if (store.pairing.load()?.pairingId != capturedPairing) return@launch
            val made = state.result?.editedCard?.cardVersion
            val succeeded = state is ActionState.Succeeded
            draftEdits.saveSettled(submission.edit.ref, isTaken = succeeded, madeVersion = made)
            if (succeeded) {
                thread.refresh()
                onSaved?.invoke()
            } else if (state !is ActionState.Idle) {
                val why = (state as? ActionState.Failed)?.failure?.reason ?: "Couldn’t save your edit."
                toasts.post(Toast("Draft not saved", detail = why, tone = Toast.Tone.Problem))
            }
        }
    }

    /** Toggles temporary "Show hidden for now" inside `Settings > Privacy > Hidden` (#5468). */
    suspend fun setShowsHiddenInLife(show: Boolean) {
        if (!hidden.setRevealing(show)) return
        if (!show) withContext(Dispatchers.IO) { store.reads.clear() }
        store.settingsModel.refresh()
        refreshAfterVisibilityChange()
    }

    /** Hides a person, chat, or matter in Life with Undo toast (#5468). */
    fun hideInLife(target: HiddenInLifeTarget) {
        viewModelScope.launch {
            val api = store.api() ?: return@launch toasts.say("Life isn’t reachable right now.")
            try {
                api.changeHiddenInLife(ChatMarksChange(target.scope, hiddenInLife = true))
                when (target) {
                    is HiddenInLifeTarget.Chat -> codes.invalidate(setOf(target.ref))
                    is HiddenInLifeTarget.Person -> codes.invalidate(setOf(target.ref))
                    is HiddenInLifeTarget.Matter -> Unit
                }
                store.clearDeliveredNotifications()
                store.settingsModel.refresh()
                hidden.afterHide()
                refreshAfterVisibilityChange()
                toasts.post(Toast("Hidden in Life", action = Toast.Action("Undo") { showInLife(target, showToast = false) }))
            } catch (e: LifeError) {
                toasts.post(Toast("Couldn’t hide in Life", detail = e.reason, tone = Toast.Tone.Problem))
            }
        }
    }

    /** Restores visibility of a hidden person, chat, or matter in Life (#5468). */
    fun showInLife(target: HiddenInLifeTarget, showToast: Boolean = true) {
        viewModelScope.launch {
            val api = store.api() ?: return@launch toasts.say("Life isn’t reachable right now.")
            try {
                api.changeHiddenInLife(ChatMarksChange(target.scope, hiddenInLife = false))
                store.settingsModel.refresh()
                refreshAfterVisibilityChange()
                if (showToast) toasts.say("Shown in Life")
            } catch (e: LifeError) {
                toasts.post(Toast("Couldn’t show in Life", detail = e.reason, tone = Toast.Tone.Problem))
            }
        }
    }

    private fun hasOpenHiddenPage(currentHidden: HiddenInLife): Boolean =
        Tab.entries.any { tab ->
            pages.stack(tab).any { shown ->
                when (val page = shown.page) {
                    is SettingsPathPage -> page.path == SettingsPath.Privacy(PrivacyPage.Hidden)
                    is PersonPage -> page.ref in currentHidden.personRefs
                    is MatterPage -> page.id in currentHidden.allHiddenMatterIDs
                    is MatterHistoryPage -> page.id in currentHidden.allHiddenMatterIDs
                    is MatterInstructionsPage -> page.id in currentHidden.allHiddenMatterIDs
                    is ChatPage -> {
                        val resolved = chats.resolvedChatPage(page.target, page.around)
                        val target = resolved?.effectiveTarget ?: page.target
                        val chat = resolved?.chat
                        (target.chat ?: chat?.ref)?.let { it in currentHidden.chatRefs } == true ||
                            (target.person ?: chat?.person ?: chat?.personNotify?.person)?.let { it in currentHidden.personRefs } == true
                    }
                    else -> false
                }
            }
        }

    private fun purgeHiddenCaches(clearDetails: Boolean) {
        store.search.forget()
        chats.purgeHiddenCaches(includeLists = true, clearDetails = clearDetails, clearDisk = false)
        people.forget(clearDisk = false)
        store.agents.forgetWork()
        thread.clearRevealedHistory(clearDisk = false)
        lastHomeThreadRead.value = null
        if (clearDetails) {
            hiddenPageViews.clear()
            matters.forget()
        }
        viewModelScope.launch(Dispatchers.IO) {
            store.reads.clear()
            store.homeGlance.clear()
            store.watchRelay.clearContent()
            HomeWidget.refresh(getApplication())
            if (clearDetails) store.clearClipCache()
        }
    }

    private fun refreshAfterVisibilityChange() {
        viewModelScope.launch { thread.refresh() }
        viewModelScope.launch { chats.list.refresh() }
        viewModelScope.launch { chats.archived.refresh() }
        viewModelScope.launch { people.loadDirectory() }
        viewModelScope.launch { store.agents.refreshWork() }
    }
    /** He asks for the thread again: Try again, on a read that failed. */
    fun refresh(): Job = viewModelScope.launch { thread.refresh() }

    /** A pairing link he scanned: offered on its page, opened again if he left it meanwhile. False: it is no link of Life's. */
    fun offerPairing(link: String, autoStartIfFirst: Boolean = false): Boolean = offer(link, pages::open, autoStartIfFirst)

    private fun offer(link: String, open: (Page) -> Unit, autoStartIfFirst: Boolean = false): Boolean {
        if (pairing.isUnderWay) {
            toasts.say("Still pairing. Open that link again once it’s done.")
            return true
        }
        val isOffered = pairing.offer(link, autoStartIfFirst)
        // The pairing page would be behind setup: said where he is.
        if (!isOffered && isInSetup(store.pairing.status.value)) toasts.say(pairing.problem.orEmpty()) else open(PairPage)
        return isOffered
    }

    /** A search result opens what it found: a page, or its place in the Life chat. */
    internal fun openFind(find: Find) {
        when (find.kind) {
            Kind.People -> pages.open(PersonPage(find.ref, find.title))
            Kind.Matters -> pages.open(MatterPage(find.ref, find.title))
            Kind.Projects -> pages.open(ProjectPage(find.ref, find.title))
            Kind.Settings -> {
                val view = store.settingsModel.view
                val place = store.reportedPendant.state.value.place(
                    isConnectedHere = store.pendant.status.value.link.isConnectedHere,
                    hasKnownPendant = store.pendant.chosen.value != null,
                )
                SettingsFind.all(view, true, place).firstOrNull { it.searchID == find.ref && it.isBuilt }?.openingIn(view)?.let { openSettings(it) }
            }
            Kind.AskedLife -> {
                pages.closeAll(Tab.Life)
                if (find.entry != null) {
                    entryToShow = EntryToShow(find.entry, thread.pagesRead)
                    refresh()
                } else thread.go(Jump.Target.Row(find.ref))
            }
            else -> pages.open(EvidencePage(find.ref))
        }
    }

    /** A link in Life's words. False: it is no link of Life's. A pairing link there is only words: he scans, opens or pastes one. */
    fun openFromWords(link: String): Boolean {
        if (!link.startsWith("life:", ignoreCase = true)) return false
        if (link.startsWith("life://open")) openLink(link)
        else if (!link.startsWith("life://")) openRef(LinkAction.decoded(link.substring("life:".length)))
        return true
    }

    /** A link from outside the app (a `life://` address): it navigates or offers a pairing, never acts. */
    fun openLink(link: String) {
        val action = LinkAction.of(link)
        if (action == LinkAction.Pair) {
            offer(link, pages::replace)
            return
        }
        val endpoint = store.pairing.load()?.endpoint ?: return waitingLink.keep(link, store.pairing.status.value)
        if (action != LinkAction.Ignore) setup.makeWay()
        when (action) {
            is LinkAction.Open ->
                if (action.isForAnotherPairing(endpoint)) toasts.say("That link is from another pairing.")
                else {
                    pages.closeAll(Tab.Life)
                    // Any app may send a link: only one stamped by this app, as its notifications are, opens his computer's screen.
                    if (action.client != null) openRef(action.ref) else pages.open(pageOf(action.ref))
                }
            is LinkAction.Screen ->
                if (action.isForAnotherPairing(endpoint)) toasts.say("That link is from another pairing.")
                else open(action.screen)
            LinkAction.Pair, LinkAction.Ignore -> {}
        }
    }

    /** One explicit tap to unlock his computer over the Mac link (C3). */
    suspend fun unlockHost(): HostUnlock.Outcome = store.unlockHost()

    /** Starts an unlock on `store.scope` so closing the screen mid-unlock never drops `LeftTyped` or `Wrong`. */
    fun launchUnlockHost() {
        store.scope.launch { store.unlockHost() }
    }

    /** Opens the direct-to-deck voice naming screen focused on `ref` (used by `CardRoute` without adding a `cards -> voice` edge). */
    internal fun voicesPageFor(ref: String): Page = VoicesPage(initialRef = ref)

    /** A `life:` ref tapped in Life's words, or linked. */
    fun openRef(ref: String) {
        // A broken setup's notification opens its fix, as its line in the thread does.
        thread.knownPage?.card(ref)?.card?.takeIf { it.isBrokenSetup }?.let { return openFix(it) }
        val page = pageOf(ref)
        pages.open(if (page is CardPage) cardPage(page.ref) else page)
    }

    private fun open(screen: ScreenLink) {
        screenLinkPage(screen)?.let { pages.replace(it); return }
        when (screen) {
            ScreenLink.Thread -> pages.closeAll(Tab.Life)
            ScreenLink.Share -> if (!hasUnsavedWordingEdit) pages.closeAll(Tab.Life) else Unit
            ScreenLink.Talk -> if (!hasUnsavedWordingEdit) {
                pages.closeAll(Tab.Life)
                wantsField = true
            } else {
                Unit
            }
            ScreenLink.ComputerScreen -> {
                pages.replace(SettingsPage)
                openSettings(SettingsOpening(listOf(SettingsPath.Area(SettingsArea.Computer))))
            }
            ScreenLink.PairNewComputer -> {
                store.hostMove.markMoving()
                openHostMoveScanner(autoScan = true)
            }
            ScreenLink.AgentWork -> {
                pages.closeAll(Tab.Life)
                isSessionPillOpen = store.pairing.status.value.life != null
            }
            ScreenLink.Messaging -> pages.closeAll(Tab.Messaging)
            is ScreenLink.Settings -> openSettingsAt(screen.place)
            is ScreenLink.Entry -> {
                pages.closeAll(Tab.Life)
                entryToShow = EntryToShow(screen.id, thread.pagesRead)
                maybeStartLiveVoiceForEntry(screen.id)
                refresh()
            }
            ScreenLink.Pendant, ScreenLink.PendantPair, ScreenLink.PendantLight, ScreenLink.Voices -> Unit
        }
    }

    private var pendingLiveVoiceEntryId: Int? = null

    /** Starts live voice with `greets = true` if the tapped answer notification's entry has `startsLiveVoice: true`
     * and is under a minute old. Never from the background. */
    private fun maybeStartLiveVoiceForEntry(entryId: Int) {
        if (!store.isAppInFront && !thread.isInFront) return
        val existing = thread.page
        if (existing != null && tryStartLiveVoiceFromPage(entryId, existing)) {
            pendingLiveVoiceEntryId = null
            return
        }
        pendingLiveVoiceEntryId = entryId
    }

    private fun tryStartLiveVoiceFromPage(entryId: Int, page: com.ericedouard.life.thread.ThreadPage): Boolean {
        val entry = page.entries.firstOrNull { it.id == entryId } ?: return false
        if (!entry.startsLiveVoice) return true
        val anchor = entry.answeredAt ?: entry.at
        val ageMs = Instant.now().toEpochMilli() - anchor.toEpochMilli()
        if (com.ericedouard.life.livevoice.isLiveVoiceNotificationFresh(ageMs)) store.startLiveVoiceAskedIn(entryId)
        return true
    }

    private companion object {
        const val DESIGN = "design"
        const val FULL_BYTES = 1L shl 20
        const val ADDING = "adding"
    }
}

/** File IDs shown in `entries`: sent attachments, and the files and pictures its answers show. */
internal fun keptFileIds(entries: List<ThreadEntry>): Set<String> = buildSet {
    for (entry in entries) {
        for (file in entry.files) add(file.id)
        val answer = entry.answer ?: continue
        for (part in AnswerPart.of(answer)) {
            when (val block = (part as? AnswerPart.Block)?.block) {
                is LifeBlock.Files -> for (file in block.files) add(file.id)
                is LifeBlock.Pictures -> for (ref in block.refs) ThreadFile.madePicture(ref)?.id?.let(::add)
                else -> Unit
            }
        }
    }
}

/** Direct page destinations for typed [ScreenLink] routes. */
internal fun pageSurface(shown: TabbedPages.Shown): String = when (shown.page) {
    null -> when (shown.tab) {
        Tab.Life -> "ask_life"
        Tab.Messaging -> "chat_list"
        Tab.Search -> "search"
    }
    PairPage -> "pairing"
    PairPendantPage, ReplacePendantPage -> "pendant_pair"
    PendantPage -> "pendant_sync"
    is RecordVoicePage, is VoicesPage -> "voice_setup"
    is ChatPage, is DraftLandingPage -> "chat_send"
    ArchivedChatsPage -> "chat_list"
    is CardPage, is AppointmentPage -> "card_action"
    is ComputerScreenPage -> "computer_screen"
    is MatterPage, is MatterHistoryPage, is MatterInstructionsPage -> "matter"
    is PersonPage -> "person"
    PluginChatPage -> "plugin_chat"
    is ArtifactPreviewPage -> "artifact_preview"
    SettingsPage, is SettingsPathPage -> "settings"
    else -> "other"
}

internal fun screenLinkPage(screen: ScreenLink): Page? = when (screen) {
    ScreenLink.Pendant, ScreenLink.PendantPair, ScreenLink.PendantLight -> PendantPage
    ScreenLink.Voices -> VoicesPage()
    else -> null
}

/** The page a `life:` ref opens. A kind with a page of its own is one more case here; any other is read in Life's words. */
fun pageOf(ref: String): Page {
    val kind = LifeRef.of(ref).kind
    val person = People.pageOf(ref)
    val message = MessageRef.parse(ref)
    return when {
        ref == "voices" -> VoicesPage()
        kind == "requestForOwner" -> CardPage(ref)
        kind == "appointment" -> AppointmentPage(appointmentId = ref)
        kind == "chat" && ChatRef.parse(ref) != null -> ChatPage(ChatTarget(chat = ref), name = null)
        kind == "message" && message != null -> ChatPage(message.chatTargetOrEmpty(), name = null, around = message.description)
        person != null -> PersonPage(person)
        Matters.hasPage(ref) -> MatterPage(ref)
        ArtifactRef.parse(ref) != null -> ArtifactPreviewPage(ArtifactRef.parse(ref)!!)
        else -> EvidencePage(ref)
    }
}

/** What a step of setup opens over it, Back returning to that step: chat sign-in, voice teaching, pairing again, the
 * computer's password, and Updates where one side is too old. */
internal fun opensOverSetup(page: Page?): Boolean = when (page) {
    is RecordVoicePage, is PairPage, is UnlockPage -> true
    is SettingsPathPage -> page.path is SettingsPath.ReconnectNetwork || page.path == SettingsPath.Updates
    else -> false
}
