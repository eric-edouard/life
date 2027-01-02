package com.ericedouard.life

import android.app.KeyguardManager
import android.app.NotificationManager
import android.os.SystemClock
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.answerRequestForOwner
import com.ericedouard.life.answers.submitTypedMessage
import com.ericedouard.life.cards.CardTaps
import com.ericedouard.life.connection.ComputerReach
import com.ericedouard.life.connection.ReachStore
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.livevoice.LifeLiveVoiceTransport
import com.ericedouard.life.livevoice.LiveVoiceService
import com.ericedouard.life.livevoice.LiveVoiceSession
import com.ericedouard.life.push.FirebaseToken
import com.ericedouard.life.push.PushToken
import com.ericedouard.life.push.hasPlayServices
import com.ericedouard.life.settings.LiveVoiceCache
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.items
import com.ericedouard.life.settings.phone.DiagnosticConsent
import com.ericedouard.life.connector.PhoneReport
import com.ericedouard.life.settings.text
import com.ericedouard.life.signin.AdminRuns
import com.ericedouard.life.signin.KeystoreLoginKey
import com.ericedouard.life.signin.KeystoreMacPasswordKey
import com.ericedouard.life.signin.MacPassword
import com.ericedouard.life.signin.PhoneBiometry
import com.ericedouard.life.signin.SavedLogins
import com.ericedouard.life.signin.SignInWorker
import com.ericedouard.life.signin.SiteSignIns
import com.ericedouard.life.thread.PhoneRinging
import com.ericedouard.life.thread.PhoneRings
import com.ericedouard.life.thread.ReminderAnswer
import com.ericedouard.life.thread.ReminderAnswered
import com.ericedouard.life.thread.ReminderRinger
import com.ericedouard.life.thread.ReminderRingingAPI
import com.ericedouard.life.thread.answerReminderResult
import com.ericedouard.life.thread.readLifeConversation
import com.ericedouard.life.thread.ringing
import com.ericedouard.life.unlock.UnlockStore
import com.ericedouard.life.voice.AndroidAudioRouteMonitor
import com.ericedouard.life.voice.MediaPlayerBackend
import com.ericedouard.life.voice.PlaybackStore
import com.ericedouard.life.voice.QuietRangesAPI
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** Factory builders for settings, live voice, reminders, answers, and biometric auth stores owned by `Store`. */
internal fun Store.createLiveVoice(): LiveVoiceSession {
    LiveVoiceService.onEndRequested = { liveVoice.end(sendEnd = true) }
    return LiveVoiceSession(
        scope = scope,
        transport = LifeLiveVoiceTransport(::api),
        audio = liveVoiceAudioProxy,
        onRefreshThread = { onLiveVoiceRefreshThread?.invoke() },
        onPresenceChanged = liveVoicePresence::save,
        onActiveChanged = { active ->
            if (active) {
                if (isAppInFront && Store.liveVoiceAudioOverride == null) LiveVoiceService.start(context)
            } else {
                LiveVoiceService.stop(context)
            }
        },
        onBeforeStart = {
            LiveVoiceCache.stopActiveSample()
            onBeforeLiveVoiceStart?.invoke()
        },
        readScreenInFront = { readScreenInFront?.invoke() },
        initialInfo = liveVoicePresence.load(),
    )
}

internal fun Store.createSettingsModel(): SettingsModel = SettingsModel(
    api = ::api,
    scope = scope,
    follow = { view ->
        settings.follow(view)
        view.setting(SettingsMap.HIDDEN_SOURCES)?.let { sources ->
            if (sources.isKnown(sources.value)) search.followHidden(
                sources.value.items.mapNotNull { it.text }.toSet() +
                    view.hiddenInLife?.let { it.personRefs + it.allHiddenMatterIDs }.orEmpty(),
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

internal fun Store.createReminderRinger(): ReminderRinger = ReminderRinger(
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

internal fun Store.createAnswers(): Answers = Answers(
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

internal fun Store.createSavedLogins(): SavedLogins {
    val lock = context.getSystemService(KeyguardManager::class.java)
    return SavedLogins(prefs, KeystoreLoginKey(), { lock.isDeviceSecure }, scope) { reason, cipher -> ownerPrompt.check(reason, cipher) }
}

internal fun Store.createMacPassword(): MacPassword = MacPassword(
    prefs = prefs,
    key = KeystoreMacPasswordKey(),
    hasBiometry = { PhoneBiometry.current(context).available },
    authenticate = { reason -> ownerPrompt.check(reason) },
    authenticateBiometric = { reason, cipher -> ownerPrompt.checkBiometric(reason, cipher) },
)

internal fun Store.createUnlockStore(): UnlockStore = UnlockStore(
    passwords = macPassword,
    prefs = prefs,
    scope = scope,
    biometry = { PhoneBiometry.current(context) },
    stayAwake = { SignInWorker.start(context) },
)

internal fun Store.createAdminRuns(): AdminRuns = AdminRuns(
    life = { LifeAPI(client, it) },
    pairing = { pairing.load()?.let { cred -> cred.pairingId to cred.endpoint.macLink?.mac } },
    scope = scope,
    passwords = macPassword,
    stayAwake = { SignInWorker.start(context) },
    onRefused = { unlockStore.adminRefused() },
)

internal fun Store.createReach(): ReachStore = ReachStore(
    prefs, pairing, computerNotice, pendant::isSyncOn,
    isUpdatingComputer = { isUpdatingComputerCheck() },
    onReachChange = { change, downDurationMs ->
        val state = if (change == ComputerReach.Change.Down) "host_unreachable" else "online"
        val durationSeconds = downDurationMs?.let { it / 1000.0 }
        reportProgress(
            PhoneReport.networkStateChanged(
                state = state,
                durationSeconds = durationSeconds,
                phoneBuild = phoneBuild,
            ),
        )
    },
)

internal fun Store.createPlayback(): PlaybackStore = PlaybackStore(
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

internal fun Store.createPushToken(): PushToken {
    val manager = context.getSystemService(NotificationManager::class.java)
    return PushToken(
        prefs, pairing, { manager.areNotificationsEnabled() && hasPlayServices(context) }, FirebaseToken,
        { computer, token -> PushToken.put(computer, token, voiceHttp(computer)) },
        onResult = { isOk ->
            reportProgress(
                PhoneReport.pushEvent(
                    kind = "token",
                    outcome = if (isOk) "token_ok" else "token_failed",
                    phoneBuild = phoneBuild,
                ),
            )
        },
    )
}

internal fun Store.createCardTaps(): CardTaps = CardTaps(
    answers, { pairing.load()?.pairingId }, { (api() ?: throw LifeError.NotPaired).readLifeConversation() }, cardNotices, cardNotices::clock,
    isLocked = { context.getSystemService(KeyguardManager::class.java).isDeviceLocked },
)

internal fun Store.createSignIns(): SiteSignIns = SiteSignIns(
    { LifeAPI(client, it) }, { pairing.load()?.pairingId }, scope, savedLogins,
) { SignInWorker.start(context) }.also { registerReset { it.forget() } }
