package com.ericedouard.life

import android.content.Context
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.cards.OwnerPrompt
import com.ericedouard.life.connection.PhoneNetwork
import com.ericedouard.life.connection.ReachStore
import com.ericedouard.life.connection.SystemComputerNotice
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.answerRequestForOwner
import com.ericedouard.life.dictation.DictationAPI
import com.ericedouard.life.dictation.DictationChoice
import com.ericedouard.life.dictation.DictationPairing
import com.ericedouard.life.dictation.DictationRecordings
import com.ericedouard.life.dictation.FieldDictations
import com.ericedouard.life.dictation.PhoneRecognizer
import com.ericedouard.life.dictation.QuietMicrophone
import com.ericedouard.life.dictation.QuietRangeWorker
import com.ericedouard.life.dictation.QuietRanges
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.maclink.KeystoreSeal
import com.ericedouard.life.onboarding.PermissionRefusals
import com.ericedouard.life.onboarding.SetupStore
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.pendant.Outbox
import com.ericedouard.life.pendant.PendantAlerts
import com.ericedouard.life.pendant.PendantStore
import com.ericedouard.life.pendant.SystemPendantNotices
import com.ericedouard.life.pendant.UploadWorker
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsStore
import com.ericedouard.life.settings.SleepChoices
import com.ericedouard.life.thread.SystemThreadNotices
import com.ericedouard.life.thread.ToldStore
import com.ericedouard.life.voice.OwnerVoiceAPI
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.io.File

/**
 * What the phone keeps besides the outbox, in app-private preferences (the app opts out of backup): one part per
 * feature, each in its feature's package, all over one file, so a write across two parts is still one write.
 */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("life", Context.MODE_PRIVATE)

    private val notices = SystemThreadNotices(context)
    private val computerNotice = SystemComputerNotice(context)
    val pairing = PairingStore(prefs, KeystoreSeal("pairing"), paired = { QuietRangeWorker.start(context); UploadWorker.start(context, now = true, hasPaired = true) }, left = ::left)
    val network = PhoneNetwork(context)
    val pendant = PendantStore(prefs)
    val setup = SetupStore(prefs)
    val refusals = PermissionRefusals(prefs)
    val reach = ReachStore(prefs, pairing, computerNotice, pendant::isSyncOn)
    val pendantAlerts = PendantAlerts(prefs, SystemPendantNotices(context), pendant::isSyncOn) { settings.phone.value }
    val quietRanges = QuietRanges(prefs)
    val outbox by lazy { Outbox(context.filesDir) }
    val reads = ReadCache(File(context.filesDir, "reads"), isUnread = { Half.Life in pairing.status.value.unread }) { pairing.load()?.pairingId }
    val told = ToldStore(prefs, pairing, notices)
    val settings = SettingsStore(prefs)

    /** Work that outlives a screen: a turned one never loses his change. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    init {
        // An alert whose level he turned off goes at once, not at the next copy.
        scope.launch(Dispatchers.IO) { settings.phone.collect { pendantAlerts.levelsChanged() } }
    }

    val settingsModel: SettingsModel by lazy {
        SettingsModel(::api, scope) {
            settings.follow(it)
            dictationChoice.follow(it)
        }
    }
    private val dictationChoice by lazy { DictationChoice(pairing, settingsModel, scope) }
    val sleepChoices by lazy { SleepChoices(settingsModel, scope) }

    private val macLink by lazy { AppMacLink.of(context) }
    private val client by lazy { MCPClient(pairing, macLink::client) }

    /** A pairing with Life ended, the app open or not: its notifications and its kept pages go. */
    private fun left() {
        notices.clear()
        computerNotice.clear()
        reads.dropOthers()
    }

    /** Life's connector under the pairing held now; null when not paired. */
    fun api(): LifeAPI? = pairing.load()?.let { LifeAPI(client, it.pairingId) }

    /** What his computer knows of his voice, under the pairing held now; null when not paired with its voice server. */
    fun ownerVoice(): OwnerVoiceAPI? = pairing.pairing?.let { OwnerVoiceAPI(it, macLink.client(it.macLink)) }

    /** Android's prompt that it is him, over `MainActivity`. */
    val ownerPrompt = OwnerPrompt()

    private fun dictationAPI(): DictationAPI? = pairing.pairing?.let { DictationAPI(it, macLink.client(it.macLink)) }

    /** Tells his computer when he dictated. False: something still waits, for it or for the microphone to close. */
    suspend fun tellQuietRanges(): Boolean {
        val to = pairing.pairing ?: return !quietRanges.isDictating
        val api = DictationAPI(to, macLink.client(to.macLink))
        val voice = DictationPairing.voiceOf(to)
        for (range in quietRanges.waiting(voice)) if (api.leaveOut(range)) quietRanges.told(range.id, voice) else return false
        return !quietRanges.isHeld(voice)
    }

    val quietMicrophone by lazy { QuietMicrophone(context, quietRanges, leaveOut = { QuietRangeWorker.start(context) }) }

    /** Dictation in each Ask Life field. */
    val dictations by lazy {
        FieldDictations(
            context, scope, pairing, DictationRecordings(File(context.filesDir, "dictation")), quietMicrophone, ::dictationAPI,
            recognizer = PhoneRecognizer(context, prefs),
        )
    }

    /** His answers, for as long as the app lives. Unlocking his computer from this phone is not built: it never passes. */
    val answers by lazy {
        Answers(
            call = { request, key, pairingId, onProgress -> LifeAPI(client, pairingId).answerRequestForOwner(request, key, onProgress) },
            records = AnswerStore(prefs),
            pairing = { pairing.load()?.pairingId },
            scope = scope,
            check = ownerPrompt,
            unlock = { HostUnlock.Outcome.Cancelled },
        )
    }

    /** His asks to Life not answered yet, on disk like his answers. */
    val askRecords = AnswerStore(prefs)

    companion object {
        @Volatile private var shared: Store? = null

        fun of(context: Context) = shared ?: synchronized(this) {
            shared ?: Store(context.applicationContext).also { shared = it }
        }
    }
}
