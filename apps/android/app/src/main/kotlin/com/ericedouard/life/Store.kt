package com.ericedouard.life

import android.content.Context
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.cards.CardsTold
import com.ericedouard.life.cards.OwnerPrompt
import com.ericedouard.life.cards.SystemCardNotices
import com.ericedouard.life.connection.HostMoveState
import com.ericedouard.life.connection.PhoneNetwork
import com.ericedouard.life.connection.SystemComputerNotice
import com.ericedouard.life.connection.WebAddressProver
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.PhoneReport
import com.ericedouard.life.connector.ReadCache
import com.ericedouard.life.connector.rekeyVoiceQueues
import com.ericedouard.life.connector.voiceHttp
import com.ericedouard.life.dictation.ComposerUpload
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationTrace
import com.ericedouard.life.files.PhoneFiles
import com.ericedouard.life.files.readNotificationSound
import com.ericedouard.life.health.HealthGraph
import com.ericedouard.life.health.HealthSyncWorker
import com.ericedouard.life.heylife.HeyLifeLiveCoordinator
import com.ericedouard.life.home.HomeGlanceStore
import com.ericedouard.life.home.HomeWidget
import com.ericedouard.life.livevoice.LiveVoiceAudio
import com.ericedouard.life.livevoice.LiveVoiceAudioEngine
import com.ericedouard.life.livevoice.LiveVoiceAudioProxy
import com.ericedouard.life.livevoice.LiveVoicePresenceStore
import com.ericedouard.life.livevoice.LiveVoiceSession
import com.ericedouard.life.location.FixStore
import com.ericedouard.life.location.LocationSwitch
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.maclink.KeystoreSeal
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.maclink.PermissionRefusals
import com.ericedouard.life.messaging.SystemChatNotices
import com.ericedouard.life.onboarding.SetupStore
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.pendant.LatestTurnsAPI
import com.ericedouard.life.pendant.LimitlessPage
import com.ericedouard.life.pendant.OmiLiveAudioBatch
import com.ericedouard.life.pendant.OmiUpdater
import com.ericedouard.life.pendant.Outbox
import com.ericedouard.life.pendant.PendantAlerts
import com.ericedouard.life.pendant.PendantStore
import com.ericedouard.life.pendant.ReportedPendantAPI
import com.ericedouard.life.pendant.ReportedPendantStore
import com.ericedouard.life.pendant.SystemPendantNotices
import com.ericedouard.life.pendant.UploadWorker
import com.ericedouard.life.press.ButtonReport
import com.ericedouard.life.press.PressCoordinator
import com.ericedouard.life.press.PressMode
import com.ericedouard.life.push.AndroidLiveNotificationSink
import com.ericedouard.life.push.LiveNotificationController
import com.ericedouard.life.push.NotificationSounds
import com.ericedouard.life.push.NotificationWordingStore
import com.ericedouard.life.push.PrefsLiveDismissedStore
import com.ericedouard.life.push.Push
import com.ericedouard.life.push.PushKind
import com.ericedouard.life.push.PushTokenWorker
import com.ericedouard.life.push.SystemStandIns
import com.ericedouard.life.push.SystemThreadNotices
import com.ericedouard.life.sealedpage.AndroidProxyBackend
import com.ericedouard.life.sealedpage.SealedProxy
import com.ericedouard.life.sealedpage.VisualHeightStore
import com.ericedouard.life.search.SearchStore
import com.ericedouard.life.search.searchPhone
import com.ericedouard.life.settings.InstructionsModel
import com.ericedouard.life.settings.ProfileChanges
import com.ericedouard.life.settings.SettingSwitch
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsStore
import com.ericedouard.life.settings.agents.AgentsModel
import com.ericedouard.life.settings.ai.AiAccountActs
import com.ericedouard.life.settings.ai.SpendingModel
import com.ericedouard.life.settings.hub.AutomationModel
import com.ericedouard.life.settings.lives.ConnectedLivesModel
import com.ericedouard.life.settings.networks.AndroidSiteSignInProfileBackend
import com.ericedouard.life.settings.networks.ChatFiltersModel
import com.ericedouard.life.settings.networks.NetworksModel
import com.ericedouard.life.settings.networks.SiteSignInGate
import com.ericedouard.life.settings.networks.SiteSignInProfile
import com.ericedouard.life.settings.phone.ScreenTodayModel
import com.ericedouard.life.settings.phone.SleepChoices
import com.ericedouard.life.settings.phone.VoiceReportAPI
import com.ericedouard.life.settings.privacy.BackupKeys
import com.ericedouard.life.settings.privacy.PairedApps
import com.ericedouard.life.share.SharedInbox
import com.ericedouard.life.signin.KeystoreAesGcmKey
import com.ericedouard.life.signin.VaultKeyRetention
import com.ericedouard.life.spokenask.HeyLifeAskTransport
import com.ericedouard.life.spokenask.HeyLifeThreadUpdate
import com.ericedouard.life.thread.DismissedAppearancesStore
import com.ericedouard.life.thread.DismissedThreadAppearances
import com.ericedouard.life.thread.LocalRing
import com.ericedouard.life.thread.ReminderRinger
import com.ericedouard.life.thread.ReminderRingerStore
import com.ericedouard.life.thread.Reply
import com.ericedouard.life.thread.ReplyStore
import com.ericedouard.life.thread.SystemRingAlarmScheduler
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.thread.ToldStore
import com.ericedouard.life.unlock.asUnlockTransport
import com.ericedouard.life.update.HostUpdates
import com.ericedouard.life.update.hostUpdate
import com.ericedouard.life.voice.FileQuietRangeOutbox
import com.ericedouard.life.voice.HeyLifeAudioController
import com.ericedouard.life.voice.NewVoicesAPI
import com.ericedouard.life.voice.OwnerVoiceAPI
import com.ericedouard.life.voice.RecordingsAPI
import com.ericedouard.life.watchrelay.DataLayerWatchTransport
import com.ericedouard.life.watchrelay.WatchRelay
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Process-scoped root store joining feature stores and domain graphs over one app-private preferences file.
 */
class Store(internal val context: Context) {
    private val onReset = java.util.concurrent.CopyOnWriteArrayList<() -> Unit>()
    internal fun registerReset(block: () -> Unit) {
        onReset += block
    }
    private fun <T> T.resetWith(block: T.() -> Unit): T = apply { registerReset { block() } }

    internal val prefs = context.getSharedPreferences("life", Context.MODE_PRIVATE)
    /** Work that outlives a screen: a turned one never loses his change. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** Typed foreground hooks attached by `App` while running and detached atomically on `App.onCleared()`. */
    internal val foreground = ForegroundBridge()

    /** Updated by `Shell` while the app is in the foreground; live voice never starts from the background. */
    @Volatile var isAppInFront: Boolean = false

    val phoneBuild: String = BuildConfig.VERSION_CODE.toString()

    /** Eagerly constructed before `PairingStore` so `knownAlarmIds` is seeded before `OF_PAIRING` can wipe `prefs`. */
    val reminderRingerStore = ReminderRingerStore(prefs)

    val wording = NotificationWordingStore(prefs).resetWith { clear() }
    val sounds: NotificationSounds = NotificationSounds(context, prefs, { pairing.load() }) { id, to ->
        (api() ?: throw LifeError.NotPaired).readNotificationSound(id, to)
    }.resetWith { clear() }
    val standIns = SystemStandIns(context, wording, sounds) { pairing.load() }.resetWith { clear() }
    internal val cardNotices = SystemCardNotices(context, standIns, wording, sounds, faceBitmap = { foreground.current?.faceBitmap(it) }) { pairing.load() }.resetWith { clear() }
    val chatNotices = SystemChatNotices(context, pictureBitmap = { foreground.current?.chatPictureBitmap(it) }, sounds = sounds) { pairing.load() }.resetWith { clear() }
    internal val notices = SystemThreadNotices(context, standIns, wording, sounds) { pairing.load() }.resetWith { clear() }
    internal val computerNotice = SystemComputerNotice(context).resetWith { clear() }
    val fixes = FixStore(File(context.filesDir, "location-fixes"))
    val locationSwitch = LocationSwitch(prefs)

    val setup = SetupStore(prefs)
    val refusals = PermissionRefusals(prefs) { permission, state ->
        reportProgress(PhoneReport.permissionState(permission = permission, state = state, phoneBuild = phoneBuild))
    }

    /** Cohesive Health Connect domain graph (cursors, permission access, foreground cooldown, worker sync). */
    val healthGraph = HealthGraph(
        context = context,
        prefs = prefs,
        refusals = refusals,
        scope = scope,
        activeVoicePairing = { pairing.pairing },
        voicePairingIdOf = ::voicePairingKey,
        voiceHttpOf = ::voiceHttp,
    ).resetWith { reset() }
    val healthStore get() = healthGraph.store
    val health get() = healthGraph.access
    val healthSync get() = healthGraph.sync
    suspend fun refreshHealth(answer: Set<String>? = null) = healthGraph.refresh(answer)
    fun syncHealthIfDue() = healthGraph.syncIfDue()

    /** Cohesive voice-server media, playback, clip cache, and dictation domain graph. */
    internal val voiceMedia = VoiceMediaGraph(
        context = context,
        scope = scope,
        activeVoicePairing = { pairing.pairing },
        voiceHttp = ::voiceHttp,
        registerReset = ::registerReset,
    )
    val voicePairingIdFlow: StateFlow<String?> get() = voiceMedia.voicePairingIdFlow
    internal val playbackOrNull get() = voiceMedia.playbackOrNull
    val clipAudio get() = voiceMedia.clipAudio
    val recordingPlay get() = voiceMedia.recordingPlay
    val namedVoices get() = voiceMedia.namedVoices
    val quietOutbox get() = voiceMedia.quietOutbox
    val dictationRecovery get() = voiceMedia.dictationRecovery
    val dictationCapture get() = voiceMedia.dictationCapture
    val playback get() = voiceMedia.playback
    fun ownerVoice(): OwnerVoiceAPI? = voiceMedia.ownerVoice()
    fun newVoices(): NewVoicesAPI? = voiceMedia.newVoices()
    fun latestTurns(): LatestTurnsAPI? = voiceMedia.latestTurns()
    fun latestTurnsFor(expectedPairingId: String?): LatestTurnsAPI? = voiceMedia.latestTurnsFor(expectedPairingId)
    fun recordings(): RecordingsAPI? = voiceMedia.recordings()
    fun recordingsFor(expectedPairingId: String): RecordingsAPI? = voiceMedia.recordingsFor(expectedPairingId)
    fun ownerVoiceFor(expectedPairingId: String): OwnerVoiceAPI? = voiceMedia.ownerVoiceFor(expectedPairingId)
    fun composerUpload(of: Dictation): ComposerUpload? = voiceMedia.composerUpload(of)
    suspend fun resetComposerUpload() = voiceMedia.resetComposerUpload()
    internal fun clearClipCache() = voiceMedia.clearClipCache()
    internal fun currentVoicePairingId(): String? = voiceMedia.currentVoicePairingId()
    internal fun voicePairingId(voice: Pairing): String = voicePairingKey(voice)

    /** Cohesive diagnostics, crash outbox, telemetry, and heartbeat domain graph. */
    internal val diagnostics = DiagnosticsGraph(
        context = context,
        prefs = prefs,
        scope = scope,
        phoneBuild = phoneBuild,
        api = ::api,
        isPaired = { pairing.load() != null },
        voiceReports = ::voiceReports,
        pendant = { pendant },
    )
    val crashOutbox get() = diagnostics.crashOutbox
    val diagnosticConsent get() = diagnostics.consent
    val uiFailures get() = diagnostics.uiFailures
    internal val heldReports get() = diagnostics.heldReports
    fun reportUiFailure(surface: String, action: String) = diagnostics.reportUiFailure(surface, action)
    fun reportDictationFailure(trace: DictationTrace, outcome: String) = diagnostics.reportDictationFailure(trace, outcome)
    fun reportWorkerRun(worker: String, outcome: String, attempt: Int, durationMs: Long) =
        diagnostics.reportWorkerRun(worker, outcome, attempt, durationMs)
    fun reportProgress(report: PhoneReport?) = diagnostics.reportProgress(report)
    internal fun sendHeldReports() = diagnostics.sendHeldReports()
    internal fun clearReports() = diagnostics.clearReports()
    suspend fun flushReports() = diagnostics.flushReports()
    suspend fun maybeSendHeartbeat(force: Boolean = false) = diagnostics.maybeSendHeartbeat(force)
    suspend fun sendForgetHeartbeat() = diagnostics.sendForgetHeartbeat()

    val pairing: PairingStore = PairingStore(prefs, KeystoreSeal("pairing"), paired = {
        syncVoicePairingId(newGrant = true)
        scope.launch(Dispatchers.IO) { voiceMedia.clipAudioOrNull?.clearOthers(currentVoicePairingId()) }
        UploadWorker.start(context, now = true, hasPaired = true)
        if (healthStore.isEnabled.value) HealthSyncWorker.schedule(context)
        settlePushToken()
        scope.launch { maybeSendHeartbeat(force = true) }
        refreshReportedPendantIfNotConnected()
    }, moved = {
        syncVoicePairingId()
        reportedPendant.syncPairing(currentVoicePairingId())
        healthGraph.reset()
        playbackOrNull?.forget()
        scope.launch { resetComposerUpload() }
        voiceMedia.clearOnPairingEnd()
        clearReports()
        clearWakeDetector()
        clearHeyLife()
    }, rekey = { old, next ->
        rekeyVoiceQueues(
            listOf(File(context.filesDir, FileQuietRangeOutbox.FILE_NAME), File(context.noBackupFilesDir, "hey-life-pending-cancels.json")),
            voicePairingKey(old),
            voicePairingKey(next),
        )
    }, left = ::left)

    val network = PhoneNetwork(context)
    val pendant = PendantStore(prefs)
    val omiUpdater = OmiUpdater(pendant, report = ::reportProgress)
    val reach = createReach()
    val webAddressProver by lazy { WebAddressProver(prefs, ::api, { pairing.load()?.pairingId }) }
    fun proveWebAddress() {
        scope.launch(Dispatchers.IO) { webAddressProver.prove() }
    }
    val reportedPendant = ReportedPendantStore(
        api = { pairing.pairing?.let { ReportedPendantAPI(it, voiceHttp(it)) } },
        pairingId = ::currentVoicePairingId,
        prefs = prefs,
    )

    fun isPendantElsewhere(): Boolean =
        reportedPendant.isHeldElsewhere(
            isConnectedHere = pendant.status.value.link.isConnectedHere,
            hasKnownPendant = pendant.chosen.value != null,
        )

    fun refreshReportedPendantIfNotConnected() {
        if (pendant.status.value.link.isConnectedHere) return
        scope.launch { reportedPendant.refreshOnce(isConnectedHere = false) }
    }

    val pendantAlerts = PendantAlerts(
        prefs, SystemPendantNotices(context),
        { pendant.isSyncOn && pendant.recorder != null && !isPendantElsewhere() },
        pendant::kind,
    ) { settings.phone.value }
    val outbox by lazy { Outbox(context.filesDir) }
    val homeGlance = HomeGlanceStore(File(context.filesDir, "home-glance")) { pairing.load()?.pairingId }.resetWith {
        clear()
        HomeWidget.refresh(context)
    }
    val watchRelay: WatchRelay by lazy {
        WatchRelay(prefs, DataLayerWatchTransport(context), scope, currentPairingId = { pairing.load()?.pairingId })
    }
    val reads = ReadCache(File(context.filesDir, "reads"), isUnread = { Half.Life in pairing.status.value.unread }) { pairing.load()?.pairingId }.resetWith { dropOthers() }
    val dismissedAppearances = DismissedAppearancesStore(File(context.filesDir, "dismissed-appearances")) {
        pairing.load()?.let { DismissedThreadAppearances.pairingScope(it.endpoint.origin, it.endpoint.clientId) }
    }.resetWith { clear() }
    val files = PhoneFiles(
        File(context.filesDir, "tray"), File(context.cacheDir, "files"), isUnread = { Half.Life in pairing.status.value.unread },
    ) { pairing.load()?.pairingId }.resetWith { dropOthers() }
    val shares = SharedInbox(File(context.filesDir, "shares"))
    val told = ToldStore(prefs, pairing, notices)
    val cardsTold = CardsTold(prefs, pairing, cardNotices)
    val replyStore = ReplyStore(prefs).resetWith { clear() }
    /** Words he typed on a notification, until the app sends them (`App.replied`). */
    val reply = MutableStateFlow<Reply?>(replyStore.load()).resetWith { value = null }
    val settings = SettingsStore(prefs).resetWith { forgetReminders() }

    /** True when a test/picture audio override is active (no mic permission needed). */
    val hasLiveVoiceAudioOverride: Boolean get() = liveVoiceAudioOverride != null
    val liveVoicePresence = LiveVoicePresenceStore(prefs)
    private val liveVoiceAudioEngine by lazy { LiveVoiceAudioEngine(context, scope, quietOutbox, ::currentVoicePairingId) }
    internal val liveVoiceAudioProxy: LiveVoiceAudio = LiveVoiceAudioProxy { liveVoiceAudioOverride ?: liveVoiceAudioEngine }
    val liveVoice: LiveVoiceSession by lazy {
        createLiveVoice().resetWith { onPairingChanged(liveVoicePresence.load()) }
    }
    private val liveVoiceAsksTaken = mutableSetOf<Pair<String?, Int>>()

    /** He asked Life to talk, in thread entry `entry`: starts once, however many ways it reaches this phone. Only with the app in front. */
    internal fun startLiveVoiceAskedIn(entry: Int) {
        if (!isAppInFront || !liveVoice.state.value.isAvailable) return
        val isNew = synchronized(liveVoiceAsksTaken) { liveVoiceAsksTaken.add(currentVoicePairingId() to entry) }
        if (isNew) liveVoice.start(greets = true)
    }

    internal val heyLifeAskTransport by lazy {
        HeyLifeAskTransport(scope, ::api, { foreground.current?.readScreenInFront() }, onLiveVoiceAct = ::startLiveVoiceAskedIn)
    }
    internal val liveAudio: HeyLifeAudioController = createLiveAudio()
    // Before `init`, whose collectors use it at once on another thread.
    val presses: PressCoordinator by lazy { createPresses() }

    init {
        startPendantAndNetworkObservers()
    }

    val settingsModel by lazy { createSettingsModel() }
    val instructions by lazy { InstructionsModel(::api, scope) }
    val automation by lazy { AutomationModel(settingsModel, scope) }
    val networks by lazy { NetworksModel(::api, scope) }
    val chatFilters by lazy { ChatFiltersModel(::api, scope) }
    val agents by lazy {
        AgentsModel(
            ::api, scope,
            showsHiddenInLife = { foreground.current?.showsHiddenInLife() == true },
            hiddenEpoch = { foreground.current?.hiddenEpoch() ?: 0L },
        )
    }
    val spending by lazy { SpendingModel(::api) }
    val agentSwitch by lazy { SettingSwitch(settingsModel, scope, SettingsMap.AGENT_AI) }
    val aiAccounts by lazy { AiAccountActs(::api, settingsModel, scope) }
    val memorySwitch by lazy { SettingSwitch(settingsModel, scope, SettingsMap.MEMORY_AI) }
    val sleepChoices by lazy { SleepChoices(settingsModel, scope) }
    val screenToday by lazy { ScreenTodayModel(::api, settingsModel, scope) }
    val profileChanges by lazy { ProfileChanges(settingsModel, scope) }
    val connectedLives by lazy { ConnectedLivesModel(::api, scope) }
    val pairedApps by lazy { PairedApps(settingsModel, scope) { pairing.load()?.endpoint?.clientId } }

    private val macLink by lazy { AppMacLink.of(context) }
    internal val client by lazy { MCPClient(pairing, macLink::client) }
    internal fun voiceHttp(target: Pairing) = client.voiceHttp(target, pairing.load(), macLink.client(target.macLink))

    /** Self-ringing reminder engine (T3a). Uses credential-encrypted `prefs` only, never device-protected storage. */
    internal val ringScheduler by lazy { SystemRingAlarmScheduler(context) }
    val reminderRinger: ReminderRinger by lazy { createReminderRinger() }
    private val _exactAlarmsAllowed by lazy { MutableStateFlow(ringScheduler.canScheduleExact()) }
    val exactAlarmsAllowed: StateFlow<Boolean> get() = _exactAlarmsAllowed.asStateFlow()
    fun refreshExactAlarmState(): Boolean = ringScheduler.canScheduleExact().also { _exactAlarmsAllowed.value = it }
    fun postLocalRing(ring: LocalRing, note: String? = null) = doPostLocalRing(ring, note)
    fun postLockedBootRingsIfDue(
        pairingId: String,
        now: java.time.Instant = java.time.Instant.now(),
        zone: java.time.ZoneId = java.time.ZoneId.systemDefault(),
    ) = doPostLockedBootRingsIfDue(pairingId, now, zone)

    fun voiceReports(): VoiceReportAPI? = pairing.pairing?.let { VoiceReportAPI(it, voiceHttp(it)) }

    /** A pairing with Life ended, the app open or not: reset computer state, never the phone’s undelivered captures. */
    private fun left() {
        onReset.forEach { it() }
        com.ericedouard.life.messaging.clearCopiedPhotos(context.cacheDir)
        scope.launch { resetComposerUpload() }
        voiceMedia.clearOnPairingEnd()
        clearReports()
        clearWakeDetector()
        clearHeyLife()
        reportedPendant.clearPairing()
    }

    internal fun clearHeyLife() {
        presses.forget()
        liveAudio.liveAudio.resetTranscription()
        liveAudio.clearHeyLife()
    }

    internal fun onButton(report: ButtonReport, mode: PressMode, hurryCopy: () -> Unit) = doOnButton(report, mode, hurryCopy)
    internal fun clearWakeDetector(): Unit = liveAudio.clearWakeDetector()
    fun pairedMacLink(): String? = pairing.load()?.endpoint?.macLink?.mac

    /** Life's connector under the pairing held now; null when not paired. */
    fun api(): LifeAPI? = pairing.load()?.let { credentials ->
        LifeAPI(client, credentials.pairingId) {
            scope.launch { if (pairing.load()?.pairingId == credentials.pairingId) search.forget() }
        }
    }

    internal val search = SearchStore(
        scope, { words, tier -> api()?.searchPhone(words, tier) }, reads,
        pairing = { pairing.load()?.pairingId }, revealing = { foreground.current?.showsHiddenInLife() == true },
    ).resetWith { forget() }

    val hostMove by lazy { HostMoveState(prefs, { pairing.load()?.pairingId }) }
    fun hostUpdates(phoneOffer: () -> String?) = HostUpdates(
        prefs,
        { pairing.load()?.pairingId },
        phoneOffer,
        onHostMovingStatus = { pairingId, movingSince -> hostMove.applyHostHeader(movingSince, pairingId) },
        onOfferCleared = { standIns.take { it.kind == PushKind.COMPUTER_UPDATE } },
    ) { pairingId, answer -> LifeAPI(client, pairingId).hostUpdate(answer) }

    internal fun syncVoicePairingId(newGrant: Boolean = false) {
        val id = currentVoicePairingId()
        if (id != null) pendant.presses.reconnect(id, newGrant)
        reportedPendant.syncPairing(id)
        voiceMedia.publishVoicePairingId(id)
    }

    var isThreadVisible: Boolean
        get() = liveAudio.isThreadVisible
        set(value) { liveAudio.isThreadVisible = value }

    fun syncHeyLifeEntries(entries: List<HeyLifeThreadUpdate>, activePairingId: String?) =
        liveAudio.syncThreadEntries(entries, activePairingId)
    suspend fun flushPendingHeyLifeCancels(): Boolean = liveAudio.flushPendingCancelsNow()
    val heyLife: HeyLifeLiveCoordinator get() = liveAudio.heyLife
    val wakeDetector get() = liveAudio.wakeDetector
    internal fun onLivePendantPage(page: LimitlessPage) = doOnLivePendantPage(page)
    internal fun onLiveOmiAudio(batch: OmiLiveAudioBatch) = doOnLiveOmiAudio(batch)

    val pushToken by lazy { createPushToken() }
    fun settlePushToken() {
        scope.launch(Dispatchers.IO) { if (pushToken.isDue()) PushTokenWorker.start(context) }
    }

    val pushWake by lazy { createPushWake() }
    suspend fun tellNews(api: LifeAPI): Result<ThreadPage> = doTellNews(api)
    suspend fun tellPushedEntry(api: LifeAPI, push: Push): Boolean = doTellPushedEntry(api, push)
    suspend fun tellPushedAppointment(api: LifeAPI, push: Push): Boolean = doTellPushedAppointment(api, push)
    suspend fun tellPushedChat(api: LifeAPI, push: Push): Boolean = doTellPushedChat(api, push)
    val chatNoticeActions by lazy { createChatNoticeActions() }
    val threadActions by lazy { createThreadActions() }

    val ownerPrompt = OwnerPrompt()
    val answers by lazy { createAnswers() }
    val cardTaps by lazy { createCardTaps() }
    val watchCommands by lazy { createWatchCommands() }
    val savedLogins by lazy { createSavedLogins() }
    internal val vaultKeyRetention by lazy {
        VaultKeyRetention(prefs, KeystoreAesGcmKey.rememberedVaultKey()) { reason, cipher -> ownerPrompt.check(reason, cipher) }
    }
    val signIns by lazy { createSignIns() }
    val macPassword by lazy { createMacPassword() }
    val unlockStore by lazy { createUnlockStore() }
    val vaultSummary by lazy { createVaultSummary() }

    suspend fun unlockHost(): HostUnlock.Outcome {
        if (settingsModel.view == null) settingsModel.refresh()
        unlockStore.clearGate()
        if (api() != null && !answers.isOutOfReach.value && unlockStore.state(settingsModel.view).needsPassword) {
            foreground.current?.showUnlock()
            if (!unlockStore.hasPassword) return HostUnlock.Outcome.Cancelled
        }
        return unlockStore.run(
            api = api()?.asUnlockTransport(),
            isOutOfReach = answers.isOutOfReach.value,
            state = unlockStore.state(settingsModel.view),
            onUnlocked = { settingsModel.refresh() },
        ).also {
            if (unlockStore.gate != null) scope.launch { foreground.current?.showUnlock() }
        }
    }

    fun clearDeliveredNotifications() {
        cardNotices.clear()
        chatNotices.clear()
        notices.clearAnswers()
    }

    val liveNotifications = LiveNotificationController(
        sink = AndroidLiveNotificationSink(context),
        scope = scope,
        dismissedStore = PrefsLiveDismissedStore(prefs),
    ).also { controller ->
        controller.onPairingChanged(pairing.load()?.pairingId)
    }.resetWith { clear() }

    val backupKeys by lazy { BackupKeys(prefs, KeystoreSeal("backup-key")) }
    val adminRuns by lazy { createAdminRuns().also { registerReset { it.forget() } } }
    val sealedProxy = SealedProxy(AndroidProxyBackend)
    val siteSignInProfile by lazy {
        SiteSignInProfile(File(context.filesDir, SiteSignInProfile.MARKER_FILE), AndroidSiteSignInProfileBackend)
    }
    val siteSignInGate by lazy { SiteSignInGate(sealedProxy, siteSignInProfile) }

    init {
        startPairingAndOutboxObservers()
    }

    val visualHeights by lazy { VisualHeightStore(File(context.cacheDir, VisualHeightStore.FILE_NAME)) }
    val askRecords = AnswerStore(prefs)

    companion object {
        const val CLIPS_DIR = "clips"
        internal const val HEARTBEAT_SCHEDULE_KEY = "heartbeatSchedule"
        @Volatile private var shared: Store? = null
        /** Optional test override so emulator pictures run the real composer with no microphone. */
        @Volatile var liveVoiceAudioOverride: LiveVoiceAudio? = null

        fun of(context: Context) = shared ?: synchronized(this) {
            shared ?: Store(context.applicationContext).also { shared = it }
        }
    }
}

/** Stable identity of a voice-server pairing (distinct from Life's connector pairing; changes on server, mac, or local queue). */
internal fun voicePairingKey(voice: Pairing): String =
    "${voice.server}|${voice.macLink?.mac.orEmpty()}|${voice.localId}"
