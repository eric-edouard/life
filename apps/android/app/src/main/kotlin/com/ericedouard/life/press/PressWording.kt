package com.ericedouard.life.press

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

    /** True when `text` is the host's fixed paused sentence (tolerant of straight or curly apostrophe). */
    fun isFixedPausedAnswer(text: String?): Boolean {
        val normalized = text?.trim()?.replace('\'', '’') ?: return false
        return normalized == PAUSED_LINE
    }
}
