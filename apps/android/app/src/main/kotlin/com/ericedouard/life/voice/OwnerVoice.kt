package com.ericedouard.life.voice

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Whether Life knows his voice, for every page that says so, and the clips he can say yes or no to. */
class OwnerVoice(private val server: () -> OwnerVoiceAPI?, private val life: () -> LifeAPI?, private val scope: CoroutineScope) {
    /** Null until his computer said, and again when it couldn't. */
    var status by mutableStateOf<OwnerVoiceStatus?>(null)
        private set

    /** His computer, as last read, is too old to know voices: what to update. */
    private var olderComputer by mutableStateOf<String?>(null)

    /** Which side is proven too old for voice setup, in words; null when neither is. */
    val needsUpdate: String? get() = olderComputer ?: status?.takeIf { it.state == OwnerVoiceStatus.State.Unknown }?.unknownLine

    /** Local "Hey Life" wake-word seed progress; null until read. */
    var wakeSeeds by mutableStateOf<WakeSeeds?>(null)
        private set

    /** Null until they are read. */
    var clips by mutableStateOf<List<VoiceClip>?>(null)
        private set

    /** Why the clips couldn't be read, or his last yes didn't arrive. */
    var problem by mutableStateOf<String?>(null)
        private set

    /** The clip whose yes is on its way. */
    var confirming by mutableStateOf<String?>(null)
        private set

    /** Said no to, or answered, since the app started: not asked again. */
    private val answered = mutableSetOf<String>()

    /** Goes up when the pairing ends: an answer from before it says nothing. */
    private var pairing = 0

    suspend fun readStatus() {
        val mine = pairing
        var older: String? = null
        val read = try {
            server()?.status()
        } catch (e: LifeError) {
            if (e is LifeError.Failed && e.needsUpdate) older = e.reason
            null
        }
        if (mine != pairing) return
        status = read
        olderComputer = older
    }

    suspend fun readWakeSeeds() {
        val mine = pairing
        val read = try {
            server()?.readWakeSeeds()
        } catch (_: LifeError) {
            null
        }
        if (mine == pairing) wakeSeeds = read
    }

    fun updateStatus(next: OwnerVoiceStatus) {
        status = next
        olderComputer = null
    }

    fun updateWakeSeeds(next: WakeSeeds) {
        wakeSeeds = next
    }

    suspend fun readClips() {
        val mine = pairing
        val (read, why) = try {
            // The times he said “Hey Life” and wasn't recognised come first.
            val server = server() ?: throw LifeError.NotPaired
            server.candidates(life()?.readMissedWakes().orEmpty()) to null
        } catch (e: LifeError) {
            null to e.reason
        }
        if (mine != pairing) return
        problem = why
        if (read != null) clips = read.filter { it.id !in answered }
    }

    /** Yes teaches Life his voice; no only puts the clip away. A yes that didn't arrive, or that his computer couldn't learn
     * from, keeps its clip and says so. */
    fun answer(clip: VoiceClip, isHim: Boolean) {
        if (confirming != null) return
        problem = null
        if (!isHim) return putAway(clip)
        val server = server() ?: return
        val mine = pairing
        confirming = clip.id
        // In the app's scope: leaving the page never cuts his yes.
        scope.launch {
            val why = try {
                if (server.confirm(clip)) null else REFUSED
            } catch (e: LifeError) {
                e.reason
            }
            if (mine != pairing) return@launch
            confirming = null
            problem = why
            if (why != null) return@launch
            putAway(clip)
            readStatus()
        }
    }

    private fun putAway(clip: VoiceClip) {
        answered += clip.id
        clips = clips?.filter { it.id != clip.id }
    }

    /** Paired with another Life, or none. */
    fun forget() {
        pairing++
        status = null
        olderComputer = null
        wakeSeeds = null
        clips = null
        problem = null
        confirming = null
        answered.clear()
    }

    private companion object {
        const val REFUSED = "Your computer couldn’t learn from that clip. Try again, or tap No to put it away."
    }
}
