package com.ericedouard.life.dictation

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf

/** What gives his computer its speech service, when it said it has none. Settings hands it to the fields. */
interface SpeechSetup {
    /** The computer itself says a step is left. Null while its settings are unread. */
    val isLeft: Boolean?

    /** Reads what is left again each time he comes back to the field, and does nothing else by itself. */
    @Composable fun KeepRead()

    /** The step Settings has for it. A sheet, never a page: leaving the page would drop a recording only this field holds. */
    @Composable fun Sheet(close: () -> Unit)
}

/** None: a field offers Try again alone. */
internal val LocalSpeechSetup = staticCompositionLocalOf<SpeechSetup?> { null }

/** "Set up" takes the place of Try again only for a computer with no speech service and a step left. */
internal fun Dictation.Problem.offersSetup(isLeft: Boolean?): Boolean = this is Dictation.Problem.HostOff && isLeft == true

/** What the field says. Set up meanwhile, the saved recording is simply one to try again. Unread, the computer's own reason stands. */
internal fun Dictation.Problem.shownLine(isLeft: Boolean?): String =
    if (this is Dictation.Problem.HostOff && isLeft == false) Dictation.Problem.NotWrittenRetry(audio).line else line
