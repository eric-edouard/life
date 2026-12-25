package com.ericedouard.life

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.graphics.Bitmap
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.Party
import com.ericedouard.life.cards.CardTaps
import com.ericedouard.life.cards.CardsTold
import com.ericedouard.life.cards.OwnerPrompt
import com.ericedouard.life.cards.SystemCardNotices
import com.ericedouard.life.connection.PhoneNetwork
import com.ericedouard.life.connection.ReachStore
import com.ericedouard.life.connection.WebAddressProver
import com.ericedouard.life.connection.SystemComputerNotice
import com.ericedouard.life.thread.AskRequest
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.answers.answerRequestForOwner
import com.ericedouard.life.answers.submitTypedMessage
import com.ericedouard.life.update.hostUpdate
import com.ericedouard.life.thread.readLifeConversation
import com.ericedouard.life.thread.PhoneRinging
import com.ericedouard.life.thread.PhoneRings
import com.ericedouard.life.thread.ReminderAnswer
import com.ericedouard.life.thread.ReminderAnswered
import com.ericedouard.life.thread.answerReminderResult
import com.ericedouard.life.thread.askLife
import com.ericedouard.life.cards.setAppointmentKept
import com.ericedouard.life.thread.ringing
import com.ericedouard.life.dictation.ComposerUpload
import com.ericedouard.life.dictation.DictationAPI
import com.ericedouard.life.dictation.DictationCapture
import com.ericedouard.life.dictation.DictationRecoveryStore
import com.ericedouard.life.dictation.OggOpusWriter
import com.ericedouard.life.files.PhoneFiles
import com.ericedouard.life.health.HealthAPI
import com.ericedouard.life.health.HealthConnectReader
import com.ericedouard.life.health.HealthCursorStore
import com.ericedouard.life.health.HealthSync
import com.ericedouard.life.health.HealthSyncWorker
import com.ericedouard.life.heylife.HeyLifeAPI
import com.ericedouard.life.heylife.HeyLifeAudioWindow
import com.ericedouard.life.heylife.HeyLifeCheckMode
import com.ericedouard.life.heylife.HeyLifeCues
import com.ericedouard.life.heylife.HeyLifeLiveCoordinator
import com.ericedouard.life.heylife.HeyLifeSendOutcome
import com.ericedouard.life.heylife.HeyLifeSession
import com.ericedouard.life.heylife.HeyLifeThreadUpdate
import com.ericedouard.life.heylife.LiveOpusPacket
import com.ericedouard.life.heylife.QuietInterval
import com.ericedouard.life.heylife.hasExcessiveLossOrRestart
import com.ericedouard.life.heylife.isHeyLifeRangeQuiet
import com.ericedouard.life.thread.AskCode
import com.ericedouard.life.thread.AskResult
import com.ericedouard.life.thread.MainSessionLine
import com.ericedouard.life.home.HomeGlanceStore
import com.ericedouard.life.home.HomeWidget
import com.ericedouard.life.location.FixStore
import com.ericedouard.life.location.LocationSwitch
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.maclink.KeystoreSeal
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
import com.ericedouard.life.pendant.SystemPendantNotices
import com.ericedouard.life.pendant.UploadWorker
import com.ericedouard.life.push.AndroidLiveNotificationSink
import com.ericedouard.life.push.FirebaseToken
import com.ericedouard.life.push.LiveNotificationController
import com.ericedouard.life.push.NewsWorker
import com.ericedouard.life.push.PrefsLiveDismissedStore
import com.ericedouard.life.push.NotificationWordingStore
import com.ericedouard.life.push.PushToken
import com.ericedouard.life.push.PushTokenWorker
import com.ericedouard.life.push.PushWake
import com.ericedouard.life.push.SystemStandIns
import com.ericedouard.life.push.hasPlayServices
import com.ericedouard.life.push.tellNews
import com.ericedouard.life.settings.privacy.PairedApps
import com.ericedouard.life.settings.networks.ChatFiltersModel
import com.ericedouard.life.push.tellPushedAppointment
import com.ericedouard.life.push.tellPushedEntry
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
import com.ericedouard.life.settings.privacy.ProfileChanges
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.phone.AndroidDeviceSignals
import com.ericedouard.life.settings.phone.CRASH_OUTBOX_DIR
import com.ericedouard.life.settings.phone.CrashAndErrorReporter
import com.ericedouard.life.settings.phone.CrashOutbox
import com.ericedouard.life.settings.phone.DiagnosticConsent
import com.ericedouard.life.settings.phone.HeartbeatSchedule
import com.ericedouard.life.settings.phone.LatestTurnsAPI
import com.ericedouard.life.settings.phone.PhoneProgressReporter
import com.ericedouard.life.settings.phone.SettingsStore
import com.ericedouard.life.settings.phone.SleepChoices
import com.ericedouard.life.settings.phone.VoiceReportAPI
import com.ericedouard.life.settings.privacy.BackupKeys
import com.ericedouard.life.settings.ai.SpendingModel
import com.ericedouard.life.share.SharedInbox
import com.ericedouard.life.signin.AdminRuns
import com.ericedouard.life.signin.KeystoreLoginKey
import com.ericedouard.life.signin.KeystoreMacPasswordKey
import com.ericedouard.life.signin.MacPassword
import com.ericedouard.life.signin.PhoneBiometry
import com.ericedouard.life.signin.SavedLogins
import com.ericedouard.life.signin.SignInWorker
import com.ericedouard.life.signin.SiteSignIns
import com.ericedouard.life.thread.LocalRing
import com.ericedouard.life.thread.ReminderRinger
import com.ericedouard.life.thread.ReminderRingerStore
import com.ericedouard.life.thread.ReminderRingingAPI
import com.ericedouard.life.thread.Reply
import com.ericedouard.life.thread.ReplyStore
import com.ericedouard.life.thread.SystemThreadNotices
import com.ericedouard.life.thread.ThreadActions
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
import com.ericedouard.life.voice.MediaPlayerBackend
import com.ericedouard.life.voice.NamedVoices
import com.ericedouard.life.voice.OwnerVoiceAPI
import com.ericedouard.life.voice.PlaybackStore
import com.ericedouard.life.voice.PrefsSpeedPreference
import com.ericedouard.life.voice.QuietRangesAPI
import com.ericedouard.life.voice.RecordingPlayCoordinator
import com.ericedouard.life.voice.RecordingsAPI
import com.ericedouard.life.voice.VOICE_SAMPLE_DIR
import com.ericedouard.life.wake.HeyLifeDetector
import com.ericedouard.life.wake.WakeAudioPage
import com.ericedouard.life.wake.WakeModelAPI
import com.ericedouard.life.wake.WakeModelCache
import com.ericedouard.life.wake.WakeModelDownload
import android.media.MediaCodec
import android.media.MediaFormat
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.Instant
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.floatOrNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import androidx.core.content.edit
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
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
    /** Already-cached face bitmap lookup supplied by `App` while running (C165); never blocks. */
    @Volatile var faceBitmap: ((Party) -> Bitmap?)? = null
    val standIns = SystemStandIns(context, wording) { pairing.load() }.resetWith { clear() }
    private val cardNotices = SystemCardNotices(context, standIns, wording, faceBitmap = { faceBitmap?.invoke(it) }) { pairing.load() }.resetWith { clear() }
    private val notices = SystemThreadNotices(context, standIns, wording) { pairing.load() }.resetWith { clear() }
    private val computerNotice = SystemComputerNotice(context).resetWith { clear() }
    val fixes = FixStore(File(context.filesDir, "location-fixes"))
    val locationSwitch = LocationSwitch(prefs).resetWith { reset() }
    val healthStore = HealthCursorStore(prefs).resetWith {
        lastHealthSyncAttemptMs = 0L
        reset()
        HealthSyncWorker.cancel(context)
    }
    @Volatile private var lastHealthSyncAttemptMs: Long = 0L
    private val _healthGranted = MutableStateFlow<Set<String>>(emptySet())
    val healthGranted: StateFlow<Set<String>> = _healthGranted.asStateFlow()
    fun setHealthGranted(granted: Set<String>) {
        _healthGranted.value = granted
    }
    val healthSync by lazy {
        HealthSync(
            availability = { HealthConnectReader.availability(context) },
            grantedPermissions = { HealthConnectReader.grantedPermissions(context).also { _healthGranted.value = it } },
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
        val api = HealthAPI(active, macLink.client(active.macLink))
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

    val pairing = PairingStore(prefs, KeystoreSeal("pairing"), paired = {
        syncVoicePairingId()
        scope.launch(Dispatchers.IO) { clipAudioOrNull?.clearOthers(currentVoicePairingId()) }
        UploadWorker.start(context, now = true, hasPaired = true)
        if (healthStore.isEnabled.value) HealthSyncWorker.schedule(context)
        settlePushToken()
    }, moved = {
        syncVoicePairingId()
        fixes.clear()
        locationSwitch.reset()
        lastHealthSyncAttemptMs = 0L
        healthStore.reset()
        HealthSyncWorker.cancel(context)
        playbackOrNull?.forget()
        dictationRecovery.clearAll()
        scope.launch { resetComposerUpload() }
        clearClipCache()
        clearReports()
        runCatching { File(context.cacheDir, VOICE_SAMPLE_DIR).deleteRecursively() }
        namedVoices.clear()
        clearWakeDetector()
        clearHeyLife()
    }, left = ::left)
    val network = PhoneNetwork(context)
    val pendant = PendantStore(prefs)
    val omiUpdater = OmiUpdater(
        pendant,
        report = { report ->
            if (diagnosticConsent.isAnalyticsOn) {
                scope.launch { PhoneProgressReporter.send(api(), report, isSharingEnabled = true) }
            }
        },
    )
    val setup = SetupStore(prefs)
    val refusals = PermissionRefusals(prefs)
    val reach = ReachStore(prefs, pairing, computerNotice, pendant::isSyncOn)
    val webAddressProver by lazy { WebAddressProver(prefs, ::api, { pairing.load()?.pairingId }) }
    fun proveWebAddress() {
        scope.launch(Dispatchers.IO) { webAddressProver.prove() }
    }
    val pendantAlerts = PendantAlerts(prefs, SystemPendantNotices(context), { pendant.isSyncOn && pendant.recorder != null }, pendant::kind) { settings.phone.value }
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
    init {
        // An alert whose level he turned off goes at once, not at the next copy.
        scope.launch(Dispatchers.IO) { settings.phone.collect { pendantAlerts.levelsChanged() } }
        scope.launch(Dispatchers.Default) { PendantWidget.follow(context, this@Store) }
        scope.launch(Dispatchers.Default) {
            combine(pendant.status, pendant.chosen, pendant.syncOn) { status, chosen, isSyncOn ->
                PendantTileState.of(chosen != null, pendant.kind, status, isSyncOn)
            }.distinctUntilChanged().collect { PendantRecordingTile.requestUpdate(context) }
        }
        // Register eagerly so unpairing still pushes a `cleared = true` wipe even if `watchRelay` was never lazily touched.
        registerReset { watchRelay.clear() }
        scope.launch(Dispatchers.Default) {
            combine(pendant.status, pendant.chosen, pendant.syncOn, settings.phone) { status, chosen, isSyncOn, phone ->
                WatchRelay.recordingForContext(context, status, chosen != null, isSyncOn, phone)
            }.distinctUntilChanged().collect { watchRelay.updateRecording(it) }
        }
        scope.launch(Dispatchers.Default) {
            pendant.status.collect { status ->
                if (wakeDetectorOrNull != null || status.link.isUp) {
                    wakeDetector.setConnected(status.link.isUp)
                }
            }
        }
    }

    val settingsModel by lazy {
        SettingsModel(
            api = ::api,
            scope = scope,
            follow = { view ->
                settings.follow(view)
                val diagnosticsOn = view.setting("reporting.diagnostics")?.value?.isOn == true
                val analyticsOn = view.setting("reporting.analytics")?.value?.isOn == true
                diagnosticConsent.update(isDiagnosticsOn = diagnosticsOn, isAnalyticsOn = analyticsOn)
                pairing.load()?.let { wording.follow(view, it.endpoint.origin, it.endpoint.clientId) }
                if (diagnosticsOn || analyticsOn) scope.launch(Dispatchers.IO) { flushReports() }
                syncHeyLifeSettings(view)
            },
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
    val profileChanges by lazy { ProfileChanges(settingsModel, scope) }
    val pairedApps by lazy { PairedApps(settingsModel, scope) { pairing.load()?.endpoint?.clientId } }

    private val macLink by lazy { AppMacLink.of(context) }
    private val client by lazy { MCPClient(pairing, macLink::client) }

    /** Self-ringing reminder engine (T3a). Uses credential-encrypted `prefs` only, never device-protected storage. */
    private val ringScheduler by lazy { SystemRingAlarmScheduler(context) }
    val reminderRinger: ReminderRinger by lazy {
        ReminderRinger(
            api = object : ReminderRingingAPI {
                override suspend fun ringing(request: PhoneRinging): PhoneRings =
                    (api() ?: throw LifeError.NotPaired).ringing(request)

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

    /** Persisted `reporting.diagnostics` / `reporting.analytics` consent boundary for O3 reporting. */
    val diagnosticConsent by lazy { DiagnosticConsent(prefs, crashOutbox) }

    private val reportJson = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    private fun clearReports() {
        diagnosticConsent.clear()
        prefs.edit { remove(HEARTBEAT_SCHEDULE_KEY) }
    }

    /** Voice-server reporting API under the active voice pairing; null when unpaired. */
    fun voiceReports(): VoiceReportAPI? = pairing.pairing?.let { VoiceReportAPI(it, macLink.client(it.macLink)) }

    /** Collects post-consent historical exits and flushes pending reports gated on current consent. */
    suspend fun flushReports() = withContext(Dispatchers.IO) {
        val reportsApi = voiceReports() ?: return@withContext
        val diagOn = diagnosticConsent.isDiagnosticsOn
        val analyticsOn = diagnosticConsent.isAnalyticsOn
        val sinceMs = diagnosticConsent.diagnosticsSinceMs
        if (diagOn && sinceMs > 0L) {
            val newest = CrashAndErrorReporter.collectHistoricalExits(
                context = context,
                outbox = crashOutbox,
                lastSeenTimestampMs = diagnosticConsent.lastExitTimestampMs,
                isAllowed = true,
                consentSinceMs = sinceMs,
            )
            if (newest > diagnosticConsent.lastExitTimestampMs) {
                diagnosticConsent.lastExitTimestampMs = newest
            }
        }
        CrashAndErrorReporter.flush(
            outbox = crashOutbox,
            isDiagnosticsAllowed = diagOn,
            isEventsAllowed = analyticsOn,
            diagnosticsConsentSinceMs = sinceMs,
        ) { path, bodyJson -> reportsApi.postRaw(path, bodyJson) }
    }

    /** Sends a capture-health heartbeat when due (every 6 h, zone change, or notable link/storage/write transitions). */
    suspend fun maybeSendHeartbeat() = withContext(Dispatchers.IO) {
        val reportsApi = voiceReports() ?: return@withContext
        val nowMs = System.currentTimeMillis()
        val zoneId = ZoneId.systemDefault().id
        val status = pendant.status.value
        val freeBytes = runCatching { context.filesDir.usableSpace }.getOrNull()
        val current = prefs.getString(HEARTBEAT_SCHEDULE_KEY, null)
            ?.let { runCatching { reportJson.decodeFromString<HeartbeatSchedule>(it) }.getOrNull() }
            ?: HeartbeatSchedule()
        val recState = if (status.link.isUp) "recording" else "unknown"
        val decision = current.evaluate(
            connected = status.link.isUp || status.link == PendantLink.Resting,
            recordingState = recState,
            writeFailure = status.failure == CopyFailure.CantSave,
            storageLow = (freeBytes ?: Long.MAX_VALUE) < HeartbeatSchedule.PHONE_LOW_BYTES,
            nowMillis = nowMs,
            zoneId = zoneId,
        ) ?: return@withContext
        val upload = AndroidDeviceSignals.buildHeartbeat(
            reason = decision.reason,
            status = status,
            phone = AndroidDeviceSignals.phoneOf(context, freeBytes),
            focus = AndroidDeviceSignals.focusOf(context),
            onCall = AndroidDeviceSignals.onCallOf(context),
            nowMillis = nowMs,
            zoneId = zoneId,
        )
        val code = reportsApi.postHeartbeat(upload)
        if (code in 200..299) {
            prefs.edit { putString(HEARTBEAT_SCHEDULE_KEY, reportJson.encodeToString(decision.next)) }
        }
    }

    /** A pairing with Life ended, the app open or not: its notifications, its sign-ins, its kept pages and what he put away go. */
    private fun left() {
        onReset.forEach { it() }
        com.ericedouard.life.messaging.clearCopiedPhotos(context.cacheDir)
        dictationRecovery.clearAll()
        scope.launch { resetComposerUpload() }
        clearClipCache()
        clearReports()
        runCatching { File(context.cacheDir, VOICE_SAMPLE_DIR).deleteRecursively() }
        namedVoices.clear()
        clearWakeDetector()
        clearHeyLife()
    }

    internal fun clearHeyLife() {
        synchronized(liveOpusPackets) { liveOpusPackets.clear() }
        releaseOpusDecoder()
        scope.launch(Dispatchers.Main.immediate) {
            heyLifeOrNull?.onPairingChanged(currentVoicePairingId())
        }
    }

    private fun syncHeyLifeSettings(view: com.ericedouard.life.settings.SettingsView) {
        val enabled = (view.setting(SettingsMap.HEY_LIFE)?.let(settingsModel::shown) as? JsonPrimitive)?.booleanOrNull == true
        val threshold = (view.setting("voice.heyLifeThreshold")?.let(settingsModel::shown) as? JsonPrimitive)?.floatOrNull
        val checkRaw = (view.setting(SettingsMap.HEY_LIFE_CHECK)?.let(settingsModel::shown) as? JsonPrimitive)?.contentOrNull
        val mode = HeyLifeCheckMode.of(checkRaw)
        heyLifeCheckMode = mode
        heyLifeOrNull?.session?.checkMode = mode
        scope.launch(Dispatchers.IO) { wakeDetector.setEnabled(enabled, threshold) }
    }

    internal fun clearWakeDetector() {
        val detector = wakeDetectorOrNull
        if (detector != null) {
            detector.fenceForPairingChange()
            scope.launch(Dispatchers.IO) { detector.wipePendingForPairingChange() }
        } else {
            WakeModelCache(File(context.noBackupFilesDir, "wake-model")).clear()
        }
    }

    /** Mac link ID of the currently paired computer; null when unpaired or paired without a Mac link. */
    fun pairedMacLink(): String? = pairing.load()?.endpoint?.macLink?.mac

    /** Life's connector under the pairing held now; null when not paired. */
    fun api(): LifeAPI? = pairing.load()?.let { LifeAPI(client, it.pairingId) }

    /** The update of Life on his computer; `phoneOffer`: this app's own later version. */
    fun hostUpdates(phoneOffer: () -> String?) =
        HostUpdates(prefs, { pairing.load()?.pairingId }, phoneOffer) { pairingId, answer -> LifeAPI(client, pairingId).hostUpdate(answer) }

    /** What his computer knows of his voice, under the pairing held now; null when not paired with its voice server. */
    fun ownerVoice(): OwnerVoiceAPI? = pairing.pairing?.let { OwnerVoiceAPI(it, macLink.client(it.macLink)) }

    /** Latest transcribed passages (`GET /turns/latest`), under the pairing held now. */
    fun latestTurns(): LatestTurnsAPI? = pairing.pairing?.let { LatestTurnsAPI(it, macLink.client(it.macLink)) }

    /** Latest turns API bound to `expectedPairingId`; null when unpaired or re-paired to a different voice server. */
    fun latestTurnsFor(expectedPairingId: String?): LatestTurnsAPI? =
        expectedPairingId?.let { expected ->
            pairing.pairing?.takeIf { voicePairingId(it) == expected }?.let { LatestTurnsAPI(it, macLink.client(it.macLink)) }
        }

    /** Cited recording lookups (`/turns/clip`, `/conversations/{id}`, `/transcripts/{id}/audio`), under the active voice pairing. */
    fun recordings(): RecordingsAPI? = pairing.pairing?.let { RecordingsAPI(it, macLink.client(it.macLink)) }

    /** Recordings API bound to `expectedPairingId`; null when unpaired or re-paired to a different voice server. */
    fun recordingsFor(expectedPairingId: String): RecordingsAPI? =
        pairing.pairing?.takeIf { voicePairingId(it) == expectedPairingId }?.let { RecordingsAPI(it, macLink.client(it.macLink)) }

    /** Voice API bound to `expectedPairingId`; null when unpaired or re-paired to a different voice server. */
    fun ownerVoiceFor(expectedPairingId: String): OwnerVoiceAPI? =
        pairing.pairing?.takeIf { voicePairingId(it) == expectedPairingId }?.let { OwnerVoiceAPI(it, macLink.client(it.macLink)) }

    /** Live identity of the **voice server** pairing (distinct from Life's connector pairing); null when unpaired. */
    internal fun currentVoicePairingId(): String? = pairing.pairing?.let(::voicePairingId)

    private fun syncVoicePairingId() {
        _voicePairingId.value = currentVoicePairingId()
    }

    @Volatile private var playbackOrNull: PlaybackStore? = null
    @Volatile private var clipAudioOrNull: ClipAudio? = null

    /** Pairing-isolated cache of voice-server clip files (`cacheDir/clips/<hash(voicePairingId)>/<job>.ogg`). */
    val clipAudio by lazy {
        ClipAudio(
            folder = File(context.cacheDir, CLIPS_DIR),
            pairingIdOf = ::voicePairingId,
            activePairing = { pairing.pairing },
            fetchAudio = { target, job -> RecordingsAPI(target, macLink.client(target.macLink)).jobAudio(job) },
        ).also { clipAudioOrNull = it }
    }

    internal fun clearClipCache() {
        clipAudioOrNull?.clear() ?: runCatching { File(context.cacheDir, CLIPS_DIR).deleteRecursively() }
    }

    /** One shared clip-download & rapid-tap coordinator for `ReadAlong`, `VoicesList`, and `MatterEvidenceRow`. */
    val recordingPlay by lazy {
        RecordingPlayCoordinator(playback, clipAudio, ::currentVoicePairingId)
    }

    /** Voices answered during this session ("Named just now"), cleared automatically on re-pairing or sign-out. */
    val namedVoices = NamedVoices().resetWith { clear() }

    /** Persisted local quiet-range outbox (`quiet-ranges-outbox.json`, excluded by `no_backup.xml`). */
    val quietOutbox by lazy { FileQuietRangeOutbox(File(context.filesDir, FileQuietRangeOutbox.FILE_NAME)) }

    @Volatile private var wakeDetectorOrNull: HeyLifeDetector? = null
    @Volatile private var heyLifeOrNull: HeyLifeLiveCoordinator? = null
    @Volatile private var heyLifeCheckMode: HeyLifeCheckMode = HeyLifeCheckMode.WAKE
    /** Updated synchronously by `Shell` so eyes-free cues suppress tones only when the Thread is truly visible. */
    @Volatile var isThreadVisible: Boolean = false
    private val liveOpusPackets = ArrayDeque<LiveOpusPacket>()
    private val opusDecoderLock = Any()
    private var opusDecoder: MediaCodec? = null
    private var opusDecoderSampleRate: Int = 16_000
    private val heyLifeCues by lazy {
        HeyLifeCues(context, scope, hapticsEnabled = { settings.phone.value.isHapticsOn != false })
    }

    /** Reconciles thread entries carrying `wakeStart` back into an active Hey Life ask (pendant batch fallback). */
    fun syncHeyLifeEntries(entries: List<HeyLifeThreadUpdate>, activePairingId: String?) {
        val coord = heyLifeOrNull ?: return
        scope.launch(Dispatchers.Main.immediate) { coord.onThreadEntries(entries, activePairingId) }
    }

    /** Live "Hey Life" coordinator wired to the pendant wake detector, silence clock, live words, cues, and Thread UI. */
    val heyLife: HeyLifeLiveCoordinator by lazy {
        HeyLifeLiveCoordinator(
            scope = scope,
            session = HeyLifeSession(checkMode = heyLifeCheckMode),
            pairingId = ::currentVoicePairingId,
            isQuiet = { startMs, endMs ->
                val activePairing = currentVoicePairingId()
                val outboxEntries = runCatching { quietOutbox.all() }.getOrDefault(emptyList()).map {
                    QuietInterval(it.pairingId, it.startMs, it.endMs)
                }
                isHeyLifeRangeQuiet(
                    startMs = startMs,
                    endMs = endMs,
                    isPlaybackHeard = playbackOrNull?.isHeardByPendant == true,
                    isDictating = dictationCapture.isRecording,
                    outboxIntervals = outboxEntries,
                    pairingId = activePairing,
                )
            },
            isQuietNow = { playbackOrNull?.isHeardByPendant == true || dictationCapture.isRecording },
            isDictating = { dictationCapture.isRecording },
            isOnMainScreen = { isThreadVisible },
            audioWindow = { startAfterMs, throughMs ->
                kotlinx.coroutines.withContext(Dispatchers.Default) {
                    encodeHeyLifeWindow(startAfterMs, throughMs)
                }
            },
            fetchWords = { window ->
                val active = pairing.pairing ?: return@HeyLifeLiveCoordinator null
                HeyLifeAPI(active, macLink.client(active.macLink)).words(
                    window.ogg,
                    Instant.ofEpochMilli(window.fromMs),
                    Instant.ofEpochMilli(window.toMs),
                    isContinuation = window.isContinuation,
                )
            },
            fetchRequestEnd = { lines ->
                val activeApi = api() ?: return@HeyLifeLiveCoordinator null
                HeyLifeAPI.readRequestEnd(activeApi, lines)
            },
            fetchVerified = { window ->
                val active = pairing.pairing ?: throw com.ericedouard.life.heylife.HeyLifeServerError(503, "held", "Unpaired")
                HeyLifeAPI(active, macLink.client(active.macLink)).verifiedWords(
                    window.ogg,
                    Instant.ofEpochMilli(window.fromMs),
                    Instant.ofEpochMilli(window.toMs),
                    isContinuation = window.isContinuation,
                )
            },
            sendVerified = { send, onProgress ->
                val activeApi = api() ?: return@HeyLifeLiveCoordinator HeyLifeSendOutcome.Held("Waiting for a connection")
                val answerKey = java.util.UUID.nameUUIDFromBytes(
                    "hey-life-ask:${send.askId}:${send.speechStartMs}".toByteArray(Charsets.UTF_8),
                ).toString()
                var currentEntry: Int? = null
                val raw = try {
                    activeApi.askLife(
                        AskRequest(
                            words = send.text,
                            wroteAt = Instant.ofEpochMilli(send.wroteAtMs),
                            wakeStart = Instant.ofEpochMilli(send.wakeStartMs),
                            speechStart = Instant.ofEpochMilli(send.speechStartMs),
                            closed = if (send.isClosed) true else null,
                            isPartlyUnconfirmed = if (send.isPartlyUnconfirmed) true else null,
                        ),
                        answerKey = answerKey,
                        onLine = { line ->
                            when (line) {
                                is MainSessionLine.Thinking -> {
                                    line.entry?.let {
                                        currentEntry = it
                                        scope.launch(Dispatchers.Main.immediate) { onProgress(HeyLifeSendOutcome.Answering(it)) }
                                    }
                                }
                                is MainSessionLine.Step -> {
                                    currentEntry?.let { entry ->
                                        val step = listOf(line.verb, line.what).filter { it.isNotBlank() }.joinToString(" ")
                                        scope.launch(Dispatchers.Main.immediate) { onProgress(HeyLifeSendOutcome.Answering(entry, step.ifEmpty { null })) }
                                    }
                                }
                                else -> Unit
                            }
                        },
                    )
                } catch (e: LifeError) {
                    return@HeyLifeLiveCoordinator HeyLifeSendOutcome.Held(e.message ?: "Waiting for a connection")
                }
                when (val result = AskResult.parse(raw)) {
                    is AskResult.Reply -> HeyLifeSendOutcome.Answered(result.entry, result.text.lineSequence().firstOrNull()?.take(120))
                    is AskResult.Error -> if (result.entry != null) {
                        HeyLifeSendOutcome.EntryEnded(result.entry, result.what, canContinue = result.code == AskCode.INTERRUPTED)
                    } else {
                        HeyLifeSendOutcome.Held(result.what)
                    }
                    AskResult.Working -> HeyLifeSendOutcome.Accepted
                }
            },
            cancelTurn = { wakeStartMs, wroteAtMs ->
                val activeApi = api() ?: return@HeyLifeLiveCoordinator
                attempt {
                    activeApi.askLife(
                        AskRequest(
                            stop = true,
                            wakeStart = Instant.ofEpochMilli(wakeStartMs),
                            wroteAt = Instant.ofEpochMilli(wroteAtMs),
                        ),
                    )
                }
            },
            stopTurn = { _, wakeStartMs ->
                val activeApi = api() ?: return@HeyLifeLiveCoordinator (false to "Not paired.")
                val raw = attempt {
                    activeApi.askLife(AskRequest(stop = true, wakeStart = Instant.ofEpochMilli(wakeStartMs)))
                }.getOrNull() ?: return@HeyLifeLiveCoordinator (false to "Couldn’t stop right now.")
                val obj = runCatching { LifeAPI.json.decodeFromString<kotlinx.serialization.json.JsonObject>(raw) }.getOrNull()
                val done = (obj?.get("done") as? JsonPrimitive)?.booleanOrNull == true
                val why = (obj?.get("why") as? JsonPrimitive)?.contentOrNull
                done to if (done) null else (why ?: "Couldn’t stop right now.")
            },
            emitCue = heyLifeCues::play,
        ).also { heyLifeOrNull = it }
    }

    /** On-device Hey Life wake-word detector (CPU-only ONNX Runtime, model from `GET /wake-model`, no backup). */
    val wakeDetector: HeyLifeDetector by lazy {
        HeyLifeDetector(
            cache = WakeModelCache(File(context.noBackupFilesDir, "wake-model")),
            download = { etag ->
                val active = pairing.pairing ?: return@HeyLifeDetector WakeModelDownload.NotFound
                WakeModelAPI(active, macLink.client(active.macLink)).download(etag)
            },
            isQuiet = { range, _ ->
                val activePairing = currentVoicePairingId()
                val outboxEntries = runCatching { quietOutbox.all() }.getOrDefault(emptyList()).map {
                    QuietInterval(it.pairingId, it.startMs, it.endMs)
                }
                isHeyLifeRangeQuiet(
                    startMs = range.startMillis,
                    endMs = range.endMillis,
                    isPlaybackHeard = playbackOrNull?.isHeardByPendant == true,
                    isDictating = dictationCapture.isRecording,
                    outboxIntervals = outboxEntries,
                    pairingId = activePairing,
                )
            },
            onWakeCandidate = { startMs, endMs, _ ->
                scope.launch(Dispatchers.Main.immediate) { heyLife.onWake(startMs, endMs) }
            },
        ).also { wakeDetectorOrNull = it }
    }

    /** Non-blocking hook for live Limitless pages: caches recent Opus packets, runs wake detection, and drives speech end. */
    internal fun onLivePendantPage(page: LimitlessPage) {
        val chunks = page.audioChunks()
        if (chunks.isEmpty()) return
        if (currentVoicePairingId() == null) return
        val now = System.currentTimeMillis()
        val pageOpenedAt = page.openedAt
        val pageUptime = page.uptime
        val allPackets = ArrayList<ByteArray>()
        synchronized(liveOpusPackets) {
            for (chunk in chunks) {
                var packetMs = chunk.startMs
                val chunkOffset = if (pageOpenedAt != null) maxOf(chunk.startMs - pageOpenedAt, 0L) else 0L
                var packetUptime = pageUptime?.let { it + chunkOffset }
                for (packet in chunk.opusPackets) {
                    liveOpusPackets.addLast(LiveOpusPacket(packetMs, page.boot, page.index, packetUptime, packet))
                    allPackets += packet
                    packetMs += LIVE_PACKET_MS
                    packetUptime = packetUptime?.plus(LIVE_PACKET_MS)
                }
            }
            trimLivePacketsLocked(now)
        }
        dispatchLiveAudio(pageIndex = page.index, startMs = chunks.first().startMs, packets = allPackets, now = now)
    }

    /** Non-blocking hook for live Omi audio batches (`OmiLiveSession`, C24/C25): feeds Hey Life without blocking BLE or disk. */
    internal fun onLiveOmiAudio(batch: OmiLiveAudioBatch) {
        if (batch.packets.isEmpty()) return
        if (currentVoicePairingId() == null) return
        val now = batch.receivedAtMillis
        synchronized(liveOpusPackets) {
            var packetMs = batch.startMillis
            for (packet in batch.packets) {
                liveOpusPackets.addLast(LiveOpusPacket(packetMs, boot = 0L, pageIndex = batch.pageIndex, uptimeMs = null, data = packet))
                packetMs += LIVE_PACKET_MS
            }
            trimLivePacketsLocked(now)
        }
        dispatchLiveAudio(pageIndex = batch.pageIndex, startMs = batch.startMillis, packets = batch.packets, now = now)
    }

    private fun trimLivePacketsLocked(now: Long) {
        val cutoff = now - LIVE_BUFFER_MAX_MS
        while (liveOpusPackets.isNotEmpty() && liveOpusPackets.first().startMs < cutoff) {
            liveOpusPackets.removeFirst()
        }
        while (liveOpusPackets.size > LIVE_MAX_PACKETS) {
            liveOpusPackets.removeFirst()
        }
    }

    private fun dispatchLiveAudio(pageIndex: Long, startMs: Long, packets: List<ByteArray>, now: Long) {
        val activePairing = currentVoicePairingId() ?: return
        val activeAsk = heyLifeOrNull?.state?.value
        val needsWake = wakeDetectorOrNull?.tryBeginPage() == true
        val needsSpeech = activeAsk != null && !activeAsk.isFinal
        if (!needsWake && !needsSpeech) return
        scope.launch(Dispatchers.Default) {
            val pcm = decodeOpusToPcm(packets) ?: ShortArray(0)
            if (needsWake) {
                wakeDetector.processAccepted(
                    WakeAudioPage(
                        pageIndex = pageIndex,
                        deviceTimeMillis = startMs,
                        packetCount = packets.size,
                        receivedAtMillis = now,
                        pcm = pcm,
                    ),
                )
            }
            if (pcm.isNotEmpty() && currentVoicePairingId() == activePairing) {
                val durationMs = pcm.size * 1000L / 16_000L
                val outboxEntries = runCatching { quietOutbox.all() }.getOrDefault(emptyList()).map {
                    QuietInterval(it.pairingId, it.startMs, it.endMs)
                }
                val quiet = isHeyLifeRangeQuiet(
                    startMs = startMs,
                    endMs = startMs + durationMs,
                    isPlaybackHeard = playbackOrNull?.isHeardByPendant == true,
                    isDictating = dictationCapture.isRecording,
                    outboxIntervals = outboxEntries,
                    pairingId = activePairing,
                )
                if (!quiet) {
                    val isVoice = pcmRms(pcm) >= LIVE_VOICE_RMS
                    scope.launch(Dispatchers.Main.immediate) {
                        heyLifeOrNull?.onSpeechFrame(startMs, isVoice, durationMs)
                    }
                }
            }
        }
    }

    private fun encodeHeyLifeWindow(startAfterMs: Long?, throughMs: Long?): HeyLifeAudioWindow? {
        val ask = heyLifeOrNull?.state?.value ?: return null
        val startCutoff = startAfterMs ?: (ask.wakeStartMs - WAKE_PREROLL_MS).coerceAtLeast(0L)
        val snapshot = synchronized(liveOpusPackets) {
            liveOpusPackets.filter { pkt ->
                pkt.startMs >= startCutoff && (throughMs == null || pkt.startMs <= throughMs)
            }
        }
        if (snapshot.isEmpty() || hasExcessiveLossOrRestart(snapshot, packetMs = LIVE_PACKET_MS)) return null
        val ogg = runCatching {
            val writer = OggOpusWriter(sampleRate = 16_000, channels = 1)
            snapshot.forEachIndexed { idx, pkt ->
                writer.writePacket(pkt.data, samples48k = OggOpusWriter.packetSamples48k(pkt.data), isLast = idx == snapshot.lastIndex)
            }
            writer.finish()
        }.getOrNull() ?: return null
        return HeyLifeAudioWindow(
            ogg = ogg,
            fromMs = snapshot.first().startMs,
            toMs = snapshot.last().startMs + LIVE_PACKET_MS,
            isContinuation = ask.isContinuation,
        )
    }

    private fun releaseOpusDecoder() = synchronized(opusDecoderLock) {
        opusDecoder?.let {
            runCatching { it.stop() }
            runCatching { it.release() }
        }
        opusDecoder = null
        opusDecoderSampleRate = 16_000
    }

    private fun ensureOpusDecoder(): MediaCodec {
        opusDecoder?.let { existing ->
            if (runCatching { existing.flush() }.isSuccess) return existing
            runCatching { existing.stop() }
            runCatching { existing.release() }
            opusDecoder = null
            opusDecoderSampleRate = 16_000
        }
        val codec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
        val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, 16_000, 1).apply {
            val opusHead = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN).apply {
                put("OpusHead".encodeToByteArray())
                put(1); put(1); putShort(0); putInt(16_000); putShort(0); put(0)
            }.array()
            val zeroNs = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putLong(0L).array()
            setByteBuffer("csd-0", ByteBuffer.wrap(opusHead))
            setByteBuffer("csd-1", ByteBuffer.wrap(zeroNs))
            setByteBuffer("csd-2", ByteBuffer.wrap(zeroNs))
        }
        codec.configure(format, null, null, 0)
        codec.start()
        opusDecoder = codec
        opusDecoderSampleRate = runCatching { codec.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) }.getOrDefault(16_000)
        return codec
    }

    private fun decodeOpusToPcm(packets: List<ByteArray>): ShortArray? {
        if (packets.isEmpty()) return null
        return synchronized(opusDecoderLock) {
            runCatching {
                val codec = ensureOpusDecoder()
                val info = MediaCodec.BufferInfo()
                val out = java.io.ByteArrayOutputStream()
                var outRate = runCatching { codec.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) }.getOrDefault(opusDecoderSampleRate)
                var sent = 0
                var eosSent = false
                var spins = 0
                val maxSpins = packets.size * 4 + 100
                while (spins++ < maxSpins) {
                    if (!eosSent) {
                        val inIdx = codec.dequeueInputBuffer(5_000L)
                        if (inIdx >= 0) {
                            val buf = codec.getInputBuffer(inIdx)
                            if (sent < packets.size && buf != null) {
                                val pkt = packets[sent++]
                                buf.clear()
                                buf.put(pkt)
                                codec.queueInputBuffer(inIdx, 0, pkt.size, sent * 20_000L, 0)
                            } else {
                                codec.queueInputBuffer(inIdx, 0, 0, sent * 20_000L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                eosSent = true
                            }
                        }
                    }
                    val outIdx = codec.dequeueOutputBuffer(info, 5_000L)
                    if (outIdx >= 0) {
                        val buf = codec.getOutputBuffer(outIdx)
                        if (buf != null && info.size > 0) {
                            buf.position(info.offset)
                            buf.limit(info.offset + info.size)
                            val bytes = ByteArray(info.size)
                            buf.get(bytes)
                            out.write(bytes)
                        }
                        codec.releaseOutputBuffer(outIdx, false)
                        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
                    } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        outRate = runCatching { codec.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) }.getOrDefault(opusDecoderSampleRate)
                        opusDecoderSampleRate = outRate
                    } else if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER && eosSent) {
                        if (spins > packets.size + 40) break
                    }
                }
                val raw = out.toByteArray()
                val shorts = ShortArray(raw.size / 2)
                ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(shorts)
                downsampleTo16k(shorts, outRate)
            }.onFailure {
                opusDecoder?.let { c ->
                    runCatching { c.stop() }
                    runCatching { c.release() }
                }
                opusDecoder = null
                opusDecoderSampleRate = 16_000
            }.getOrNull()
        }
    }

    /** Android's `c2.android.opus.decoder` outputs 48 kHz regardless of 16 kHz `OpusHead`; average down to 16 kHz. */
    private fun downsampleTo16k(pcm: ShortArray, sampleRate: Int): ShortArray {
        if (sampleRate <= 16_000 || sampleRate % 16_000 != 0) return pcm
        val factor = sampleRate / 16_000
        val outLen = pcm.size / factor
        return ShortArray(outLen) { i ->
            var sum = 0
            val base = i * factor
            for (k in 0 until factor) sum += pcm[base + k].toInt()
            (sum / factor).toShort()
        }
    }

    private fun pcmRms(pcm: ShortArray): Double {
        if (pcm.isEmpty()) return 0.0
        var sum = 0.0
        for (sample in pcm) {
            val v = sample / 32768.0
            sum += v * v
        }
        return kotlin.math.sqrt(sum / pcm.size)
    }

    /** Crash-safe dictation PCM recovery journal (`no_backup.xml` excluded), wiped on unpair. */
    val dictationRecovery by lazy { DictationRecoveryStore(File(context.filesDir, "dictation-recovery")) }

    /** Captures 16 kHz mono Int16 PCM once, reserves a dictation quiet range, and encodes to Ogg Opus. */
    val dictationCapture by lazy {
        DictationCapture(context, dictationRecovery, quietOutbox, ::currentVoicePairingId, scope = scope)
    }

    @Volatile private var uploaderPair: Pair<String, ComposerUpload>? = null

    /** Incremental `POST /dictation/composer` uploader bound to the current voice pairing. */
    fun composerUpload(): ComposerUpload? {
        val active = pairing.pairing ?: return null
        val key = voicePairingId(active)
        uploaderPair?.takeIf { it.first == key }?.let { return it.second }
        return ComposerUpload(DictationAPI(active, macLink.client(active.macLink))).also {
            uploaderPair = key to it
        }
    }

    suspend fun resetComposerUpload() {
        val old = uploaderPair?.second
        uploaderPair = null
        old?.reset()
    }

    /** The app's one shared audio player, keyed on the **voice server** pairing identity (not Life's connector pairing). */
    val playback by lazy {
        PlaybackStore(
            backend = MediaPlayerBackend(context),
            routes = AndroidAudioRouteMonitor(context),
            quietWriter = { id, span, expectedPairing, source ->
                val active = pairing.pairing?.takeIf { voicePairingId(it) == expectedPairing } ?: return@PlaybackStore false
                QuietRangesAPI(active, macLink.client(active.macLink)).putForOutbox(id, span, source)
            },
            pairingId = { pairing.pairing?.let(::voicePairingId) },
            scope = scope,
            speeds = PrefsSpeedPreference(prefs),
            quietOutbox = quietOutbox,
        ).also {
            playbackOrNull = it
            registerReset { it.forget() }
        }
    }

    internal fun voicePairingId(voice: com.ericedouard.life.Pairing): String = voicePairingKey(voice)

    val pushToken by lazy {
        val manager = context.getSystemService(NotificationManager::class.java)
        PushToken(prefs, pairing, { manager.areNotificationsEnabled() && hasPlayServices(context) }, FirebaseToken, { computer, token -> PushToken.put(computer, token, macLink.client(computer.macLink)) })
    }

    /** Whoever may push to this phone may have changed: a pairing, or whether he lets Life notify. */
    fun settlePushToken() {
        scope.launch(Dispatchers.IO) { if (pushToken.isDue()) PushTokenWorker.start(context) }
    }

    /** The app's, while it runs (`PushWake.showInFront`). */
    @Volatile var showInFront: (suspend () -> Boolean)? = null
    val pushWake by lazy {
        PushWake(
            standIns, cardNotices, { pushToken.isOfPairing() }, { showInFront?.invoke() == true },
            { api()?.let { tellNews(it).isSuccess } == true }, { NewsWorker.start(context) }, scope,
            readPush = { push -> api()?.let { tellPushedEntry(it, push) } == true },
            readAppointment = { push -> api()?.let { tellPushedAppointment(it, push) } == true },
        )
    }

    /** Stop on a running ask (C113) and Remove on an added appointment (C114). */
    val threadActions by lazy {
        ThreadActions(
            pairing = { pairing.load()?.pairingId },
            isLocked = { context.getSystemService(KeyguardManager::class.java).isDeviceLocked },
            stopRun = { askKey ->
                val api = api() ?: return@ThreadActions false
                attempt { api.askLife(AskRequest(stop = true), askKey) }.isSuccess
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
            unlock = HostUnlock { unlockHost() },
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

    /** One try at unlocking his computer (from Settings > Computer or a card's `unlocksHost` option). */
    suspend fun unlockHost(): HostUnlock.Outcome {
        if (settingsModel.view == null) settingsModel.refresh()
        return unlockStore.run(
            api = api()?.asUnlockTransport(),
            isOutOfReach = answers.isOutOfReach.value,
            state = unlockStore.state(settingsModel.view),
            onUnlocked = { settingsModel.refresh() },
        )
    }

    /** Cancels delivered card and thread answer notifications (used after hiding an item in Life, #5468). */
    fun clearDeliveredNotifications() {
        cardNotices.clear()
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
    }

    /** Persisted bounded LRU of visual resting heights (digests + integer dp heights only, zero HTML/PII). */
    val visualHeights by lazy { VisualHeightStore(File(context.cacheDir, VisualHeightStore.FILE_NAME)) }

    /** His asks to Life not answered yet, on disk like his answers. */
    val askRecords = AnswerStore(prefs)

    companion object {
        const val CLIPS_DIR = "clips"
        private const val HEARTBEAT_SCHEDULE_KEY = "heartbeatSchedule"
        private const val LIVE_PACKET_MS = 20L
        private const val WAKE_PREROLL_MS = 500L
        private const val LIVE_BUFFER_MAX_MS = 120_000L
        private const val LIVE_MAX_PACKETS = 6_000
        private const val LIVE_VOICE_RMS = 0.015
        private const val HEALTH_FOREGROUND_COOLDOWN_MS = 5L * 60_000L
        @Volatile private var shared: Store? = null

        fun of(context: Context) = shared ?: synchronized(this) {
            shared ?: Store(context.applicationContext).also { shared = it }
        }
    }
}

/** Stable identity of a voice-server pairing (distinct from Life's connector pairing; changes on server, mac, or token). */
internal fun voicePairingKey(voice: com.ericedouard.life.Pairing): String =
    "${voice.server}|${voice.macLink?.mac.orEmpty()}|${voice.token}"
