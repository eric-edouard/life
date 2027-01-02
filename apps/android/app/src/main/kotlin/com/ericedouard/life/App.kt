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
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.Discards
import com.ericedouard.life.answers.DraftEditStore
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.MatterHoldLease
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.cards.cardToAnswerWithMatter
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.dictation.DictationEnding
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.evidence.EvidenceReads
import com.ericedouard.life.files.FileIntake
import com.ericedouard.life.files.FileTray
import com.ericedouard.life.files.OPENED
import com.ericedouard.life.onboarding.HealthStep
import com.ericedouard.life.home.HomeGlance
import com.ericedouard.life.home.HomeWidget
import com.ericedouard.life.onboarding.LocationStep
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.matters.Matters
import com.ericedouard.life.matters.holdMatter
import com.ericedouard.life.messaging.CHAT_FILES_DIR
import com.ericedouard.life.messaging.ChatNotificationPayload
import com.ericedouard.life.messaging.ChatSendDoor
import com.ericedouard.life.messaging.Chats
import com.ericedouard.life.messaging.OwnerComposedMessage
import com.ericedouard.life.onboarding.Setup
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingModel
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.onboarding.PendantStep
import com.ericedouard.life.people.People
import com.ericedouard.life.pluginchat.PluginChatModel
import com.ericedouard.life.push.ForegroundNotificationRouter
import com.ericedouard.life.push.LiveNotificationSnapshot
import com.ericedouard.life.push.Push
import com.ericedouard.life.search.Find
import com.ericedouard.life.settings.HiddenInLife
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.HiddenRevealController
import com.ericedouard.life.settings.hub.PairPage
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.hub.SettingsPathPage
import com.ericedouard.life.settings.networks.NetworkSignIn
import com.ericedouard.life.settings.phone.AndroidDeviceSignals
import com.ericedouard.life.settings.phone.CrashAndErrorReporter
import com.ericedouard.life.settings.phone.LookChanges
import com.ericedouard.life.connector.PhoneReport
import com.ericedouard.life.settings.PhoneSettings
import com.ericedouard.life.settings.phone.SleptComputer
import com.ericedouard.life.settings.readDesignCatalog
import com.ericedouard.life.settings.shouldPublishHomeGlance
import com.ericedouard.life.share.Shared
import com.ericedouard.life.share.canTakeShares
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.pairing.WaitingLink
import com.ericedouard.life.signin.offerOn
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.thread.AnswerFields
import com.ericedouard.life.thread.DismissedThreadAppearances
import com.ericedouard.life.thread.EntryToShow
import com.ericedouard.life.thread.FieldWords
import com.ericedouard.life.thread.Jump
import com.ericedouard.life.onboarding.NotificationsStep
import com.ericedouard.life.thread.QuestionReplyTarget
import com.ericedouard.life.thread.Reply
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.thread.add
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.ui.Design
import com.ericedouard.life.unlock.UnlockPage
import com.ericedouard.life.update.LaterVersion
import com.ericedouard.life.update.installedVersion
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

    val store = Store.of(application)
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
    internal fun currentDismissalScope(): String? =
        store.pairing.load()?.let { DismissedThreadAppearances.pairingScope(it.endpoint.origin, it.endpoint.clientId) }
    /** Pairing-scoped quiet thread dismissals (`#5489`), holding opaque SHA-256 digests only. */
    var dismissedAppearances by mutableStateOf(DismissedThreadAppearances(scope = currentDismissalScope()))
        internal set
    internal var dismissalsRestored = false
    internal var dismissalsDirtyBeforeRestore = false
    private val matterHoldLease = MatterHoldLease(
        scope = store.scope,
        hold = { matter, isHis ->
            val api = store.api() ?: return@MatterHoldLease false
            runCatching { api.holdMatter(matter, isHis); true }.getOrDefault(false)
        },
        pairing = { store.pairing.load()?.pairingId },
    )
    private val answerFields = AnswerFields()

    /** Shared hand-edit draft store across cards, matters, and chats (Order T5: A161, A162). */
    val draftEdits = DraftEditStore(
        lease = matterHoldLease,
        pairing = { store.pairing.load()?.pairingId },
        onDropAnswerTargets = answerFields::drop,
        onMoveAnswerTargets = answerFields::move,
    ).resetWith { startOver() }
    val hidden: HiddenRevealController = HiddenRevealController(onPurge = ::purgeHiddenCaches).resetWith { resetForBackground() }
    internal val hiddenPageViews = mutableMapOf<String, String>().resetWith { clear() }
    val hiddenInLife: HiddenInLife? get() = store.settingsModel.view?.hiddenInLife

    /** Opens a hidden person, chat, or matter from Settings and ties its view token to its stack entry (#5468). */
    fun openHiddenPage(page: Page) = doOpenHiddenPage(page)

    /** Opens the top-level Settings screen without requiring callers to depend on `settings.hub`. */
    fun openSettingsHome() = pages.open(com.ericedouard.life.settings.hub.SettingsPage)

    /** Opens a settings route from any package without requiring callers to depend on `settings.hub`. */
    fun openSettings(opening: com.ericedouard.life.settings.SettingsOpening) =
        com.ericedouard.life.settings.hub.openSettingsHub(this, opening)

    /** Opens the settings ask/search screen without requiring subpackages to depend on `settings.hub`. */
    fun openSettingsAsk(ask: com.ericedouard.life.settings.SettingsAsk) =
        pages.open(com.ericedouard.life.settings.hub.SettingsAskPage(ask))

    /** Opens the Encryption settings page without requiring callers to depend on `settings.hub`. */
    fun openEncryption() = pages.open(com.ericedouard.life.settings.hub.EncryptionPage)

    /** Opens a card page (resolving direct-launch pages via `cardPage`) without requiring callers to import `cards/`. */
    fun openCard(ref: String) = pages.open(cardPage(ref))

    /** Opens a plain `CardPage(ref)` directly (used by `screen/` when stepping back from computer screen). */
    fun openCardExact(ref: String) = pages.open(com.ericedouard.life.cards.CardPage(ref))

    /** If `page` is a `CardPage`, returns its ref; otherwise null. */
    fun cardPageRef(page: Page?): String? = (page as? com.ericedouard.life.cards.CardPage)?.ref

    /** Resolves a card to answer from the thread or any loaded matter without requiring callers to import `cards/`. */
    fun cardToAnswerFor(ref: String): RequestForOwner? = cardToAnswerWithMatter(ref)

    /** Opens a matter page without requiring callers to import `matters/`. */
    fun openMatter(id: String, name: String) = pages.open(com.ericedouard.life.matters.MatterPage(id, name))

    /** Opens a person page without requiring callers to import `people/`. */
    fun openPerson(ref: String, name: String? = null, chatTarget: com.ericedouard.life.messaging.ChatTarget? = null) =
        pages.open(com.ericedouard.life.people.PersonPage(ref, name, chatTarget = chatTarget))

    /** The computer's OS, resolved without requiring `settings` to import `update`. */
    val computerSystem: com.ericedouard.life.settings.ComputerSystem
        get() = com.ericedouard.life.update.computerSystemOf(hostUpdates.status?.platform)

    /** Opens the side-chat page without requiring callers to import `pluginchat/`. */
    fun openPluginChat() = pages.open(PluginChatPage)

    /** Whether `ref` resolves to an inline-unfoldable evidence record (`EvidencePage`). */
    fun isEvidenceRef(ref: String): Boolean = pageOf(ref) is com.ericedouard.life.evidence.EvidencePage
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
    private val foregroundRouter = ForegroundNotificationRouter()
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

    /** Text field state for an open card-answer target, kept in the UI layer so `answers/` stays free of Compose UI. */
    fun answerField(target: String): TextFieldState = answerFields.of(target, draftEdits)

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
    val dictationHost: DictationHost by lazy { createDictationHost() }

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

    internal fun takeShares() {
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
    internal fun replied(reply: Reply) {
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
    fun openOnComputer(step: String) = doOpenOnComputer(step)

    /** A link opened while the phone cannot read its pairing. */
    internal val waitingLink = WaitingLink()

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
    internal var homeEventReadAt = 0L
    internal val lastHomeThreadRead = kotlinx.coroutines.flow.MutableStateFlow<Triple<String, ThreadPage, Long>?>(null)

    var design by mutableStateOf(Design.builtIn)
        internal set
    val voice = OwnerVoice(store::ownerVoice, store::api, store.scope).resetWith { forget() }
    val newVoices = NewVoices(store::newVoices).resetWith { forget() }
    val sleptComputer = SleptComputer(viewModelScope) { store.settingsModel.landed }.resetWith { forget() }
    val networkSignIn = NetworkSignIn(store::api, viewModelScope) {
        refreshSettings()
        store.networks.readAgain()
    }
    val look = LookChanges(store::api, viewModelScope, ::tookLook).resetWith { forget() }

    /** Single atomic foreground bridge attached to `Store` for the lifetime of this `App`. */
    private val foregroundHooks = object : ForegroundHooks {
        override fun faceBitmap(party: com.ericedouard.life.answers.Party) =
            party.picture?.id?.let { chats.pictures[it]?.asAndroidBitmap() }
        override fun chatPictureBitmap(id: String) = chats.pictures[id]?.asAndroidBitmap()
        override fun onLiveVoiceRefreshThread() { viewModelScope.launch { thread.refresh() } }
        override fun onBeforeLiveVoiceStart() { dictationHost.stop() }
        override fun showsHiddenInLife(): Boolean = hidden.showsHiddenInLife
        override fun hiddenEpoch(): Long = hidden.epoch
        override fun isUpdatingComputer(): Boolean = hostUpdates.isUpdatingComputer
        override fun readScreenInFront(): AskedFrom? = screenInFrontOf(
            pages.top,
            isInFront = pages.isInFront && hasWindowFocus && !setup.isShowing,
            latestCard = { ref -> thread.page?.let { RequestThreadItem.latestRef(ref, it::card) } ?: ref },
        ) { thread.rowsInView() }
        override suspend fun stopInThread(askKey: String): Boolean = thread.stopNotified(askKey)
        override suspend fun showInFront(): Boolean =
            withContext(Dispatchers.Main) { thread.isInFront && thread.refresh() && pages.isThreadInFront && !setup.isShowing }
        override suspend fun showUnlock() { viewModelScope.launch { pages.openUntilLeft(UnlockPage) }.join() }
        override suspend fun onForegroundPush(push: Push): Boolean = handleForegroundPush(foregroundRouter, push)
        override suspend fun onForegroundChat(push: Push, payload: ChatNotificationPayload): Boolean =
            handleForegroundChat(foregroundRouter, push, payload)
    }

    /** Whether the app's own window has the focus: a sheet, a dialog or a menu is a window of its own and takes it. */
    var hasWindowFocus = false
    init {
        chats.invalidateCode = codes::invalidate
        thread.onRead = chats::readThread
        store.foreground.attach(foregroundHooks)
        CrashAndErrorReporter.installUncaughtHandler(
            consent = store.diagnosticConsent,
            build = AndroidDeviceSignals.currentBuild(),
        )
        startObservers(application)
    }

    override fun onCleared() {
        codes.disconnect()
        pluginChat.forget()
        store.foreground.detach(foregroundHooks)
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

    internal suspend fun forget(kept: Page? = null) {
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
    fun check(ref: String) = doCheck(ref)

    /** Discard, on a card or chat draft: the draft goes from every page at once, and Life hears it once its Undo is over. */
    fun discard(
        option: RequestForOwner.Option,
        card: RequestForOwner,
        cardNow: () -> RequestForOwner? = { thread.page.cardToAnswer(card.ref) },
    ) = doDiscard(option, card, cardNow)

    /** Quietly hides an open card's current appearance from the thread until its version or evidence changes (`#5489`). */
    fun dismissFromThread(ask: RequestThreadItem) = doDismissFromThread(ask)

    /** Restores a quietly hidden card appearance in the thread (`#5489`). */
    fun undoDismissFromThread(ref: String) = doUndoDismissFromThread(ref)

    /** Saves the active hand edit without sending; restores words on refusal and refreshes on success (A161). */
    fun commitDraftEdit(onSaved: (() -> Unit)? = null) = doCommitDraftEdit(onSaved)

    /** Toggles temporary "Show hidden for now" inside `Settings > Privacy > Hidden` (#5468). */
    suspend fun setShowsHiddenInLife(show: Boolean) = doSetShowsHiddenInLife(show)

    /** Hides a person, chat, or matter in Life with Undo toast (#5468). */
    fun hideInLife(target: HiddenInLifeTarget) = doHideInLife(target)

    /** Restores visibility of a hidden person, chat, or matter in Life (#5468). */
    fun showInLife(target: HiddenInLifeTarget, showToast: Boolean = true) = doShowInLife(target, showToast)

    /** He asks for the thread again: Try again, on a read that failed. */
    fun refresh(): Job = viewModelScope.launch { thread.refresh() }

    /** A pairing link he scanned: offered on its page, opened again if he left it meanwhile. False: it is no link of Life's. */
    fun offerPairing(link: String, autoStartIfFirst: Boolean = false): Boolean = routeOfferPairing(link, autoStartIfFirst)

    /** A search result opens what it found: a page, or its place in the Life chat. */
    internal fun openFind(find: Find) = routeOpenFind(find)

    /** A link in Life's words. False: it is no link of Life's. A pairing link there is only words: he scans, opens or pastes one. */
    fun openFromWords(link: String): Boolean = routeOpenFromWords(link)

    /** A link from outside the app (a `life://` address): it navigates or offers a pairing, never acts. */
    fun openLink(link: String) = routeOpenLink(link)

    /** One explicit tap to unlock his computer over the Mac link (C3). */
    suspend fun unlockHost(): HostUnlock.Outcome = store.unlockHost()

    /** Starts an unlock on `store.scope` so closing the screen mid-unlock never drops `LeftTyped` or `Wrong`. */
    fun launchUnlockHost() {
        store.scope.launch { store.unlockHost() }
    }

    /** Opens the direct-to-deck voice naming screen focused on `ref` (used by `CardRoute` without adding a `cards -> voice` edge). */
    internal fun voicesPageFor(ref: String): Page = VoicesPage(initialRef = ref)

    /** A `life:` ref tapped in Life's words, or linked. */
    fun openRef(ref: String) = routeOpenRef(ref)

    /** A broken setup's fix, from its line, its notification or Settings; any other request opens its card (the iPhone's `openFix`). */
    fun openFix(request: RequestForOwner) = routeOpenFix(request)

    private var pendingLiveVoiceEntryId: Int? = null

    /** Starts live voice with `greets = true` if the tapped answer notification's entry has `startsLiveVoice: true`
     * and is under a minute old. Never from the background. */
    internal fun maybeStartLiveVoiceForEntry(entryId: Int) {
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

    internal companion object {
        const val DESIGN = "design"
        const val FULL_BYTES = 1L shl 20
        const val ADDING = "adding"
    }
}

/** What a step of setup opens over it, Back returning to that step: chat sign-in, voice teaching, pairing again, the
 * computer's password, Vault sync, and Updates where one side is too old. */
internal fun opensOverSetup(page: Page?): Boolean = when (page) {
    is RecordVoicePage, is PairPage, is UnlockPage -> true
    is SettingsPathPage -> page.path is SettingsPath.ReconnectNetwork || page.path == SettingsPath.Updates || page.path == SettingsPath.VaultPart(com.ericedouard.life.settings.VaultSection.Sync)
    else -> false
}
