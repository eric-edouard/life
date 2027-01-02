package com.ericedouard.life.connector

/** Single source of truth for Android pendant-press copy across receipt, live notification, and thread. */
object PressWording {
    const val PRESSED = "Pendant button pressed"
    const val PRESSED_CHIP = "Pressed"
    const val PAUSED_CHIP = "Paused"
    const val WORKING = "Processing your request"
    const val PAUSED_NOTIFICATION = "Your pendant is paused"
    const val PAUSED_LINE = "Your pendant is paused, so Life didn’t hear you."
    const val RESUME_RECORDING = "Resume recording"
    const val RECORDING_AGAIN = "Recording again"
    const val HEARD_NOTHING = "Life heard nothing from your pendant."

    const val SPOKEN_CANCELLED_LINE = "Hey Life was heard, but you cancelled it."
    const val SPOKEN_NO_REQUEST_LINE = "Hey Life was heard, with no request for Life."

    /** True when `text` is the host's fixed paused sentence (tolerant of straight or curly apostrophe). */
    fun isFixedPausedAnswer(text: String?): Boolean {
        val normalized = text?.trim()?.replace('\'', '’') ?: return false
        return normalized == PAUSED_LINE
    }

    /** True when `line` is one of the calm spoken-wake dismissal lines that should not count as a failure. */
    fun isCalmWakeDismissal(line: String): Boolean {
        val trimmed = line.trim()
        return trimmed == SPOKEN_CANCELLED_LINE || trimmed == SPOKEN_NO_REQUEST_LINE
    }
}
