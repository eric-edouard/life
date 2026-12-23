package com.ericedouard.life.dictation

/**
 * Whether the recognizer listens to the room instead of reading one recording: another microphone on, and nothing read, for a few
 * looks in a row. Android doesn't say whose microphone that is, so this only ends the hearing. What it says of this phone is `OnlyLive`'s.
 */
internal class LiveWatch(private val before: Int) {
    private var looks = 0
    /** Life's own microphone was on meanwhile, for the next field: this hearing tells nothing. */
    var isBlind = false
        private set

    /** `open`: the microphones on in the whole phone; `before`, as this hearing began. */
    fun look(read: Long, open: Int, isLifeOpen: Boolean): Boolean {
        if (isLifeOpen) isBlind = true
        looks = if (!isBlind && read == 0L && open > before) looks + 1 else 0
        return looks >= LOOKS
    }

    private companion object {
        /** 300 ms, at one look every 100. */
        const val LOOKS = 3
    }
}

/**
 * This phone's recognizer can't read a recording at all: known once two different ones ended with a microphone that went off as Life
 * let go of the recognizer. One could be another app's, closed at that moment. Kept as the build of Android it was seen on, since the
 * next one may do better; after the first, with that recording's hash.
 */
internal object OnlyLive {
    fun isKnown(kept: String?, build: String) = kept == build

    /** What is kept once `recording` ended so. */
    fun after(kept: String?, build: String, recording: Int): String {
        val once = "$build $recording"
        return if (kept == build || (kept != once && kept?.startsWith("$build ") == true)) build else once
    }
}
