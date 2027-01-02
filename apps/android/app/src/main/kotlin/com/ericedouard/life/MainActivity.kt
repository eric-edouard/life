package com.ericedouard.life

import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.CompositionLocalProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.blocks.LocalItemsBlock
import com.ericedouard.life.cards.LocalChatFormattedText
import com.ericedouard.life.cards.SystemOwnerPrompt
import com.ericedouard.life.cards.isSet
import com.ericedouard.life.messaging.ChatFormattedText
import com.ericedouard.life.messaging.ChatMessage
import com.ericedouard.life.pendant.LocalSyncSwitch
import com.ericedouard.life.pendant.SyncSwitch
import com.ericedouard.life.connector.PhoneReport
import com.ericedouard.life.share.Shared
import com.ericedouard.life.shell.LocalAskField
import com.ericedouard.life.shell.Shell
import com.ericedouard.life.shell.Shortcuts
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
        val sync = SyncSwitch.of(this, app.store)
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
                LocalAskField provides { a, from, prompt, isSendBlocked, onAnswerSubmitted, sent ->
                    AskField(a, from, prompt = prompt, isSendBlocked = isSendBlocked, onAnswerSubmitted = onAnswerSubmitted, sent = sent)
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
    }
}
