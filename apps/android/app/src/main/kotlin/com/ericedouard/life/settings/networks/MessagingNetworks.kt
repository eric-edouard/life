package com.ericedouard.life.settings.networks

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingSaves
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsView

/** How the drafts of one network tell him. */
@Serializable enum class DraftAlerts(val wire: String, val title: String, val note: String) {
    @SerialName("on") On("on", "On", "A notification when a draft is ready"),
    @SerialName("quiet") Quiet("quiet", "Quiet", "Drafts arrive with no sound"),
    @SerialName("off") Off("off", "Off", "No notification for drafts. They still wait in Life"),
}

/** What people on a network see of him: whether he lets each go out, or whether the network carries it at all. */
@Serializable data class ChatSignals(val readReceipts: Boolean = false, val typing: Boolean = false)

/** A network he has, and whether Life can read it and send through it now (`read_chat_list`, `networkReach`). */
@Serializable data class NetworkReach(
    val source: String, val label: String, val state: State = State.Unknown, val why: String? = null,
    /** It still reads while it can't send. */
    val reads: Boolean = false,
    /** Null: he never picked one, so it tells him. */
    val notify: DraftAlerts? = null,
    val takes: ChatSignals = ChatSignals(),
) {
    @Serializable enum class State {
        @SerialName("ready") Ready,
        @SerialName("connecting") Connecting,
        @SerialName("down") Down,
        @SerialName("signed_out") SignedOut,
        @SerialName("unknown") Unknown,
    }

    val word: String
        get() = when (state) {
            State.Ready -> "Signed in"
            State.Connecting -> "Connecting"
            State.Down -> if (reads) "Read only" else "Disconnected"
            State.SignedOut -> if (reads) "Read only" else "Signed out"
            State.Unknown -> "Unknown"
        }
}

/** One messaging network as Life last read it: its chats' reach, its sign-in, or both. */
data class MessagingNetwork(val source: String, val label: String, val reach: NetworkReach? = null, val integration: Integration? = null) {
    /** Whether it is signed in, in words. One he turned off, or never set up, is never said to be signed out. */
    val connection: String
        get() = when {
            integration?.isOff == true -> "Off"
            integration?.needsFullDiskAccess == true -> "Needs access"
            integration?.setup == Integration.Setup.Finish -> "Setup not finished"
            integration?.isNotSetUp == true -> "Not connected"
            // The sign-in decides: "Read only" would hide why.
            integration?.needsSignIn == true -> "Signed out"
            reach != null -> reach.word
            else -> when (integration?.state) {
                Integration.State.Off, Integration.State.WaitingOnUser -> "Not connected"
                Integration.State.Connecting -> "Connecting"
                Integration.State.Working -> "Signed in"
                Integration.State.Broken -> "Disconnected"
                Integration.State.Unknown, null -> "Unknown"
            }
        }

    /** It worked and stopped: only that asks something of him. */
    val isFlagged: Boolean
        get() = when {
            integration?.isOff == true || integration?.isNotSetUp == true || reach?.state == NetworkReach.State.Connecting -> false
            integration?.hasStopped == true -> true
            else -> reach?.state == NetworkReach.State.SignedOut || reach?.state == NetworkReach.State.Down && !reach.reads
        }

    /** This phone can sign in to it again, or add it. */
    val canSignInHere: Boolean
        get() = integration != null && !integration.needsFullDiskAccess &&
            (integration.canReconnectFromPhone == true || integration.canAddFromPhone == true)

    /** The step only his computer can do. None where this phone signs in: both would be one choice said twice. */
    fun computerStep(view: SettingsView): MacStep? = if (canSignInHere) null else view.macStep("network:$source")

    /** Connecting it has his computer install what it needs first. Never said of a reconnect. */
    val installsFirst: Boolean
        get() = canSignInHere && integration?.hasStopped == false &&
            (integration.canAddFromPhone == true || integration.isHomeserverMissing == true)

    /** What Connect does, said before his tap starts it (the iPhone's `NetworkSignInStage`). Null for a reconnect. */
    val beforeConnect: String?
        get() = if (!canSignInHere || integration?.hasStopped != false) null else listOfNotNull(
            "Life can then read your $label chats, and send what you approve.", INSTALLS_FIRST.takeIf { installsFirst },
        ).joinToString(" ")

    /** Why it stopped or what it waits for, else what Life holds of it. */
    val note: String?
        get() {
            if (integration?.isOff != true && (isFlagged || integration?.isNotSetUp == true)) {
                (reach?.why ?: integration?.why)?.takeIf { it.isNotEmpty() }?.let { return it }
            }
            return integration?.holds?.takeIf { it.isNotEmpty() }
        }

    /** The network on his list: matches UI Spec section 1.3 table while signed in. */
    fun detail(alerts: DraftAlerts?, messagesOn: Boolean = false): String {
        if (reach == null || alerts == null || isFlagged) return connection
        return when {
            messagesOn && alerts == DraftAlerts.On -> "Notifies you of messages and drafts"
            messagesOn && alerts == DraftAlerts.Quiet -> "Notifies you of messages. Drafts arrive quietly"
            messagesOn && alerts == DraftAlerts.Off -> "Notifies you of messages only"
            alerts == DraftAlerts.On -> "Notifies you of drafts only"
            alerts == DraftAlerts.Quiet -> "Drafts arrive quietly"
            else -> "No notifications"
        }
    }

    companion object {
        const val INSTALLS_FIRST = "Your computer installs what messaging needs first. It can take a few minutes."

        /** The networks he has, then those he could sign in to. */
        fun all(reaches: List<NetworkReach>, integrations: List<Integration>?): List<MessagingNetwork> {
            val byNetwork = integrations.orEmpty().filter { it.group == "messaging" && it.network != null }.associateBy { it.network!! }
            return reaches.map { MessagingNetwork(it.source, it.label, it, byNetwork[it.source]) } +
                byNetwork.filter { (source, held) -> held.isHiddenInSetup != true && reaches.none { it.source == source } }
                    .map { (source, held) -> MessagingNetwork(source, held.name, integration = held) }
        }

        /** The line of the row that opens them: the first that needs him, else how many he has. Null until Life said. */
        fun summary(reaches: List<NetworkReach>?, integrations: List<Integration>?): String? {
            if (reaches == null) return null
            all(reaches, integrations).firstOrNull { it.isFlagged }?.let { return "${it.label}: ${it.connection}" }
            return when (reaches.size) {
                0 -> "None yet"
                1 -> "1 network"
                else -> "${reaches.size} networks"
            }
        }
    }
}

/**
 * The networks he has, and how each one's drafts tell him. A pick shows at once and goes to Life one after the other; what
 * Life then holds settles it, a lost answer too. Belongs to one pairing. Used from the main thread.
 */
class NetworksModel(private val api: () -> LifeAPI?, private val scope: CoroutineScope) {
    /** Null until Life said. */
    var reaches by mutableStateOf<List<NetworkReach>?>(null)
        private set
    /** Why the last read failed; `reaches` may then be old. */
    var problem by mutableStateOf<String?>(null)
        private set
    private val picked = mutableStateMapOf<String, DraftAlerts>()
    /** Each pick whose answer was lost: whether Life holds it, only its next read tells. */
    private val unknowns = mutableStateMapOf<String, DraftAlerts>()
    private val refusals = mutableStateMapOf<String, String>()
    private val signalRefusals = mutableStateMapOf<Pair<String, ChatSignal>, String>()
    private var saves = SettingSaves()

    private var pairingId: String? = null
    private var asked = 0
    private var landed = 0
    /** The changes Life has answered, and how many of them `reaches` was read after. */
    private var answered = 0
    private var shownAfter = 0

    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            reaches = null
            problem = null
            picked.clear()
            unknowns.clear()
            refusals.clear()
            signalRefusals.clear()
            saves = SettingSaves()
        }
        return api
    }

    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    /** How `reach`'s drafts tell him as he sees it. Null: a change's answer was lost, and nobody here knows. */
    fun alerts(reach: NetworkReach): DraftAlerts? =
        picked[reach.source] ?: if (reach.source in unknowns) null else reach.notify ?: DraftAlerts.On

    /** Why his last pick for `source` was not kept. */
    fun refusal(source: String): String? = refusals[source]

    /** Why his last switch change for `(source, signal)` was not kept (isolated per network and signal). */
    fun signalRefusal(source: String, signal: ChatSignal): String? = signalRefusals[source to signal]

    /** Records or clears a per-`(source, signal)` refusal for the current pairing. */
    fun setSignalRefusal(source: String, signal: ChatSignal, why: String?) {
        val key = source to signal
        if (why == null) signalRefusals.remove(key) else signalRefusals[key] = why
    }

    /** Reads them again: when a page opens, and when the app comes forward. */
    suspend fun refresh() {
        val api = current() ?: return
        refusals.keys.removeAll { !saves.isBusy(it) && it !in unknowns }
        read(api)
    }

    /** His tap on "Try again": leaving the page doesn't stop it. */
    fun readAgain() {
        scope.launch { refresh() }
    }

    private suspend fun read(api: LifeAPI) {
        val mine = ++asked
        val after = answered
        val read = try {
            api.readNetworkReach()
        } catch (e: LifeError) {
            if (holds(api)) problem = e.reason
            return
        }
        // One asked before a newer one landed, or before Life answered a change, may be older than what is shown.
        if (!holds(api) || mine < landed || after != answered) return
        landed = mine
        shownAfter = after
        reaches = read
        problem = null
        picked.keys.removeAll { !saves.isBusy(it) }
        for ((source, sent) in unknowns.toMap()) {
            if (saves.isBusy(source)) continue
            unknowns.remove(source)
            if (levelOf(source) == sent) refusals.remove(source) else refusals[source] = SettingsModel.NOT_KEPT
        }
    }

    private fun levelOf(source: String) = reaches?.firstOrNull { it.source == source }?.let { it.notify ?: DraftAlerts.On }

    fun pick(source: String, level: DraftAlerts) {
        val api = current() ?: return
        // Drawn from another Life's read: it changes nothing here.
        val reach = reaches?.firstOrNull { it.source == source } ?: return
        if (alerts(reach) == level) return
        picked[source] = level
        refusals.remove(source)
        val saves = saves
        scope.launch(start = CoroutineStart.UNDISPATCHED) { saves.pick(source) { send(api, source, level) } }
    }

    private suspend fun send(api: LifeAPI, source: String, level: DraftAlerts): SettingSave {
        val failure = try {
            api.changeDraftAlerts(source, level)
            null
        } catch (e: LifeError) {
            e
        }
        if (!holds(api)) return SettingSave.Passed
        val mine = ++answered
        if (failure?.isLost == true) unknowns[source] = level else if (failure == null) unknowns.remove(source)
        read(api)
        if (!holds(api)) return SettingSave.Passed
        val isRead = shownAfter >= mine
        val end = when {
            failure?.isLost == false -> SettingSave.Refused(failure.reason)
            isRead && levelOf(source) != level -> SettingSave.Refused(SettingsModel.NOT_KEPT)
            !isRead && failure != null -> SettingSave.Unknown(SettingsModel.UNKNOWN)
            else -> SettingSave.Saved
        }
        if (isRead) unknowns.remove(source)
        // A newer pick is on its way: this one's end says nothing about it.
        if (picked[source] != level) return end
        // Kept, but not read back: his pick stays shown until the next read says.
        if (isRead || end != SettingSave.Saved) picked.remove(source)
        when (end) {
            is SettingSave.Refused -> refusals[source] = end.why
            is SettingSave.Unknown -> refusals[source] = end.why
            SettingSave.Saved, SettingSave.Passed -> {}
        }
        return end
    }
}
