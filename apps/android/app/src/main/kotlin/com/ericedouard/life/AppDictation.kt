package com.ericedouard.life

import android.app.Application
import androidx.compose.foundation.text.input.TextFieldState
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationCapture
import com.ericedouard.life.dictation.DictationEnding
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.MediaCodecOpusEncoder
import com.ericedouard.life.dictation.OnDeviceSpeech
import com.ericedouard.life.dictation.PhoneThenComputer
import com.ericedouard.life.dictation.consumeDictationLanded
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.thread.THREAD_TAB
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Creates the app-wide `DictationHost` wired to the thread composer and recovery store. */
internal fun App.createDictationHost(): DictationHost =
    DictationHost(
        createDictationEngine(), viewModelScope, newPage = ::createDictationEngine,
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
    ) { store.resetComposerUpload() }.also { it.showOutside(getApplication<Application>()) { store.isAppInFront } }

/** Sends the thread's dictated words from wherever he is. What a tap would have to look at first stays in the field. */
private fun App.sendAside(words: TextFieldState): Boolean {
    val files = tray.of("")
    if (files.any { it.sent == null } || hostMove.isMoving || thread.answeringQuestion != null || thread.replyingTo != null) return false
    if (thread.ask(words.text.toString(), AskedFrom(tab = THREAD_TAB), null, files = files.mapNotNull { it.sent }) == null) return false
    tray.asked("")
    sent(words)
    return true
}

internal fun App.createDictationEngine(): Dictation {
    lateinit var engine: Dictation
    val speech = PhoneThenComputer(
        languages = { OnDeviceSpeech.languages(getApplication<Application>()) },
        hear = { pcm, language -> OnDeviceSpeech.hear(getApplication<Application>(), pcm, language) },
        fetchModel = { OnDeviceSpeech.fetchModel(getApplication<Application>(), it) },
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
        earlierRecoveryTarget = { draftEdits.earlierAnswerTarget(it) }
        settled = { store.reportDictationFailure(speech.trace, it.code) }
    }
    return engine
}

/** Surfaces any unlanded thread dictation recovery clip once paired (never auto-uploading it). */
internal suspend fun App.restoreThreadDictationRecovery() {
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
