package com.ericedouard.life

import android.app.Application
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.files.OPENED
import com.ericedouard.life.home.HomeGlance
import com.ericedouard.life.home.HomeWidget
import com.ericedouard.life.messaging.CHAT_FILES_DIR
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.push.LiveNotificationSnapshot
import com.ericedouard.life.settings.hub.PairPage
import com.ericedouard.life.settings.shouldPublishHomeGlance
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.signin.offerOn
import com.ericedouard.life.thread.DismissedThreadAppearances
import com.ericedouard.life.ui.Design
import com.ericedouard.life.voice.VOICE_SAMPLE_DIR
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Long-lived coroutine collectors started once during `App` initialization. */
internal fun App.startObservers(application: Application) {
    viewModelScope.launch {
        snapshotFlow { thread.outOfReachReason }.collect {
            if (it == OutOfReachReason.UnknownPhone) codes.revoke()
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
                    HomeWidget.refresh(getApplication<Application>())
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
    viewModelScope.launch {
        store.answers.settled.collect { ref ->
            val (request, state) = (store.answers.answerGiven(ref) ?: return@collect) to (store.answers.states.value[ref] ?: return@collect)
            draftEdits.answerEnded(request, state)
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
            for (cut in listOf(App.ADDING, OPENED, CHAT_FILES_DIR, VOICE_SAMPLE_DIR)) File(application.cacheDir, cut).deleteRecursively()
            store.api()?.let { store.reads.read(it.pairingId, App.DESIGN) }
        }?.let(Design::of)?.let { design = it }
    }
}
