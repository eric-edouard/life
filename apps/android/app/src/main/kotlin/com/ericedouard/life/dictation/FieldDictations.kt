package com.ericedouard.life.dictation

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.SystemClock
import com.ericedouard.life.pairing.PairingStore
import java.io.File
import java.io.RandomAccessFile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The dictation of each text field, by its target: what an Ask Life field speaks to, or `ofField` for any other. It is what
 * `Dictation` runs on this phone. Who hears it is his choice under the pairing held now (`DictationConsent`), followed the moment
 * either changes, on screen or not.
 */
class FieldDictations(
    private val context: Context,
    private val scope: CoroutineScope,
    private val pairing: PairingStore,
    private val recordings: DictationRecordings,
    private val quietRanges: QuietRanges,
    private val api: () -> DictationAPI?,
    /** A stretch is ready for his computer. */
    private val leaveOut: () -> Unit,
    private val recognizer: PhoneRecognizer,
) {
    private val fields = mutableMapOf<String, Dictation>()
    private val mode get() = pairing.dictation.mode(pairing.dictationPairing)

    init {
        scope.launch {
            combine(pairing.dictation.kept, pairing.status) { _, _ -> mode to pairing.dictationPairing }.distinctUntilChanged().drop(1).collect {
                for ((target, dictation) in fields) dictation.route(destination(target))
            }
        }
    }

    fun of(target: String): Dictation = fields.getOrPut(target) {
        Dictation(scope, destination(target), isComposer = isComposer(target), recordings, isRefused = { !isAllowed })
    }

    val isAllowed get() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /** One field listens at a time: another's run ends as if he had stopped it. */
    fun start(target: String) {
        fields.forEach { (other, dictation) -> if (other != target) dictation.pause() }
        of(target).start()
    }

    /** The field is on screen: what it never wrote is offered again. */
    fun shown(target: String) {
        val dictation = of(target)
        if (!dictation.isFree) return
        val mode = mode
        val to = pairing.dictationPairing
        scope.launch {
            val (waiting, pcm) = withContext(Dispatchers.IO) {
                recordings.latest(target, mode, to)?.let { one -> recordings.read(one.id)?.let { one to it } }
            } ?: return@launch
            // His choice or his computer may have changed as it was read.
            if (this@FieldDictations.mode == mode && pairing.dictationPairing == to) dictation.offer(waiting, pcm)
        }
    }

    /** The field left the screen, and the microphone closes with it. The recording waits, but for one his computer writes:
     * that goes on. Android gives the phone's recognizer nothing once the app is away. */
    fun left(target: String) {
        val dictation = of(target)
        if (mode == DictationMode.Phone) dictation.suspend() else dictation.pause()
    }

    /** What nobody wrote and goes within a day: he is told, once each, before it does. `say`: what he may still do, and which it is about. */
    fun remind(say: (detail: String, about: String) -> Unit) {
        scope.launch {
            val going = withContext(Dispatchers.IO) { recordings.goingSoon() }
            val mode = mode
            val to = pairing.dictationPairing
            for ((detail, those) in going.groupBy { it.stillPossible(mode, to) }) say(detail, those.joinToString(" ", "dictation-goes ") { it.id })
            withContext(Dispatchers.IO) { going.forEach(recordings::told) }
        }
    }

    private fun destination(target: String): DictationDestination {
        val mode = mode
        val to = pairing.dictationPairing
        val isComposer = isComposer(target)
        return DictationDestination(isOnPhone = mode == DictationMode.Phone, open = { open(target, mode, to, it) }, words = { recording ->
            when (mode) {
                DictationMode.Phone -> PhoneThenComputer(recognizer::hear, computer = to?.let(::ear)).words(recording)
                DictationMode.Computer, DictationMode.Cloud -> ask(recording, mode, to, DictationAPI.Route.of(mode, isComposer))
            }
        }, live = if (isComposer && mode == DictationMode.Computer) ({ Live(recordings.sound(it.recordingId!!), to) }) else null)
    }

    private suspend fun open(target: String, mode: DictationMode, to: DictationPairing?, run: OpeningRun): OpenMicrophone {
        if (mode == DictationMode.Phone) {
            try {
                recognizer.check()
            } catch (e: PhoneSpeechError) {
                // Nobody could write it: said before he speaks, not after.
                if (to == null) throw DictationStartError(DictationProblem.of(e))
            }
        }
        return withContext(Dispatchers.IO) {
            val waiting = recordings.begin(mode, target, to)
            var range: String? = null
            try {
                val startedAt = System.currentTimeMillis()
                val since = SystemClock.elapsedRealtime()
                val quiet = quietRanges.open(startedAt).also { range = it }
                if (!run.isWanted) throw DictationStartError(DictationProblem.NotStarted)
                val microphone = PhoneMicrophone.open(context, recordings.sound(waiting.id), run::ended)
                Opened(waiting, microphone, quiet, startedAt, since)
            } catch (e: Exception) {
                range?.let(quietRanges::drop)
                recordings.delete(waiting.id)
                throw e
            }
        }
    }

    private inner class Opened(
        private val waiting: DictationRecordings.Waiting, private val microphone: PhoneMicrophone,
        private val quiet: String, private val startedAt: Long, private val since: Long,
    ) : OpenMicrophone {
        override val recordingId get() = waiting.id
        override val pairing get() = waiting.pairing
        override fun level() = microphone.level()

        override suspend fun finish(): Recording = withContext(NonCancellable + Dispatchers.IO) {
            try {
                microphone.stop()
            } finally {
                quietRanges.close(quiet, startedAt, SystemClock.elapsedRealtime() - since)
                leaveOut()
            }
            Recording(recordings.read(waiting.id) ?: ByteArray(0), waiting.pairing)
        }
    }

    /** His computer, for the one recording the phone could not hear: it hears it as its own Speech to text says, so in the
     * cloud when he chose that there (the owner's ruling of 21 Dec 2026, as on the iPhone). */
    private fun ear(to: DictationPairing) = ComputerEar(to) { ask(it, DictationMode.Phone, to, DictationAPI.Route.Field) }

    /** `recording` goes to the computer it was made under, while his choice still stands: looked at last, just before it leaves. */
    private suspend fun ask(recording: Recording, mode: DictationMode, to: DictationPairing?, route: DictationAPI.Route): String {
        if (recording.pcm.isEmpty()) return ""
        // The same bytes for the same recording: his computer answers it again without hearing it twice.
        val ogg = withContext(Dispatchers.Default) { OggOpus.encode(recording.pcm) }
        if (recording.pairing != to) throw ComputerSpeechError.NotReached()
        return apiFor(mode, to).words(ogg, route)
    }

    /** The computer `to`, while it is still the one paired and `mode` still his choice. */
    private fun apiFor(mode: DictationMode, to: DictationPairing?): DictationAPI {
        if (to == null || pairing.dictationPairing != to || this.mode != mode) throw ComputerSpeechError.NotReached()
        return api() ?: throw ComputerSpeechError.NotReached()
    }

    /** What he says to his computer, heard there while he speaks: everything so far each time, encoded once as it is written. */
    private inner class Live(private val sound: File, private val to: DictationPairing?) : LiveEar {
        private var encoder: OpusEncoder? = null
        private var read = 0L

        override suspend fun words(): String? {
            val ogg = withContext(Dispatchers.IO) { soFar() } ?: return null
            return apiFor(DictationMode.Computer, to).words(ogg, DictationAPI.Route.Composer, isLive = true)
        }

        private fun soFar(): ByteArray? {
            val encoder = this.encoder ?: OpusEncoder().also { this.encoder = it }
            val new = RandomAccessFile(sound, "r").use {
                it.seek(read)
                ByteArray((it.length() - read).toInt()).also(it::readFully)
            }
            read += new.size
            encoder.add(new)
            val samples = encoder.packets.size * 960L - encoder.preSkip
            return if (samples > 0) OggOpus.file(encoder.packets, encoder.preSkip, samples) else null
        }

        override fun close() {
            encoder?.close()
        }
    }

    companion object {
        private const val FIELD = "field/"

        /** The target of a field that is not Ask Life's: no live words, and only his computer hears what the phone doesn't, as on the iPhone. */
        fun ofField(name: String) = FIELD + name

        internal fun isComposer(target: String) = !target.startsWith(FIELD)
    }
}
