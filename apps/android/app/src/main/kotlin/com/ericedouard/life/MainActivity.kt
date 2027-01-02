package com.ericedouard.life

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Bundle
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.CompositionLocalProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.blocks.LocalEvidenceBlock
import com.ericedouard.life.blocks.LocalItemsBlock
import com.ericedouard.life.blocks.LocalPicturesBlock
import com.ericedouard.life.cards.LocalChatFormattedText
import com.ericedouard.life.cards.LocalNetworkIdentityRow
import com.ericedouard.life.cards.SystemOwnerPrompt
import com.ericedouard.life.cards.isSet
import com.ericedouard.life.settings.LocalGoogleSignIn
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.location.mayLocate
import com.ericedouard.life.messaging.ChatFormattedText
import com.ericedouard.life.messaging.ChatMessage
import com.ericedouard.life.people.NetworkIdentityRow
import com.ericedouard.life.people.PicturesBlock
import com.ericedouard.life.settings.privacy.GoogleSignIn
import com.ericedouard.life.pendant.LocalSyncSwitch
import com.ericedouard.life.pendant.Shortcuts
import com.ericedouard.life.pendant.SyncService
import com.ericedouard.life.pendant.SyncSwitch
import com.ericedouard.life.pendant.UploadWorker
import com.ericedouard.life.connector.PhoneReport
import com.ericedouard.life.share.Shared
import com.ericedouard.life.shell.LocalAskField
import com.ericedouard.life.shell.LocalPhoneActions
import com.ericedouard.life.thread.AskField
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Life's phone app. What it holds is `App`'s, what it shows `Shell`'s; here only what needs the activity itself. */
class MainActivity : ComponentActivity() {
    private val app by viewModels<App>()
    private val ownerPrompt = SystemOwnerPrompt(this)
    private var sessionStartedAtMs: Long = 0L
    private var sessionStartKind: String = "cold"
    private var pendingStartKind: String? = null
    private var sessionPeriod: Any? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        pendingStartKind = startKindOf(intent, isCold = savedInstanceState == null)
        app.store.ownerPrompt.came(ownerPrompt)
        val sync = createSyncSwitch(this, app.store)
        // The opening screen fades into the app; with animations off it just goes.
        splashScreen.setOnExitAnimationListener { it.animate().alpha(0f).withEndAction(it::remove) }
        // Made again (another text size, a restart) or reopened from Recents, its link was already followed.
        val isReopened = savedInstanceState != null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (!isReopened) follow(intent)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                // Android's Keystore may fail for a while: he is paired as soon as it answers.
                while (app.store.pairing.status.value.unread.isNotEmpty()) {
                    delay(UNREAD_MILLIS)
                    withContext(Dispatchers.IO) { app.store.pairing.look() }
                }
            }
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                val pendant = app.store.pendant
                combine(pendant.chosen, pendant.status, pendant.syncOn) { chosen, status, isSyncOn ->
                    Shortcuts.plan(chosen != null, pendant.kind, status, isSyncOn)
                }.distinctUntilChanged().collect { Shortcuts.offer(this@MainActivity) }
            }
        }
        setContent {
            CompositionLocalProvider(
                LocalSyncSwitch provides sync,
                LocalItemsBlock provides { a, refs -> ThreadItemsBlock(a, refs) },
                LocalEvidenceBlock provides { a, record -> Evidence(a, record) },
                LocalPicturesBlock provides { a, refs -> PicturesBlock(a, refs) },
                LocalNetworkIdentityRow provides { a, id -> NetworkIdentityRow(a, id) },
                LocalGoogleSignIn provides { a, address, isForDraft, asksAgain, close -> GoogleSignIn(a, address, isForDraft = isForDraft, asksAgain = asksAgain, close = close) },
                LocalPhoneActions provides { a -> PhoneActions(a) },
                LocalAskField provides { a, from, prompt, isSendBlocked, onAnswerSubmitted, onOverrideSend, sent ->
                    AskField(a, from, prompt = prompt, isSendBlocked = isSendBlocked, onAnswerSubmitted = onAnswerSubmitted, onOverrideSend = onOverrideSend, sent = sent)
                },
                LocalChatFormattedText provides { text, formatting, channel, style, ink, linkAndMentionColour, mentionNames, showLinkDestinations, modifier ->
                    ChatFormattedText(
                        text = text,
                        formatting = formatting,
                        channel = channel,
                        style = style,
                        ink = ink,
                        linkColour = linkAndMentionColour,
                        mentionColour = linkAndMentionColour,
                        mentions = mentionNames.map { ChatMessage.Mention(it) },
                        showLinkDestinations = showLinkDestinations,
                        modifier = modifier,
                    )
                },
            ) { Shell(app, cameForward = sync::follow) }
        }
    }

    /** Dark mode turned on or off with the app open: the system bars follow, as the activity is not made again. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        enableEdgeToEdge()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        pendingStartKind = startKindOf(intent, isCold = false)
        follow(intent)
    }

    private fun startKindOf(intent: Intent?, isCold: Boolean): String = when {
        intent != null && Shared.isOne(intent) -> "share"
        intent?.action == Shortcuts.ASK -> "shortcut"
        isCold -> "cold"
        else -> "warm"
    }

    private fun follow(intent: Intent) {
        when {
            Shared.isOne(intent) -> app.share(intent)
            intent.action == Shortcuts.ASK -> app.ask()
            else -> intent.dataString?.let(app::openLink)
        }
    }

    override fun onStart() {
        super.onStart()
        Shortcuts.offer(this)
        val now = SystemClock.elapsedRealtime()
        val period = app.store.diagnosticConsent.usagePeriod
        val sharing = period != null
        if (sharing) sessionStartKind = pendingStartKind ?: if (sessionPeriod === period) "warm" else "cold"
        pendingStartKind = null
        sessionPeriod = period
        sessionStartedAtMs = if (sharing) now else 0L
        app.pages.cameBack(now)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        app.hasWindowFocus = hasFocus
    }

    /** Back from Android's own question too: he may just have let Life notify. */
    override fun onResume() {
        super.onResume()
        app.dictationHost.dictation.pruneExpiredProblem()
        app.store.answers.protectionAdded { it.isSet(this) }
        app.store.settlePushToken()
        app.store.proveWebAddress()
        app.store.refreshExactAlarmState()
        app.store.syncHealthIfDue(this)
        app.store.refreshReportedPendantIfNotConnected()
    }

    override fun onStop() {
        super.onStop()
        val now = SystemClock.elapsedRealtime()
        if (!isChangingConfigurations && sessionStartedAtMs > 0L && sessionPeriod === app.store.diagnosticConsent.usagePeriod) {
            val seconds = ((now - sessionStartedAtMs).coerceAtLeast(0L)) / 1000.0
            app.store.reportProgress(
                PhoneReport.appSession(sessionStartKind, seconds, phoneBuild = app.store.phoneBuild),
            )
            sessionStartedAtMs = 0L
        }
        app.pages.wentAway(now)
        app.wentAway(isLeaving = !isChangingConfigurations)
    }

    override fun onDestroy() {
        super.onDestroy()
        app.store.ownerPrompt.left(ownerPrompt)
    }

    private companion object {
        const val UNREAD_MILLIS = 2_000L
        const val NEARBY_ASKED = Manifest.permission.BLUETOOTH_CONNECT
        val NEARBY_DEVICES = arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)

        fun createSyncSwitch(activity: ComponentActivity, store: Store): SyncSwitch {
            var wasExplained = false
            lateinit var permissions: ActivityResultLauncher<Array<String>>
            val sync = SyncSwitch(
                store.pendant, store.settingsModel, store.scope,
                start = {
                    SyncService.start(activity)
                    UploadWorker.start(activity, now = true)
                },
                stop = {
                    if (SyncService.mayLocateInService(activity)) {
                        SyncService.start(activity)
                    } else {
                        activity.stopService(Intent(activity, SyncService::class.java))
                    }
                    UploadWorker.stop(activity)
                    store.pendantAlerts.syncOff()
                    store.reach.forget()
                },
                isGranted = { NEARBY_DEVICES.all { activity.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED } },
                askPermissions = {
                    wasExplained = activity.shouldShowRequestPermissionRationale(NEARBY_ASKED)
                    store.refusals.asking(NEARBY_ASKED, wasExplained)
                    permissions.launch(NEARBY_DEVICES)
                },
                forgotPendant = { store.pendantAlerts.forget() },
            )
            permissions = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
                val isGranted = NEARBY_DEVICES.all { name -> it[name] == true }
                val isExplained = activity.shouldShowRequestPermissionRationale(NEARBY_ASKED)
                val isForGood = store.refusals.isForGood(NEARBY_ASKED, isGranted, isExplained)
                sync.answered(isGranted, isForGood, isClosed = !isGranted && !isForGood && isExplained == wasExplained)
            }
            activity.lifecycle.addObserver(LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_START) cameForward(activity, store)
                if (event == Lifecycle.Event.ON_RESUME) sync.cameBack()
                if (event == Lifecycle.Event.ON_DESTROY) sync.release()
            })
            return sync
        }

        private fun cameForward(activity: ComponentActivity, store: Store) {
            SyncService.start(activity)
            UploadWorker.start(activity, now = true)
            store.scope.launch(Dispatchers.IO) {
                if (!activity.mayLocate()) store.fixes.clear()
                store.pendant.change { it.copy(queued = store.outbox.count, phoneFree = activity.filesDir.usableSpace) }
                if (!SyncService.maySyncPendant(activity)) {
                    store.pendantAlerts.phoneLetGo()
                    store.reach.forget()
                }
                store.pendantAlerts.phoneStorage(activity.filesDir.usableSpace)
                if (store.outbox.hasRoom()) store.pendantAlerts.saved(true)
            }
        }
    }
}
