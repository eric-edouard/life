package com.ericedouard.life

import android.app.KeyguardManager
import android.app.NotificationManager
import com.ericedouard.life.search.SearchStore
import com.ericedouard.life.search.searchPhone
import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.cards.CardTaps
import com.ericedouard.life.cards.CardsTold
import com.ericedouard.life.cards.OwnerPrompt
import com.ericedouard.life.cards.SystemCardNotices
import com.ericedouard.life.cards.readAppointment
import com.ericedouard.life.connection.ComputerReach
import com.ericedouard.life.connection.HostMoveState
import com.ericedouard.life.connection.PhoneNetwork
import com.ericedouard.life.connection.ReachStore
import com.ericedouard.life.connection.WebAddressProver
import com.ericedouard.life.connection.SystemComputerNotice
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.answers.answerRequestForOwner
import com.ericedouard.life.answers.submitTypedMessage
import com.ericedouard.life.update.hostUpdate
import com.ericedouard.life.thread.readLifeConversation
import com.ericedouard.life.thread.withPressAnswer
import com.ericedouard.life.thread.PhoneRinging
import com.ericedouard.life.thread.PhoneRings
import com.ericedouard.life.thread.ReminderAnswer
import com.ericedouard.life.thread.ReminderAnswered
import com.ericedouard.life.thread.answerReminderResult
import com.ericedouard.life.thread.stopNotified
import com.ericedouard.life.cards.setAppointmentKept
import com.ericedouard.life.thread.ringing
import com.ericedouard.life.dictation.ComposerUpload
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationAPI
import com.ericedouard.life.dictation.DictationCapture
import com.ericedouard.life.dictation.DictationRecoveryStore
import com.ericedouard.life.dictation.OggOpusWriter
import com.ericedouard.life.files.PhoneFiles
import com.ericedouard.life.files.readNotificationSound
import com.ericedouard.life.health.HealthAPI
import com.ericedouard.life.health.HealthAccess
import com.ericedouard.life.health.HealthConnectReader
import com.ericedouard.life.health.HealthCursorStore
import com.ericedouard.life.health.HealthSync
import com.ericedouard.life.health.HealthSyncWorker
import com.ericedouard.life.heylife.HeyLifeLiveCoordinator
import com.ericedouard.life.spokenask.HeyLifeAskTransport
import com.ericedouard.life.spokenask.HeyLifeCheckMode
import com.ericedouard.life.spokenask.HeyLifeThreadUpdate
import com.ericedouard.life.spokenask.LiveOpusPacket
import com.ericedouard.life.home.HomeGlanceStore
import com.ericedouard.life.home.HomeWidget
import com.ericedouard.life.livevoice.LifeLiveVoiceTransport
import com.ericedouard.life.livevoice.LiveVoiceAudio
import com.ericedouard.life.livevoice.LiveVoiceAudioEngine
import com.ericedouard.life.livevoice.LiveVoiceAudioProxy
import com.ericedouard.life.livevoice.LiveVoicePresenceStore
import com.ericedouard.life.livevoice.LiveVoiceService
import com.ericedouard.life.livevoice.LiveVoiceSession
import com.ericedouard.life.location.FixStore
import com.ericedouard.life.location.LocationSwitch
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.maclink.KeystoreSeal
import com.ericedouard.life.messaging.ChatNoticeActions
import com.ericedouard.life.messaging.ChatNotificationPayload
import com.ericedouard.life.messaging.ReadReceipt
import com.ericedouard.life.messaging.ReadTo
import com.ericedouard.life.messaging.SystemChatNotices
import com.ericedouard.life.messaging.changeChatMarks
import com.ericedouard.life.messaging.readChatNotification
import com.ericedouard.life.messaging.sendReadReceipt
import com.ericedouard.life.onboarding.PermissionRefusals
import com.ericedouard.life.onboarding.SetupStore
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.pendant.CopyFailure
import com.ericedouard.life.pendant.LimitlessPage
import com.ericedouard.life.pendant.OmiLiveAudioBatch
import com.ericedouard.life.pendant.OmiUpdater
import com.ericedouard.life.pendant.Outbox
import com.ericedouard.life.pendant.PendantAlerts
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStore
import com.ericedouard.life.pendant.PendantRecordingTile
import com.ericedouard.life.pendant.PendantTileState
import com.ericedouard.life.pendant.PendantWidget
import com.ericedouard.life.press.ButtonReport
import com.ericedouard.life.press.PressCoordinator
import com.ericedouard.life.press.PressMode
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.pendant.SyncService
import com.ericedouard.life.pendant.SystemPendantNotices
import com.ericedouard.life.pendant.UploadWorker
import com.ericedouard.life.push.AndroidLiveNotificationSink
import com.ericedouard.life.push.FirebaseToken
import com.ericedouard.life.push.LiveNotificationController
import com.ericedouard.life.push.LiveNotificationSnapshot
import com.ericedouard.life.push.NewsWorker
import com.ericedouard.life.push.PrefsLiveDismissedStore
import com.ericedouard.life.push.NotificationSounds
import com.ericedouard.life.push.NotificationWordingStore
import com.ericedouard.life.push.Push
import com.ericedouard.life.push.PushKind
import com.ericedouard.life.push.PushToken
import com.ericedouard.life.push.PushTokenWorker
import com.ericedouard.life.push.PushWake
import com.ericedouard.life.push.SystemStandIns
import com.ericedouard.life.push.hasPlayServices
import com.ericedouard.life.settings.lives.ConnectedLivesModel
import com.ericedouard.life.settings.privacy.PairedApps
import com.ericedouard.life.settings.networks.ChatFiltersModel
import com.ericedouard.life.sealedpage.AndroidProxyBackend
import com.ericedouard.life.sealedpage.SealedProxy
import com.ericedouard.life.sealedpage.VisualHeightStore
import com.ericedouard.life.settings.networks.AndroidSiteSignInProfileBackend
import com.ericedouard.life.settings.networks.SiteSignInGate
import com.ericedouard.life.settings.networks.SiteSignInProfile
import com.ericedouard.life.settings.AutomationModel
import com.ericedouard.life.settings.InstructionsModel
import com.ericedouard.life.settings.agents.AgentsModel
import com.ericedouard.life.settings.ai.AiAccountActs
import com.ericedouard.life.settings.networks.NetworksModel
import com.ericedouard.life.settings.SettingSwitch
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.items
import com.ericedouard.life.settings.text
import com.ericedouard.life.settings.privacy.ProfileChanges
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.phone.AndroidDeviceSignals
import com.ericedouard.life.settings.phone.CRASH_OUTBOX_DIR
import com.ericedouard.life.settings.phone.CrashAndErrorReporter
import com.ericedouard.life.settings.phone.CrashOutbox
import com.ericedouard.life.settings.phone.DiagnosticConsent
import com.ericedouard.life.settings.phone.HeartbeatSchedule
import com.ericedouard.life.settings.phone.LatestTurnsAPI
import com.ericedouard.life.settings.phone.PhoneProgressReporter
import com.ericedouard.life.settings.phone.SettingsStore
import com.ericedouard.life.settings.phone.ScreenTodayModel
import com.ericedouard.life.settings.phone.SleepChoices
import com.ericedouard.life.settings.phone.VoiceReportAPI
import com.ericedouard.life.settings.privacy.BackupKeys
import com.ericedouard.life.settings.ai.SpendingModel
import com.ericedouard.life.share.SharedInbox
import com.ericedouard.life.signin.AdminRuns
import com.ericedouard.life.signin.KeystoreLoginKey
import com.ericedouard.life.signin.KeystoreRememberedVaultKey
import com.ericedouard.life.signin.VaultKeyRetention
import com.ericedouard.life.signin.KeystoreMacPasswordKey
import com.ericedouard.life.signin.MacPassword
import com.ericedouard.life.signin.PhoneBiometry
import com.ericedouard.life.signin.SavedLogins
import com.ericedouard.life.signin.SignInWorker
import com.ericedouard.life.signin.SiteSignIns
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.LocalRing
import com.ericedouard.life.thread.ReminderRinger
import com.ericedouard.life.thread.ReminderRingerStore
import com.ericedouard.life.thread.ReminderRingingAPI
import com.ericedouard.life.thread.Reply
import com.ericedouard.life.thread.ReplyStore
import com.ericedouard.life.thread.SystemThreadNotices
import com.ericedouard.life.thread.ThreadActions
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.thread.SystemRingAlarmScheduler
import com.ericedouard.life.thread.Told
import com.ericedouard.life.thread.ToldStore
import com.ericedouard.life.pendant.attempt
import com.ericedouard.life.unlock.UnlockStore
import com.ericedouard.life.unlock.asUnlockTransport
import com.ericedouard.life.update.HostUpdates
import com.ericedouard.life.watch.DataLayerWatchTransport
import com.ericedouard.life.watch.WatchCommandHandler
import com.ericedouard.life.watch.WatchPendantControl
import com.ericedouard.life.watch.WatchRelay
import com.ericedouard.life.voice.AndroidAudioRouteMonitor
import com.ericedouard.life.voice.ClipAudio
import com.ericedouard.life.voice.FileQuietRangeOutbox
import com.ericedouard.life.voice.HeyLifeAudioController
import com.ericedouard.life.voice.MediaPlayerBackend
import com.ericedouard.life.voice.NamedVoices
import com.ericedouard.life.voice.NewVoicesAPI
import com.ericedouard.life.voice.OpusPcmDecoder
import com.ericedouard.life.voice.OwnerVoiceAPI
import com.ericedouard.life.voice.PlaybackStore
import com.ericedouard.life.voice.QuietRangesAPI
import com.ericedouard.life.voice.RecordingPlayCoordinator
import com.ericedouard.life.voice.RecordingsAPI
import com.ericedouard.life.voice.VOICE_SAMPLE_DIR
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.floatOrNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import androidx.core.content.edit
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.net.SocketTimeoutException
import java.time.ZoneId

/**
 * What the phone keeps besides the outbox, in app-private preferences (the app opts out of backup): one part per
 * feature, each in its feature's package, all over one file, so a write across two parts is still one write.
 */
class Store(private val context: Context) {
    private val onReset = java.util.concurrent.CopyOnWriteArrayList<() -> Unit>()
    private fun registerReset(block: () -> Unit) {
        onReset += block
    }
    private fun <T> T.resetWith(block: T.() -> Unit): T = apply { registerReset { block() } }

    private val prefs = context.getSharedPreferences("life", Context.MODE_PRIVATE)
    /** Eagerly constructed before `PairingStore` so `knownAlarmIds` is seeded before `OF_PAIRING` can wipe `prefs`. */
    val reminderRingerStore = ReminderRingerStore(prefs)

    val wording = NotificationWordingStore(prefs).resetWith { clear() }
    val sounds: NotificationSounds = NotificationSounds(context, prefs, { pairing.load() }) { id, to ->
        (api() ?: throw LifeError.NotPaired).readNotificationSound(id, to)
    }.resetWith { clear() }
    /** Already-cached face bitmap lookup supplied by `App` while running (C165); never blocks. */
    @Volatile var faceBitmap: ((Party) -> Bitmap?)? = null
    /** Already-cached chat picture bitmap lookup by picture id, supplied by `App` while running. */
    @Volatile var chatPictureBitmap: ((String) -> Bitmap?)? = null
    val standIns = SystemStandIns(context, wording, sounds) { pairing.load() }.resetWith { clear() }
    private val cardNotices = SystemCardNotices(context, standIns, wording, sounds, faceBitmap = { faceBitmap?.invoke(it) }) { pairing.load() }.resetWith { clear() }
    val chatNotices = SystemChatNotices(context, pictureBitmap = { chatPictureBitmap?.invoke(it) }, sounds = sounds) { pairing.load() }.resetWith { clear() }
    private val notices = SystemThreadNotices(context, standIns, wording, sounds) { pairing.load() }.resetWith { clear() }
    private val computerNotice = SystemComputerNotice(context).resetWith { clear() }
    val fixes = FixStore(File(context.filesDir, "location-fixes"))
    val locationSwitch = LocationSwitch(prefs)
    val healthStore = HealthCursorStore(prefs).resetWith {
        lastHealthSyncAttemptMs = 0L
        reset()
        HealthSyncWorker.cancel(context)
    }
    @Volatile private var lastHealthSyncAttemptMs: Long = 0L
    val health by lazy { HealthAccess(refusals) { HealthConnectReader.grantedPermissions(context) } }
    /** Reads what Health Connect allows, and starts reading his sleep and workouts once he has just allowed it. */
    suspend fun refreshHealth(answer: Set<String>? = null) {
        if (!health.refresh(answer)) return
        healthStore.setEnabled(true)
        HealthSyncWorker.schedule(context)
        HealthSyncWorker.syncNow(context)
    }
    val healthSync by lazy {
        HealthSync(
            availability = { HealthConnectReader.availability(context) },
            grantedPermissions = { HealthConnectReader.grantedPermissions(context) },
            cursors = healthStore,
            currentPairingId = ::currentVoicePairingId,
            readSleep = { from, to -> HealthConnectReader.readSleep(context, from, to) },
            readWorkouts = { from, to, kcal -> HealthConnectReader.readWorkouts(context, from, to, kcal) },
        )
    }
    /** Ensures hourly Health Connect work is scheduled and runs a throttled foreground sync when paired and enabled. */
    fun syncHealthIfDue(context: Context) {
        val active = pairing.pairing ?: return
        if (!healthStore.isEnabled.value) return
        HealthSyncWorker.schedule(context)
        val now = System.currentTimeMillis()
        if (now - lastHealthSyncAttemptMs < HEALTH_FOREGROUND_COOLDOWN_MS) return
        lastHealthSyncAttemptMs = now
        val expectedId = voicePairingId(active)
        val api = HealthAPI(active, voiceHttp(active))
        scope.launch(Dispatchers.IO) {
            val outcome = healthSync.sync(expectedPairingId = expectedId) { chunk -> api.upload(chunk) }
            if (outcome is HealthSync.Outcome.Failed && lastHealthSyncAttemptMs == now) {
                lastHealthSyncAttemptMs = 0L
            }
        }
    }
    private val _voicePairingId = MutableStateFlow<String?>(null)
    /** Reactive identity of the **voice server** pairing (distinct from Life's connector pairing). */
    val voicePairingIdFlow: StateFlow<String?> = _voicePairingId.asStateFlow()

    val pairing: PairingStore = PairingStore(prefs, KeystoreSeal("pairing"), paired = {
        syncVoicePairingId(newGrant = true)
        scope.launch(Dispatchers.IO) { clipAudioOrNull?.clearOthers(currentVoicePairingId()) }
        UploadWorker.start(context, now = true, hasPaired = true)
        if (healthStore.isEnabled.value) HealthSyncWorker.schedule(context)
        settlePushToken()
        scope.launch { maybeSendHeartbeat(force = true) }
        refreshReportedPendantIfNotConnected()
    }, moved = {
        syncVoicePairingId()
        reportedPendant.syncPairing(currentVoicePairingId())
        lastHealthSyncAttemptMs = 0L
        healthStore.reset()
        HealthSyncWorker.cancel(context)
        playbackOrNull?.forget()
        scope.launch { resetComposerUpload() }
        clearClipCache()
        clearReports()
        runCatching { File(context.cacheDir, VOICE_SAMPLE_DIR).deleteRecursively() }
        namedVoices.clear()
        clearWakeDetector()
        clearHeyLife()
    }, rekey = { old, next ->
        rekeyVoiceQueues(listOf(File(context.filesDir, FileQuietRangeOutbox.FILE_NAME),
            File(context.noBackupFilesDir, "hey-life-pending-cancels.json")), voicePairingKey(old), voicePairingKey(next))
    }, left = ::left)
    val network = PhoneNetwork(context)
    val pendant = PendantStore(prefs)
    val omiUpdater = OmiUpdater(
        pendant,
        report = ::reportProgress,
    )
    val phoneBuild: String = com.ericedouard.life.BuildConfig.VERSION_CODE.toString()

    val uiFailures = com.ericedouard.life.settings.phone.UiFailureTracker(
        phoneBuild = phoneBuild,
    )

    fun reportUiFailure(surface: String, action: String) {
        val period = diagnosticConsent.diagnosticsPeriod ?: return
        val report = uiFailures.record(surface, action) ?: return
        scope.launch {
            PhoneProgressReporter.send(api(), report, isSharingEnabled = period === diagnosticConsent.diagnosticsPeriod)
        }
    }

    private val heldReports = com.ericedouard.life.settings.phone.HeldReports(
        read = { prefs.getString(HELD_REPORTS_KEY, null) },
        write = { held -> prefs.edit { if (held == null) remove(HELD_REPORTS_KEY) else putString(HELD_REPORTS_KEY, held) } },
    )

    /** One failed dictation, or how a later try of it went: held until his computer can be reached. */
    fun reportDictationFailure(trace: com.ericedouard.life.dictation.DictationTrace, outcome: String) {
        if (pairing.load() == null) return
        val report = com.ericedouard.life.settings.phone.PhoneReport.dictationFailure(
            trace.phone, trace.computer, trace.languages, trace.missing, outcome, phoneBuild,
        )
        heldReports.add(listOf(PhoneProgressReporter.bodyOf(report)))
        sendHeldReports()
    }

    private fun sendHeldReports() {
        val period = diagnosticConsent.diagnosticsPeriod ?: return
        val api = api() ?: return
        scope.launch {
            heldReports.send(
                post = { PhoneProgressReporter.post(api, it) },
                isAllowed = { period === diagnosticConsent.diagnosticsPeriod },
            )
        }
    }

    fun reportProgress(report: com.ericedouard.life.settings.phone.PhoneReport?) {
        val period = diagnosticConsent.usagePeriod ?: return
        val valid = report ?: return
        scope.launch {
            PhoneProgressReporter.send(api(), valid, isSharingEnabled = period === diagnosticConsent.usagePeriod)
        }
    }
    val setup = SetupStore(prefs)
    val refusals = PermissionRefusals(prefs) { permission, state ->
        reportProgress(
            com.ericedouard.life.settings.phone.PhoneReport.permissionState(
                permission = permission,
                state = state,
                phoneBuild = phoneBuild,
            ),
        )
    }
    /** Wired by `App` once `hostUpdates` is constructed so the 120s local alarm stays quiet during a computer update. */
    var isUpdatingComputerCheck: () -> Boolean = { false }

    val reach = ReachStore(
        prefs, pairing, computerNotice, pendant::isSyncOn,
        isUpdatingComputer = { isUpdatingComputerCheck() },
        onReachChange = { change, downDurationMs ->
            val state = if (change == ComputerReach.Change.Down) "host_unreachable" else "online"
            val durationSeconds = downDurationMs?.let { it / 1000.0 }
            reportProgress(
                com.ericedouard.life.settings.phone.PhoneReport.networkStateChanged(
                    state = state,
                    durationSeconds = durationSeconds,
                    phoneBuild = phoneBuild,
                ),
            )
        },
    )
    val webAddressProver by lazy { WebAddressProver(prefs, ::api, { pairing.load()?.pairingId }) }
    fun proveWebAddress() {
        scope.launch(Dispatchers.IO) { webAddressProver.prove() }
    }
    val reportedPendant = com.ericedouard.life.pendant.ReportedPendantStore(
        api = { pairing.pairing?.let { com.ericedouard.life.pendant.ReportedPendantAPI(it, voiceHttp(it)) } },
        pairingId = ::currentVoicePairingId,
        prefs = prefs,
    )

    fun isPendantElsewhere(): Boolean =
        reportedPendant.isHeldElsewhere(
            isConnectedHere = pendant.status.value.link.isConnectedHere,
            hasKnownPendant = pendant.chosen.value != null,
        )

    fun refreshReportedPendantIfNotConnected() {
        val connected = pendant.status.value.link.isConnectedHere
        if (connected) return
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
    val dismissedAppearances = com.ericedouard.life.thread.DismissedAppearancesStore(File(context.filesDir, "dismissed-appearances")) {
        pairing.load()?.let { com.ericedouard.life.thread.DismissedThreadAppearances.pairingScope(it.endpoint.origin, it.endpoint.clientId) }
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

    /** Work that outlives a screen: a turned one never loses his change. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** Updated by `Shell` while the app is in the foreground; live voice never starts from the background. */
    @Volatile var isAppInFront: Boolean = false

    /** Set by `App` so live voice `asked` and `answered` events refresh the thread. */
    @Volatile var onLiveVoiceRefreshThread: (() -> Unit)? = null

    /** Set by `App` so starting live voice stops any active dictation (keeping its words). */
    @Volatile var onBeforeLiveVoiceStart: (() -> Unit)? = null

    /** True when a test/picture audio override is active (no mic permission needed). */
    val hasLiveVoiceAudioOverride: Boolean get() = liveVoiceAudioOverride != null

    val liveVoicePresence = LiveVoicePresenceStore(prefs)

    private val liveVoiceAudioEngine by lazy {
        LiveVoiceAudioEngine(context, scope, quietOutbox, ::currentVoicePairingId)
    }

    internal val liveVoiceAudioProxy: LiveVoiceAudio = LiveVoiceAudioProxy {
        liveVoiceAudioOverride ?: liveVoiceAudioEngine
    }

    val liveVoice: LiveVoiceSession by lazy {
        LiveVoiceService.onEndRequested = { liveVoice.end(sendEnd = true) }
        LiveVoiceSession(
            scope = scope,
            transport = LifeLiveVoiceTransport(::api),
            audio = liveVoiceAudioProxy,
            onRefreshThread = { onLiveVoiceRefreshThread?.invoke() },
            onPresenceChanged = liveVoicePresence::save,
            onActiveChanged = { active ->
                if (active) {
                    if (isAppInFront && liveVoiceAudioOverride == null) LiveVoiceService.start(context)
                } else {
                    LiveVoiceService.stop(context)
                }
            },
            onBeforeStart = {
                com.ericedouard.life.settings.LiveVoiceCache.stopActiveSample()
                onBeforeLiveVoiceStart?.invoke()
            },
            readScreenInFront = { readScreenInFront?.invoke() },
            initialInfo = liveVoicePresence.load(),
        ).resetWith { onPairingChanged(liveVoicePresence.load()) }
    }

    private val liveVoiceAsksTaken = mutableSetOf<Pair<String?, Int>>()

    /** He asked Life to talk, in thread entry `entry`: starts once, however many ways it reaches this phone (its own ask's answer, a
     * read of the thread, a tap on its notification), so ending the conversation never opens it again. Only with the app in front. */
    internal fun startLiveVoiceAskedIn(entry: Int) {
        if (!isAppInFront || !liveVoice.state.value.isAvailable) return
        val isNew = synchronized(liveVoiceAsksTaken) { liveVoiceAsksTaken.add(currentVoicePairingId() to entry) }
        if (isNew) liveVoice.start(greets = true)
    }

    /** What stands in front of him now (`App.screenInFront`); nothing with no window up. */
    var readScreenInFront: (() -> AskedFrom?)? = null
    private val heyLifeAskTransport by lazy {
        HeyLifeAskTransport(scope, ::api, { readScreenInFront?.invoke() }, onLiveVoiceAct = ::startLiveVoiceAskedIn)
    }

    private val liveAudio: HeyLifeAudioController = HeyLifeAudioController(
        context = context,
        scope = scope,
        voicePairing = { pairing.pairing },
        currentVoicePairingId = ::currentVoicePairingId,
        httpClientFor = { voiceHttp(it) },
        api = ::api,
        isPlaybackHeard = { playbackOrNull?.isHeardByPendant == true },
        isDictating = { dictationCapture.isRecording || liveVoice.isHearing },
        quietOutbox = { quietOutbox },
        hapticsEnabled = { settings.phone.value.isHapticsOn != false },
        encodeOggOpus = { packets ->
            runCatching {
                val writer = OggOpusWriter(sampleRate = OpusPcmDecoder.TARGET_SAMPLE_RATE, channels = 1)
                packets.forEachIndexed { idx, pkt ->
                    writer.writePacket(pkt, samples48k = OggOpusWriter.packetSamples48k(pkt), isLast = idx == packets.lastIndex)
                }
                writer.finish()
            }.getOrNull()
        },
        onClosedWake = { pairing, wake -> pendant.presses.resolve(pairing, wake, false) },
        onAskHeard = { heyLifeAskTransport.heard(it) },
        sendVerified = { send, onProgress -> heyLifeAskTransport.sendVerified(send, onProgress) },
        cancelTurn = { wakeStartMs, wroteAtMs, cancelReason ->
            heyLifeAskTransport.cancelTurn(wakeStartMs, wroteAtMs, cancelReason)
        },
    )

    // Before `init`, whose collectors use it at once on another thread.
    val presses: PressCoordinator by lazy {
        PressCoordinator(
            scope, pendant.presses, liveAudio.liveAudio, ::currentVoicePairingId,
            { pairing.pairing }, ::voiceHttp, ::api, { readScreenInFront?.invoke() }, ::recordsLive,
            receipt = { isPaused -> SystemPendantNotices(context).pressed(isPaused) },
            hurry = { UploadWorker.start(context, now = true) },
            clearReceipt = { SystemPendantNotices(context).clearPress() },
            onLiveVoiceAct = ::startLiveVoiceAskedIn,
            pressStatus = {
                if (pendant.kind == com.ericedouard.life.pendant.PendantKind.Limitless) pendant.pressStatus?.await() else null
            },
            onFastEvent = { fields ->
                val event = com.ericedouard.life.settings.phone.DiagnosticSanitizer.event("press.fast", fields, System.currentTimeMillis())
                    ?: return@PressCoordinator
                scope.launch(Dispatchers.IO) { runCatching { voiceReports()?.postEvent(event) } }
            },
        )
    }

    init {
        // An alert whose level he turned off goes at once, not at the next copy.
        scope.launch(Dispatchers.IO) { settings.phone.collect { pendantAlerts.levelsChanged() } }
        // Keep the last-connected-here instant fresh on connect, disconnect while known, and launch if already connected.
        scope.launch(Dispatchers.Default) {
            var seenInitial = false
            pendant.status.map { it.link.isConnectedHere }.distinctUntilChanged().collect { connected ->
                if (connected || (seenInitial && pendant.chosen.value != null)) reportedPendant.noteLocalConnection()
                seenInitial = true
            }
        }
        scope.launch(Dispatchers.Default) { PendantWidget.follow(context, this@Store) }
        scope.launch(Dispatchers.Default) {
            combine(pendant.status, pendant.chosen, pendant.syncOn) { status, chosen, isSyncOn ->
                PendantTileState.of(chosen != null, pendant.kind, status, isSyncOn)
            }.distinctUntilChanged().collect { PendantRecordingTile.requestUpdate(context) }
        }
        // Keep Pendant widget and Quick Settings tile disabled unless a pendant is paired.
        scope.launch(Dispatchers.Default) {
            pendant.chosen.map { it != null }.distinctUntilChanged().collect { isPaired ->
                PendantWidget.setEnabled(context, isPaired)
                PendantRecordingTile.setEnabled(context, isPaired)
            }
        }
        // Register eagerly so unpairing still pushes a `cleared = true` wipe even if `watchRelay` was never lazily touched.
        registerReset { watchRelay.clear() }
        scope.launch(Dispatchers.Default) {
            combine(pendant.status, pendant.chosen, pendant.syncOn, settings.phone) { status, chosen, isSyncOn, phone ->
                if (chosen == null) null else WatchRelay.recordingForContext(context, status, true, isSyncOn, phone)
            }.distinctUntilChanged().collect { watchRelay.updateRecording(it) }
        }
        scope.launch(Dispatchers.Default) {
            var paused = false
            pendant.status.collect { status ->
                val nowPaused = status.recording is RecordingState.Paused
                if (nowPaused && !paused) liveAudio.liveAudio.clear()
                paused = nowPaused
                presses.onModeEvidence(PressMode.of(status.recording))
                liveAudio.onPendantLinkChanged(status.link.isUp)
            }
        }
        scope.launch(Dispatchers.Default) {
            var changedAtMs = SystemClock.elapsedRealtime()
            network.network.map { it != null }.distinctUntilChanged().drop(1).collect { isOnline ->
                val now = SystemClock.elapsedRealtime()
                val durationSeconds = ((now - changedAtMs).coerceAtLeast(0L)) / 1000.0
                changedAtMs = now
                if (isOnline) presses.flushPaused()
                reportProgress(
                    com.ericedouard.life.settings.phone.PhoneReport.networkStateChanged(
                        state = if (isOnline) "online" else "offline",
                        durationSeconds = durationSeconds,
                        phoneBuild = phoneBuild,
                    ),
                )
            }
        }
    }

    val settingsModel by lazy {
        SettingsModel(
            api = ::api,
            scope = scope,
            follow = { view ->
                settings.follow(view)
                view.setting(SettingsMap.HIDDEN_SOURCES)?.let { sources ->
                    if (sources.isKnown(sources.value)) search.followHidden(
                        sources.value.items.mapNotNull { it.text }.toSet() +
                            view.hiddenInLife?.let { it.personRefs + it.allHiddenMatterIDs }.orEmpty()
                    )
                }
                fun choice(key: String) = (view.setting(key)?.takeUnless { it.isUnavailable }?.value as? JsonPrimitive)
                    ?.takeUnless { it.isString }?.booleanOrNull
                val before = diagnosticConsent.diagnosticsPeriod
                diagnosticConsent.update(
                    choice(DiagnosticConsent.ERRORS), view.diagnosticsSince,
                    choice(DiagnosticConsent.USAGE), view.analyticsSince,
                )
                if (before !== diagnosticConsent.diagnosticsPeriod) uiFailures.reset()
                if (diagnosticConsent.isDiagnosticsOn) sendHeldReports() else heldReports.clear()
                pairing.load()?.let {
                    wording.follow(view, it.endpoint.origin, it.endpoint.clientId)
                    sounds.follow(view, it.endpoint.origin, it.endpoint.clientId)
                    scope.launch(Dispatchers.IO) { sounds.fetchChosen() }
                }
                if (diagnosticConsent.isDiagnosticsOn || diagnosticConsent.isAnalyticsOn) scope.launch(Dispatchers.IO) { flushReports() }
                syncHeyLifeSettings(view)
            },
            onReportingPick = { key, on ->
                diagnosticConsent.choosing(key, on)
                if (key == DiagnosticConsent.ERRORS && !on) {
                    uiFailures.reset()
                    heldReports.clear()
                }
            },
            onReportingAnswer = diagnosticConsent::answered,
            onTranscriptionOff = { liveAudio.liveAudio.transcription(false) },
            beforeRead = { unlockStore.beginRead() },
            afterRead = { view, token -> unlockStore.read(view, token as? UnlockStore.ReadToken) },
        )
    }
    val instructions by lazy { InstructionsModel(::api, scope) }
    val automation by lazy { AutomationModel(settingsModel, scope) }
    val networks by lazy { NetworksModel(::api, scope) }
    val chatFilters by lazy { ChatFiltersModel(::api, scope) }
    @Volatile var showsHiddenInLife: () -> Boolean = { false }
    @Volatile var hiddenEpoch: () -> Long = { 0L }
    val agents by lazy { AgentsModel(::api, scope, showsHiddenInLife = { showsHiddenInLife() }, hiddenEpoch = { hiddenEpoch() }) }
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
    private val client by lazy { MCPClient(pairing, macLink::client) }

    internal fun voiceHttp(target: Pairing) = client.voiceHttp(target, pairing.load(), macLink.client(target.macLink))

    /** Self-ringing reminder engine (T3a). Uses credential-encrypted `prefs` only, never device-protected storage. */
    private val ringScheduler by lazy { SystemRingAlarmScheduler(context) }
    val reminderRinger: ReminderRinger by lazy {
        ReminderRinger(
            api = object : ReminderRingingAPI {
                override suspend fun ringing(request: PhoneRinging): PhoneRings =
                    (api() ?: throw LifeError.NotPaired).ringing(request).also { answer ->
                        // Here before any of them rings, with Life out of reach by then.
                        scope.launch(Dispatchers.IO) { sounds.fetch(answer.plan.map { it.sound }, within = 60_000) }
                    }

                override suspend fun answerReminder(answer: ReminderAnswer): ReminderAnswered =
                    (api() ?: throw LifeError.NotPaired).answerReminderResult(answer)
            },
            scheduler = ringScheduler,
            permission = ringScheduler,
            store = reminderRingerStore,
            markTold = { pairingId, reminder -> told.markRingTold(pairingId, reminder) },
            onInexactFallbackOnce = { refreshExactAlarmState() },
            onPromptExactAlarm = { refreshExactAlarmState() },
        )
    }

    private val _exactAlarmsAllowed by lazy { MutableStateFlow(ringScheduler.canScheduleExact()) }
    /** Reactive `SCHEDULE_EXACT_ALARM` state refreshed on resume, environment broadcasts, and sync fallbacks. */
    val exactAlarmsAllowed: StateFlow<Boolean> get() = _exactAlarmsAllowed.asStateFlow()

    fun refreshExactAlarmState(): Boolean =
        ringScheduler.canScheduleExact().also { _exactAlarmsAllowed.value = it }

    /** Posts a locally sounded reminder notification after `onRingFired` already marked it told. */
    fun postLocalRing(ring: LocalRing, note: String? = null) {
        val body = listOfNotNull(ring.body.ifBlank { null }, note).joinToString("\n")
        notices.post(
            Told.News(
                tag = Told.tagOf(ring.reminderId),
                text = body,
                title = ring.title,
                reminder = ring.toReminder(),
                isAlarm = ring.isAlarm,
            ),
            alerts = true,
        )
    }

    /** After first unlock (`ACTION_USER_UNLOCKED`), sounds any kept ring whose fire time passed while locked. */
    fun postLockedBootRingsIfDue(pairingId: String, now: java.time.Instant = java.time.Instant.now(), zone: java.time.ZoneId = java.time.ZoneId.systemDefault()) {
        val creds = pairing.load()?.takeIf { it.pairingId == pairingId } ?: return
        val ringPairing = com.ericedouard.life.thread.RingPairing(creds.pairingId, creds.endpoint.origin, creds.endpoint.clientId)
        for (planned in reminderRingerStore.plan) {
            val local = LocalRing.of(planned, ringPairing, now, zone) ?: continue
            val oneShot = local.oneShotInstant(zone) ?: continue
            if (reminderRingerStore.held[local.identifier]?.isSounding == true) continue
            if (!oneShot.isAfter(now) && reminderRinger.onRingFired(local, pairingId, now, zone)) {
                postLocalRing(local, note = ReminderRinger.LOCKED_BOOT_NOTICE)
            }
        }
    }

    /** Bounded crash/error outbox cleared on unpair/re-pair or when `reporting.diagnostics` turns OFF. */
    val crashOutbox by lazy { CrashOutbox(File(context.noBackupFilesDir, CRASH_OUTBOX_DIR)) }

    /** Live `reporting.diagnostics` / `reporting.analytics` consent boundary for O3 reporting. */
    val diagnosticConsent by lazy { DiagnosticConsent(prefs, crashOutbox) }

    private val reportJson = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    private fun clearReports() {
        diagnosticConsent.clear()
        uiFailures.reset()
        heldReports.clear()
        prefs.edit { remove(HEARTBEAT_SCHEDULE_KEY) }
    }

    /** Voice-server reporting API under the active voice pairing; null when unpaired. */
    fun voiceReports(): VoiceReportAPI? = pairing.pairing?.let { VoiceReportAPI(it, voiceHttp(it)) }

    /** Collects post-consent historical exits and flushes pending reports gated on current consent. */
    suspend fun flushReports() = withContext(Dispatchers.IO) {
        val errors = diagnosticConsent.diagnosticsPeriod
        val usage = diagnosticConsent.usagePeriod
        val reportsApi = voiceReports() ?: return@withContext
        val diagOn = errors != null
        val analyticsOn = usage != null
        val sinceMs = errors?.since ?: 0L
        if (errors != null) {
            val newest = CrashAndErrorReporter.collectHistoricalExits(
                context = context,
                consent = diagnosticConsent,
                period = errors,
                lastSeenTimestampMs = diagnosticConsent.lastExitTimestampMs,
            )
            if (errors === diagnosticConsent.diagnosticsPeriod && newest > diagnosticConsent.lastExitTimestampMs) {
                diagnosticConsent.lastExitTimestampMs = newest
            }
        }
        CrashAndErrorReporter.flush(
            outbox = crashOutbox,
            isDiagnosticsAllowed = diagOn,
            isEventsAllowed = analyticsOn,
            diagnosticsConsentSinceMs = sinceMs,
            analyticsConsentSinceMs = usage?.since ?: 0L,
        ) { path, bodyJson ->
            val current = if (path == "/diagnostics") errors === diagnosticConsent.diagnosticsPeriod else usage === diagnosticConsent.usagePeriod
            if (current) reportsApi.postRaw(path, bodyJson) else 0
        }
    }

    /** Sends a capture-health heartbeat when due (every 6 h, zone change, or notable link/storage/write transitions), or immediately when `force` is true (e.g. right after pairing). */
    suspend fun maybeSendHeartbeat(force: Boolean = false) = withContext(Dispatchers.IO) {
        val reportsApi = voiceReports() ?: return@withContext
        val nowMs = System.currentTimeMillis()
        val zoneId = ZoneId.systemDefault().id
        val status = pendant.status.value
        val freeBytes = runCatching { context.filesDir.usableSpace }.getOrNull()
        val current = if (force) {
            HeartbeatSchedule()
        } else {
            prefs.getString(HEARTBEAT_SCHEDULE_KEY, null)
                ?.let { runCatching { reportJson.decodeFromString<HeartbeatSchedule>(it) }.getOrNull() }
                ?: HeartbeatSchedule()
        }
        val decision = current.evaluate(
            connected = status.link.isUp || status.link == PendantLink.Resting,
            recordingState = status.recordingSaid(pendant.kind),
            writeFailure = status.failure == CopyFailure.CantSave,
            storageLow = (freeBytes ?: Long.MAX_VALUE) < HeartbeatSchedule.PHONE_LOW_BYTES,
            nowMillis = nowMs,
            zoneId = zoneId,
            hasBattery = status.hasLinkBattery,
        ) ?: return@withContext
        val upload = AndroidDeviceSignals.buildHeartbeat(
            reason = decision.reason,
            status = status,
            phone = AndroidDeviceSignals.phoneOf(context, freeBytes),
            focus = AndroidDeviceSignals.focusOf(context),
            onCall = AndroidDeviceSignals.onCallOf(context),
            nowMillis = nowMs,
            zoneId = zoneId,
            isLinked = pendant.chosen.value != null,
            kind = pendant.kind,
        )
        val code = reportsApi.postHeartbeat(upload)
        if (code in 200..299) {
            prefs.edit { putString(HEARTBEAT_SCHEDULE_KEY, reportJson.encodeToString(decision.next)) }
        }
    }

    /** Sends an immediate heartbeat with cleared `lastKnown` so the voice server exits `Paired` right after forgetting a pendant. */
    suspend fun sendForgetHeartbeat() = withContext(Dispatchers.IO) {
        val reportsApi = voiceReports() ?: return@withContext
        val nowMs = System.currentTimeMillis()
        val zoneId = ZoneId.systemDefault().id
        val freeBytes = runCatching { context.filesDir.usableSpace }.getOrNull()
        val upload = AndroidDeviceSignals.buildHeartbeat(
            reason = com.ericedouard.life.settings.phone.HeartbeatReason.Disconnect,
            status = com.ericedouard.life.pendant.PendantStatus(),
            phone = AndroidDeviceSignals.phoneOf(context, freeBytes),
            focus = AndroidDeviceSignals.focusOf(context),
            onCall = AndroidDeviceSignals.onCallOf(context),
            nowMillis = nowMs,
            zoneId = zoneId,
            isLinked = false,
        )
        val code = reportsApi.postHeartbeat(upload)
        if (code in 200..299) {
            prefs.edit {
                putString(
                    HEARTBEAT_SCHEDULE_KEY,
                    reportJson.encodeToString(
                        HeartbeatSchedule(
                            lastSentMillis = nowMs,
                            lastZone = zoneId,
                            lastConnected = false,
                            lastRecording = "unknown",
                        ),
                    ),
                )
            }
        }
    }

    /** A pairing with Life ended, the app open or not: reset computer state, never the phone’s undelivered captures. */
    private fun left() {
        onReset.forEach { it() }
        com.ericedouard.life.messaging.clearCopiedPhotos(context.cacheDir)
        scope.launch { resetComposerUpload() }
        clearClipCache()
        clearReports()
        runCatching { File(context.cacheDir, VOICE_SAMPLE_DIR).deleteRecursively() }
        namedVoices.clear()
        clearWakeDetector()
        clearHeyLife()
        reportedPendant.clearPairing()
    }

    internal fun clearHeyLife() {
        presses.forget()
        liveAudio.liveAudio.resetTranscription()
        liveAudio.clearHeyLife()
    }

    private fun recordsLive() = liveAudio.liveAudio.transcriptionOn == true && pendant.isSyncOn && pendant.recorder != null &&
        pendant.status.value.recording !is RecordingState.Paused

    internal fun onButton(report: ButtonReport, mode: PressMode, hurryCopy: () -> Unit) {
        val pairingAtPress = currentVoicePairingId()
        val generation = pendant.presses.generation
        scope.launch {
            if (currentVoicePairingId() != pairingAtPress) return@launch
            val wake = heyLife.state.value?.takeIf {
                it.phase == com.ericedouard.life.spokenask.SpokenAskState.Phase.Listening
            }
            presses.receive(report, mode, wake?.wakeStartMs, wake?.firstWakeEndMs, generation) {
                if (wake != null) heyLife.finishAtButton(wake.id, report.at)
                hurryCopy()
            }
            // Its mode may have become known while the press was on its way here.
            if (mode == PressMode.Unknown) presses.onModeEvidence(PressMode.of(pendant.status.value.recording))
        }
    }

    private fun syncHeyLifeSettings(view: com.ericedouard.life.settings.SettingsView) {
        liveAudio.liveAudio.transcription((view.setting("transcription")?.let(settingsModel::shown) as? JsonPrimitive)?.booleanOrNull)
        val enabled = (view.setting(SettingsMap.HEY_LIFE)?.let(settingsModel::shown) as? JsonPrimitive)?.booleanOrNull == true
        val threshold = (view.setting("voice.heyLifeThreshold")?.let(settingsModel::shown) as? JsonPrimitive)?.floatOrNull
        val checkRaw = (view.setting(SettingsMap.HEY_LIFE_CHECK)?.let(settingsModel::shown) as? JsonPrimitive)?.contentOrNull
        liveAudio.syncSettings(enabled, threshold, HeyLifeCheckMode.of(checkRaw))
    }

    internal fun clearWakeDetector(): Unit = liveAudio.clearWakeDetector()

    /** Mac link ID of the currently paired computer; null when unpaired or paired without a Mac link. */
    fun pairedMacLink(): String? = pairing.load()?.endpoint?.macLink?.mac

    /** Life's connector under the pairing held now; null when not paired. */
    fun api(): LifeAPI? = pairing.load()?.let { credentials ->
        LifeAPI(client, credentials.pairingId) {
            scope.launch { if (pairing.load()?.pairingId == credentials.pairingId) search.forget() }
        }
    }

    internal val search = SearchStore(
        scope, { words, tier -> api()?.searchPhone(words, tier) }, reads,
        pairing = { pairing.load()?.pairingId }, revealing = { showsHiddenInLife() },
    ).resetWith { forget() }

    /** Persisted moving state while his computer moves to a new computer (`HostMoveState`). */
    val hostMove by lazy { HostMoveState(prefs, { pairing.load()?.pairingId }) }

    /** The update of Life on his computer; `phoneOffer`: this app's own later version. */
    fun hostUpdates(phoneOffer: () -> String?) =
        HostUpdates(
            prefs,
            { pairing.load()?.pairingId },
            phoneOffer,
            onHostMovingStatus = { pairingId, movingSince -> hostMove.applyHostHeader(movingSince, pairingId) },
            onOfferCleared = { standIns.take { it.kind == PushKind.COMPUTER_UPDATE } },
        ) { pairingId, answer -> LifeAPI(client, pairingId).hostUpdate(answer) }

    /** What his computer knows of his voice, under the pairing held now; null when not paired with its voice server. */
    fun ownerVoice(): OwnerVoiceAPI? = pairing.pairing?.let { OwnerVoiceAPI(it, voiceHttp(it)) }

    /** Waiting conversations in the voice server's holding store (`/new-voices`); null when unpaired. */
    fun newVoices(): NewVoicesAPI? = pairing.pairing?.let { NewVoicesAPI(it, voiceHttp(it)) }

    /** Latest transcribed passages (`GET /turns/latest`), under the pairing held now. */
    fun latestTurns(): LatestTurnsAPI? = pairing.pairing?.let { LatestTurnsAPI(it, voiceHttp(it)) }

    /** Latest turns API bound to `expectedPairingId`; null when unpaired or re-paired to a different voice server. */
    fun latestTurnsFor(expectedPairingId: String?): LatestTurnsAPI? =
        expectedPairingId?.let { expected ->
            pairing.pairing?.takeIf { voicePairingId(it) == expected }?.let { LatestTurnsAPI(it, voiceHttp(it)) }
        }

    /** Cited recording lookups (`/turns/clip`, `/conversations/{id}`, `/transcripts/{id}/audio`), under the active voice pairing. */
    fun recordings(): RecordingsAPI? = pairing.pairing?.let { RecordingsAPI(it, voiceHttp(it)) }

    /** Recordings API bound to `expectedPairingId`; null when unpaired or re-paired to a different voice server. */
    fun recordingsFor(expectedPairingId: String): RecordingsAPI? =
        pairing.pairing?.takeIf { voicePairingId(it) == expectedPairingId }?.let { RecordingsAPI(it, voiceHttp(it)) }

    /** Voice API bound to `expectedPairingId`; null when unpaired or re-paired to a different voice server. */
    fun ownerVoiceFor(expectedPairingId: String): OwnerVoiceAPI? =
        pairing.pairing?.takeIf { voicePairingId(it) == expectedPairingId }?.let { OwnerVoiceAPI(it, voiceHttp(it)) }

    /** Live identity of the **voice server** pairing (distinct from Life's connector pairing); null when unpaired. */
    internal fun currentVoicePairingId(): String? = pairing.pairing?.let(::voicePairingId)

    private fun syncVoicePairingId(newGrant: Boolean = false) {
        val id = currentVoicePairingId()
        if (id != null) pendant.presses.reconnect(id, newGrant)
        reportedPendant.syncPairing(id)
        _voicePairingId.value = id
    }

    @Volatile private var playbackOrNull: PlaybackStore? = null
    @Volatile private var clipAudioOrNull: ClipAudio? = null

    /** Pairing-isolated cache of voice-server clip files (`cacheDir/clips/<hash(voicePairingId)>/<job>.ogg`). */
    val clipAudio by lazy {
        ClipAudio(
            folder = File(context.cacheDir, CLIPS_DIR),
            pairingIdOf = ::voicePairingId,
            activePairing = { pairing.pairing },
            fetchAudio = { target, job -> RecordingsAPI(target, voiceHttp(target)).jobAudio(job) },
        ).also { clipAudioOrNull = it }
    }

    internal fun clearClipCache() {
        clipAudioOrNull?.clear() ?: runCatching { File(context.cacheDir, CLIPS_DIR).deleteRecursively() }
    }

    /** One shared clip-download & rapid-tap coordinator for `ReadAlong`, `VoicesPage`, and `MatterEvidenceRow`. */
    val recordingPlay by lazy {
        RecordingPlayCoordinator(playback, clipAudio, ::currentVoicePairingId)
    }

    /** Voices answered during this session, cleared automatically on re-pairing or sign-out. */
    val namedVoices = NamedVoices().resetWith { clear() }

    /** Persisted local quiet-range outbox (`quiet-ranges-outbox.json`, excluded by `no_backup.xml`). */
    val quietOutbox by lazy { FileQuietRangeOutbox(File(context.filesDir, FileQuietRangeOutbox.FILE_NAME)) }

    /** Updated synchronously by `Shell` so eyes-free cues suppress tones only when the Thread is truly visible. */
    var isThreadVisible: Boolean
        get() = liveAudio.isThreadVisible
        set(value) {
            liveAudio.isThreadVisible = value
        }

    /** Reconciles thread entries carrying `wakeStart` back into an active Hey Life ask (pendant batch fallback). */
    fun syncHeyLifeEntries(entries: List<HeyLifeThreadUpdate>, activePairingId: String?) =
        liveAudio.syncThreadEntries(entries, activePairingId)

    /** Flushes persisted wake cancellations before pendant batch audio uploads. True only when none remain pending. */
    suspend fun flushPendingHeyLifeCancels(): Boolean = liveAudio.flushPendingCancelsNow()

    /** Live "Hey Life" coordinator wired to the pendant wake detector, silence clock, live words, cues, and Thread UI. */
    val heyLife: HeyLifeLiveCoordinator get() = liveAudio.heyLife

    /** On-device Hey Life wake-word detector (CPU-only ONNX Runtime, model from `GET /wake-model`, no backup). */
    val wakeDetector get() = liveAudio.wakeDetector

    /** Non-blocking hook for live Limitless pages: caches recent Opus packets, runs wake detection, and drives speech end. */
    internal fun onLivePendantPage(page: LimitlessPage) {
        if (currentVoicePairingId() == null) return
        val chunks = page.audioChunks()
        cacheLivePage(page, chunks)
        // After its sound: whoever waits for this page's end finds its words already there.
        liveAudio.liveAudio.recordPageEnd(page.boot, page.index, page.endsWithStopSession, hasAudio = chunks.isNotEmpty() || page.audioMillis > 0)
    }

    private fun cacheLivePage(page: LimitlessPage, chunks: List<LimitlessPage.AudioChunk>) {
        if (chunks.isEmpty()) return
        val now = System.currentTimeMillis()
        val pageOpenedAt = page.openedAt
        val pageUptime = page.uptime
        val packets = ArrayList<LiveOpusPacket>()
        val rawPackets = ArrayList<ByteArray>()
        for (chunk in chunks) {
            var packetMs = chunk.startMs
            val chunkOffset = if (pageOpenedAt != null) maxOf(chunk.startMs - pageOpenedAt, 0L) else 0L
            var packetUptime = pageUptime?.let { it + chunkOffset }
            for (packet in chunk.opusPackets) {
                packets += LiveOpusPacket(packetMs, page.boot, page.index, packetUptime, packet)
                rawPackets += packet
                packetMs += HeyLifeAudioController.LIVE_PACKET_MS
                packetUptime = packetUptime?.plus(HeyLifeAudioController.LIVE_PACKET_MS)
            }
        }
        liveAudio.onLivePackets(
            pageIndex = page.index,
            startMs = chunks.first().startMs,
            packets = packets,
            rawPackets = rawPackets,
            receivedAtMillis = now,
        )
    }

    /** Non-blocking hook for live Omi audio batches (`OmiLiveSession`, C24/C25): feeds Hey Life without blocking BLE or disk. */
    internal fun onLiveOmiAudio(batch: OmiLiveAudioBatch) {
        if (batch.packets.isEmpty()) return
        if (currentVoicePairingId() == null) return
        var packetMs = batch.startMillis
        val packets = batch.packets.map { packet ->
            LiveOpusPacket(packetMs, boot = 0L, pageIndex = batch.pageIndex, uptimeMs = null, data = packet).also {
                packetMs += HeyLifeAudioController.LIVE_PACKET_MS
            }
        }
        liveAudio.onLivePackets(
            pageIndex = batch.pageIndex,
            startMs = batch.startMillis,
            packets = packets,
            rawPackets = batch.packets,
            receivedAtMillis = batch.receivedAtMillis,
        )
    }

    /** Crash-safe dictation PCM recovery journal (`no_backup.xml` excluded), kept across pairing changes. */
    val dictationRecovery by lazy { DictationRecoveryStore(File(context.filesDir, "dictation-recovery")) }

    /** Captures 16 kHz mono Int16 PCM once and encodes to Ogg Opus. */
    val dictationCapture by lazy {
        DictationCapture(context, dictationRecovery)
    }

    private val uploads = java.util.concurrent.ConcurrentHashMap<Dictation, Pair<String, ComposerUpload>>()

    /** `of`'s own incremental `POST /dictation/composer` uploader, bound to the current voice pairing. */
    fun composerUpload(of: Dictation): ComposerUpload? {
        val active = pairing.pairing ?: return null
        val key = voicePairingId(active)
        uploads[of]?.takeIf { it.first == key }?.let { return it.second }
        return ComposerUpload(DictationAPI(active, voiceHttp(active))).also { uploads[of] = key to it }
    }

    suspend fun resetComposerUpload() {
        val old = uploads.values.toList()
        uploads.clear()
        old.forEach { it.second.reset() }
    }

    /** The app's one shared audio player, keyed on the **voice server** pairing identity (not Life's connector pairing). */
    val playback by lazy {
        PlaybackStore(
            backend = MediaPlayerBackend(context),
            routes = AndroidAudioRouteMonitor(context),
            quietWriter = { id, span, expectedPairing, source ->
                val active = pairing.pairing?.takeIf { voicePairingId(it) == expectedPairing } ?: return@PlaybackStore false
                QuietRangesAPI(active, voiceHttp(active)).put(id, span, source)
            },
            pairingId = { pairing.pairing?.let(::voicePairingId) },
            scope = scope,
            elapsedMs = SystemClock::elapsedRealtime,
            quietOutbox = quietOutbox,
        ).also {
            playbackOrNull = it
            registerReset { it.forget() }
        }
    }

    internal fun voicePairingId(voice: com.ericedouard.life.Pairing): String = voicePairingKey(voice)

    val pushToken by lazy {
        val manager = context.getSystemService(NotificationManager::class.java)
        PushToken(
            prefs, pairing, { manager.areNotificationsEnabled() && hasPlayServices(context) }, FirebaseToken,
            { computer, token -> PushToken.put(computer, token, voiceHttp(computer)) },
            onResult = { isOk ->
                reportProgress(
                    com.ericedouard.life.settings.phone.PhoneReport.pushEvent(
                        kind = "token",
                        outcome = if (isOk) "token_ok" else "token_failed",
                        phoneBuild = phoneBuild,
                    ),
                )
            },
        )
    }

    /** Whoever may push to this phone may have changed: a pairing, or whether he lets Life notify. */
    fun settlePushToken() {
        scope.launch(Dispatchers.IO) { if (pushToken.isDue()) PushTokenWorker.start(context) }
    }

    /** The app's, while it runs (`PushWake.showInFront`). */
    @Volatile var showInFront: (suspend () -> Boolean)? = null
    /** The app's, while it runs: opens Unlock's page and waits until he has left it, however he does. */
    @Volatile var showUnlock: (suspend () -> Unit)? = null
    /** The app's foreground push router, while it runs (`PushWake.onForegroundPush`). */
    @Volatile var onForegroundPush: (suspend (Push) -> Boolean)? = null
    /** The app's foreground chat notification router, while it runs. */
    @Volatile var onForegroundChat: (suspend (Push, ChatNotificationPayload) -> Boolean)? = null
    val pushWake by lazy {
        PushWake(
            standIns, cardNotices, { pushToken.isOfPairing() }, { showInFront?.invoke() == true },
            { api()?.let { tellNews(it).isSuccess } == true }, { NewsWorker.start(context) }, scope,
            readPush = { push -> api()?.let { tellPushedEntry(it, push) } == true },
            readAppointment = { push -> api()?.let { tellPushedAppointment(it, push) } == true },
            onForegroundPush = { push -> onForegroundPush?.invoke(push) == true },
            onHostMoving = { hostMove.markMoving() },
            readChatNotification = { push -> api()?.let { tellPushedChat(it, push) } == true },
            postChatStandIn = { push ->
                push.pushId?.let { chatNotices.postStandIn(it, push.level ?: PushLevel.ACTIVE) }
            },
            removeChatNotifications = { ids -> chatNotices.remove(ids) },
            onTimeout = { push ->
                reportProgress(
                    com.ericedouard.life.settings.phone.PhoneReport.pushEvent(
                        kind = push.kind.telemetryKind,
                        outcome = "timeout",
                        phoneBuild = phoneBuild,
                    ),
                )
            },
        )
    }

    /** Reads his thread and notifies what he was not told yet, whoever asks: a push, its later try, or the pendant's service every few minutes. */
    suspend fun tellNews(api: LifeAPI): Result<ThreadPage> {
        val asked = System.currentTimeMillis()
        val startedAtMs = SystemClock.elapsedRealtime()
        val result = attempt { api.readLifeConversation() }
        val elapsedMs = (SystemClock.elapsedRealtime() - startedAtMs).coerceAtLeast(0L)
        val outcome = when {
            result.isSuccess -> "ok"
            result.exceptionOrNull() is SocketTimeoutException ||
                result.exceptionOrNull() is TimeoutCancellationException -> "timeout"
            else -> "error"
        }
        reportProgress(
            com.ericedouard.life.settings.phone.PhoneReport.readLatency(
                surface = "ask_life",
                durationMs = elapsedMs,
                outcome = outcome,
                phoneBuild = phoneBuild,
            ),
        )
        return result.onSuccess { page ->
            fetchSounds(page)
            if (pairing.load()?.pairingId != api.pairingId) return@onSuccess
            presses.follow(page.entries)
            attempt { told.notify(api.pairingId, page) }
            attempt { cardsTold.notify(api.pairingId, page) }
            liveNotifications.syncEntries(api.pairingId, page.entries, asked)
            // What this read did not hold is over. One posted since may be about something newer.
            standIns.take { it.kind.isRead && it.postedAt < asked }
        }
    }

    /** Reads one pushed thread exchange (`#5207` `told_now`, `#5494` failure titles) and notifies it directly. */
    suspend fun tellPushedEntry(api: LifeAPI, push: Push): Boolean {
        val pushId = push.pushId ?: return false
        val page = attempt { api.readLifeConversation(pushId = pushId) }.getOrNull() ?: return false
        fetchSounds(page)
        if (pairing.load()?.pairingId != api.pairingId || page.entries.isEmpty()) return false
        val matched = page.matchedEntryId?.let { id -> page.entries.firstOrNull { it.id == id } } ?: page.entries.last()
        presses.follow(page.entries)
        liveNotifications.publish(LiveNotificationSnapshot.fromEntry(api.pairingId, matched.withPressAnswer(page.entries), System.currentTimeMillis()))
        return attempt { told.notifyPush(api.pairingId, push.kind.wire, page, alerts = push.level != PushLevel.PASSIVE) }.getOrDefault(false)
    }

    /** The sounds the notifications of `page` may play, here before they are posted: Android takes none afterwards. */
    private suspend fun fetchSounds(page: ThreadPage) =
        sounds.fetch(page.cards.map { it.card?.sound } + page.entries.flatMap { listOf(it.sound, it.reminder?.sound) })

    /** Reads a pushed calendar appointment (C114) and posts its rich notification with Calendar & Remove actions. */
    suspend fun tellPushedAppointment(api: LifeAPI, push: Push): Boolean {
        val pushId = push.pushId ?: return false
        val appointment = attempt { api.readAppointment(pushId = pushId) }.getOrNull() ?: return false
        if (pairing.load()?.pairingId != api.pairingId) return false
        standIns.postAppointment(push, appointment)
        return true
    }

    /** Reads a pushed incoming chat message (`read_chat_notification`) and routes to foreground toast or MessagingStyle shade. */
    suspend fun tellPushedChat(api: LifeAPI, push: Push): Boolean {
        val pushId = push.pushId ?: return false
        val payload = attempt { api.readChatNotification(pushId = pushId) }.getOrElse { error ->
            if (error is LifeError.Refused) {
                chatNotices.remove(setOf(pushId))
                return true
            }
            return false
        }
        sounds.fetch(listOf(payload.sound))
        if (pairing.load()?.pairingId != api.pairingId) return false
        if (onForegroundChat?.invoke(push, payload) == true) return true
        chatNotices.post(payload, level = push.level ?: PushLevel.ACTIVE)
        return true
    }

    /** Reply, Mark as read, Mute 1h, and Unmute actions from incoming chat notifications. */
    val chatNoticeActions by lazy {
        ChatNoticeActions(
            pairing = { pairing.load()?.pairingId },
            isLocked = { context.getSystemService(KeyguardManager::class.java).isDeviceLocked },
            notices = chatNotices,
            sendReply = { card -> answers.askAndSendTyped(card, isReachable = { network.isThere }) },
            markRead = { chatRef, newest ->
                val activeApi = api() ?: return@ChatNoticeActions false
                val markedInLife = attempt {
                    activeApi.changeChatMarks(
                        listOf(ReadTo(chatRef.description, newest?.description)),
                        "markedUnread",
                        JsonPrimitive(false),
                    )
                }.isSuccess
                if (markedInLife && newest != null) {
                    attempt { activeApi.sendReadReceipt(ReadReceipt(chatRef.description, newest.description)) }
                }
                markedInLife
            },
            setMutedUntil = { chatRef, until ->
                val activeApi = api() ?: return@ChatNoticeActions false
                attempt {
                    activeApi.changeChatMarks(
                        listOf(ReadTo(chatRef, null)),
                        "mutedUntil",
                        until?.let(::JsonPrimitive) ?: JsonNull,
                    )
                }.isSuccess
            },
            clock = chatNotices::clock,
        )
    }

    /** Stop through the open thread, which keeps it until Life confirms it; null while none is open. */
    var stopInThread: (suspend (askKey: String) -> Boolean)? = null

    /** Stop on a running ask (C113) and Remove on an added appointment (C114). */
    val threadActions by lazy {
        ThreadActions(
            pairing = { pairing.load()?.pairingId },
            isLocked = { context.getSystemService(KeyguardManager::class.java).isDeviceLocked },
            stopRun = { askKey ->
                val api = api() ?: return@ThreadActions false
                stopInThread?.invoke(askKey) ?: api.stopNotified(askRecords, askKey, java.time.Instant.now())
            },
            removeAppointment = { appointmentId ->
                val api = api() ?: return@ThreadActions false
                attempt { api.setAppointmentKept(appointmentId, isOn = false) }.isSuccess
            },
            dismiss = { tag ->
                if (tag == AndroidLiveNotificationSink.TAG) {
                    liveNotifications.dismissCurrent()
                } else {
                    notices.remove(tag)
                    standIns.take { it.pushId != null && tag.endsWith("/${it.pushId}") }
                }
            },
            failed = { tag, why ->
                if (tag == AndroidLiveNotificationSink.TAG) {
                    liveNotifications.showActionFailed(why)
                } else {
                    notices.actionFailed(tag, why)
                }
                android.util.Log.d("LifeThreadActions", why)
            },
        )
    }

    /** Android's prompt that it is him, over `MainActivity`. */
    val ownerPrompt = OwnerPrompt()

    /** His answers, for as long as the app lives. */
    val answers by lazy {
        Answers(
            call = { request, key, pairingId, onProgress -> LifeAPI(client, pairingId).answerRequestForOwner(request, key, onProgress) },
            records = AnswerStore(prefs),
            pairing = { pairing.load()?.pairingId },
            scope = scope,
            check = ownerPrompt,
            unlock = object : HostUnlock {
                override suspend fun unlock() = unlockHost()
                override val needsSetUp get() = unlockStore.needsSetUp
            },
            submitTyped = { card, pairingId -> LifeAPI(client, pairingId).submitTypedMessage(card) },
        )
    }

    /** His taps on a card's notification. */
    val cardTaps by lazy {
        CardTaps(
            answers, { pairing.load()?.pairingId }, { (api() ?: throw LifeError.NotPaired).readLifeConversation() }, cardNotices, cardNotices::clock,
            isLocked = { context.getSystemService(KeyguardManager::class.java).isDeviceLocked },
        )
    }

    /** Live Wear OS watch commands (C145 pause/resume & C148 non-sensitive card answers). */
    val watchCommands by lazy {
        WatchCommandHandler(
            pairing = { pairing.load()?.pairingId },
            pendant = object : WatchPendantControl {
                override val hasPendant get() = pendant.chosen.value != null
                override val kind get() = pendant.kind
                override val isSyncOn get() = pendant.isSyncOn
                override val isAllowed get() = SyncService.maySyncPendant(context)
                override val status get() = pendant.status
                override fun askRecording(toRecord: Boolean) {
                    pendant.recordingAsked.trySend(toRecord)
                }
            },
            answers = answers,
            readConversation = { (api() ?: throw LifeError.NotPaired).readLifeConversation() },
            clock = cardNotices::clock,
            onCardSettled = {
                val activeId = pairing.load()?.pairingId ?: return@WatchCommandHandler
                if (showsHiddenInLife()) return@WatchCommandHandler
                scope.launch(Dispatchers.IO) {
                    val page = attempt { (api() ?: throw LifeError.NotPaired).readLifeConversation() }.getOrNull() ?: return@launch
                    val hidden = showsHiddenInLife()
                    if (hidden) return@launch
                    val now = System.currentTimeMillis()
                    com.ericedouard.life.watch.WatchSnapshotBuilder.cardsOf(page, now, hidden)?.let { (readAt, count, items) ->
                        watchRelay.updateCards(activeId, readAt, count, items, hidden)
                    }
                }
            },
        )
    }

    /** The website logins he saved on this phone: his, whichever Life it is paired with. */
    val savedLogins by lazy {
        val lock = context.getSystemService(KeyguardManager::class.java)
        SavedLogins(prefs, KeystoreLoginKey(), { lock.isDeviceSecure }, scope) { reason, cipher -> ownerPrompt.check(reason, cipher) }
    }

    /** Optional device-authenticated retention of the Vault sync recovery key, scoped to pairing and vault. */
    internal val vaultKeyRetention by lazy {
        VaultKeyRetention(prefs, KeystoreRememberedVaultKey()) { reason, cipher -> ownerPrompt.check(reason, cipher) }
    }

    /** His sign-ins on cards, in memory alone. */
    val signIns by lazy {
        SiteSignIns({ LifeAPI(client, it) }, { pairing.load()?.pairingId }, scope, savedLogins) { SignInWorker.start(context) }
            .also { registerReset { it.forget() } }
    }

    /** Shared computer password store behind `BIOMETRIC_STRONG`, keyed by Mac link ID (C5 Admin & C3 Unlock). */
    val macPassword by lazy {
        MacPassword(
            prefs = prefs,
            key = KeystoreMacPasswordKey(),
            hasBiometry = { PhoneBiometry.current(context).available },
            authenticate = { reason -> ownerPrompt.check(reason) },
            authenticateBiometric = { reason, cipher -> ownerPrompt.checkBiometric(reason, cipher) },
        )
    }

    /** Computer unlock state machine sharing `macPassword` over the Mac link (C3). */
    val unlockStore by lazy {
        UnlockStore(
            passwords = macPassword,
            prefs = prefs,
            scope = scope,
            biometry = { PhoneBiometry.current(context) },
            stayAwake = { SignInWorker.start(context) },
        )
    }

    /** One try at unlocking his computer (from Settings > Computer or a card's `unlocksHost` option). A phone without the
     * computer's password asks for it first, and goes on once it is kept. */
    suspend fun unlockHost(): HostUnlock.Outcome {
        if (settingsModel.view == null) settingsModel.refresh()
        unlockStore.clearGate()
        if (api() != null && !answers.isOutOfReach.value && unlockStore.state(settingsModel.view).needsPassword) {
            showUnlock?.invoke()
            if (!unlockStore.hasPassword) return HostUnlock.Outcome.Cancelled
        }
        return unlockStore.run(
            api = api()?.asUnlockTransport(),
            isOutOfReach = answers.isOutOfReach.value,
            state = unlockStore.state(settingsModel.view),
            onUnlocked = { settingsModel.refresh() },
        ).also {
            // Something only the computer can allow first: its page shows it, wherever Unlock was tapped.
            if (unlockStore.gate != null) scope.launch { showUnlock?.invoke() }
        }
    }

    /** Cancels delivered card, chat, and thread answer notifications (used after hiding an item in Life, #5468). */
    fun clearDeliveredNotifications() {
        cardNotices.clear()
        chatNotices.clear()
        notices.clearAnswers()
    }

    /** Single ongoing live notification (C124–C131, A037), eager and cleared on unpair/re-pair. */
    val liveNotifications = LiveNotificationController(
        sink = AndroidLiveNotificationSink(context),
        scope = scope,
        dismissedStore = PrefsLiveDismissedStore(prefs),
    ).also { controller ->
        controller.onPairingChanged(pairing.load()?.pairingId)
    }.resetWith { clear() }

    /** Hardware-backed sealed backup recovery keys (survive unpairing so a dead computer's backup still opens). */
    val backupKeys by lazy { BackupKeys(prefs, KeystoreSeal("backup-key")) }

    // After `pushToken`, `ownerPrompt`, `macPassword` and `unlockStore`: it runs at once.
    init {
        scope.launch {
            var previous = pendant.chosen.value to pendant.syncOn.value
            combine(pendant.chosen, pendant.syncOn) { recorder, sync -> recorder to sync }
                .distinctUntilChanged().collect { (recorder, sync) ->
                    if (previous.first != recorder || (previous.second && !sync)) liveAudio.liveAudio.clear()
                    previous = recorder to sync
                    if (recorder != null && sync && settingsModel.view == null) settingsModel.refresh()
                }
        }
        // The process could have died between committing a button and scheduling its upload.
        scope.launch {
            kotlinx.coroutines.yield()
            val queue = pendant.presses
            if (queue.waiting.isNotEmpty() || currentVoicePairingId()?.let { queue.unmarked(it).isNotEmpty() } == true) {
                UploadWorker.start(context, now = false)
            }
            presses.flushPaused()
        }
        registerReset { scope.launch { reminderRinger.forget() } }
        registerReset { unlockStore.paired(pairedMacLink()) }
        syncVoicePairingId()
        if (Half.Life !in pairing.status.value.unread) unlockStore.paired(pairedMacLink())
        scope.launch {
            pairing.status.collect { status ->
                syncVoicePairingId()
                liveNotifications.onPairingChanged(pairing.load()?.pairingId)
                if (Half.Life !in status.unread) unlockStore.paired(pairedMacLink())
                settlePushToken()
            }
        }
    }

    /** Tap-only approvals for admin command cards (`POST /admin/run`), in memory alone. */
    val adminRuns by lazy {
        AdminRuns(
            life = { LifeAPI(client, it) },
            pairing = { pairing.load()?.let { cred -> cred.pairingId to cred.endpoint.macLink?.mac } },
            scope = scope,
            passwords = macPassword,
            stayAwake = { SignInWorker.start(context) },
            onRefused = { unlockStore.adminRefused() },
        ).also { registerReset { it.forget() } }
    }

    /** Process-wide dead proxy coordinator for sealed visuals & previews, with C2 site sign-in handoff hook. */
    val sealedProxy = SealedProxy(AndroidProxyBackend)

    /** Dedicated isolated WebView profile & crash-recovery eraser for C2 network sign-in pages. */
    val siteSignInProfile by lazy {
        SiteSignInProfile(File(context.filesDir, SiteSignInProfile.MARKER_FILE), AndroidSiteSignInProfileBackend)
    }

    /** Serializes T4 dead-proxy suspension with C2's isolated sign-in profile so the two never run together. */
    val siteSignInGate by lazy { SiteSignInGate(sealedProxy, siteSignInProfile) }

    init {
        scope.launch { siteSignInProfile.eraseIfMarked() }
        scope.launch(Dispatchers.IO) {
            val waiting = outbox.count
            if (waiting > 0) {
                pendant.change { it.copy(queued = waiting) }
                UploadWorker.start(context, now = false)
            }
        }
    }

    /** Persisted bounded LRU of visual resting heights (digests + integer dp heights only, zero HTML/PII). */
    val visualHeights by lazy { VisualHeightStore(File(context.cacheDir, VisualHeightStore.FILE_NAME)) }

    /** His asks to Life not answered yet, on disk like his answers. */
    val askRecords = AnswerStore(prefs)

    companion object {
        const val CLIPS_DIR = "clips"
        private const val HEARTBEAT_SCHEDULE_KEY = "heartbeatSchedule"
        private const val HELD_REPORTS_KEY = "heldDictationFailures"
        private const val HEALTH_FOREGROUND_COOLDOWN_MS = 5L * 60_000L
        @Volatile private var shared: Store? = null
        /** Optional test override so emulator pictures run the real composer with no microphone. */
        @Volatile var liveVoiceAudioOverride: LiveVoiceAudio? = null

        fun of(context: Context) = shared ?: synchronized(this) {
            shared ?: Store(context.applicationContext).also { shared = it }
        }
    }
}

/** Stable identity of a voice-server pairing (distinct from Life's connector pairing; changes on server, mac, or local queue). */
internal fun voicePairingKey(voice: com.ericedouard.life.Pairing): String =
    "${voice.server}|${voice.macLink?.mac.orEmpty()}|${voice.localId}"
