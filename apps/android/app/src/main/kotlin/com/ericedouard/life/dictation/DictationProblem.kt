package com.ericedouard.life.dictation

/** Why the phone's own recognizer brought no words. It never falls back to a recognizer that sends audio away. */
class PhoneSpeechError(val why: Why) : Exception(why.name) {
    enum class Why {
        NoRecognizer,
        /** Its recognizer opens the microphone itself instead of reading the recording: Life doesn't use it. */
        OnlyLive,
        /** A microphone came on with it, and is still on after Life let go of it: its own, or another app's. */
        StillListening,
        NoLanguage,
        /** It knows his language, which is not on the phone. Life never downloads it. */
        LanguageMissing,
        Silent,
        Failed,
    }
}

/** Why the computer brought no words. */
sealed class ComputerSpeechError(message: String) : Exception(message) {
    /** Nothing reached its paid step, or its answer was lost on the way: it answers the same recording again from its
     * first hearing, so the same one may go again. */
    class NotReached : ComputerSpeechError("Not reached")

    /** It answered no, with its reason. */
    class Refused(val status: Int, val code: String?, val reason: String) : ComputerSpeechError(reason)

    /** Its speech service is busy or off: nothing was heard or billed. */
    val isBusy get() = this is Refused && status == 503 && code == "identity_busy"
}

/** The phone couldn't hear him, and the computer asked instead failed too: the field says the computer's reason. */
class ComputerAskedError(override val cause: ComputerSpeechError) : Exception(cause)

/** Why a run could not open the microphone. */
class DictationStartError(val problem: DictationProblem) : Exception(problem.line)

/** Why the last press brought no words, said on the field's top line, and what may fix it, besides trying the recording
 * held again (`Dictation.hasRecording`). */
sealed class DictationProblem(val line: String, vararg val fixes: Fix) {
    enum class Fix(val says: String) {
        SpeakAgain("Speak again"),
        OpenSettings("Open Settings"),
        /** Opens where he picks who hears him: nothing switches by itself. */
        UseComputer("Use my computer"),
        /** Android's own page for the languages on the phone. */
        LanguageSettings("Android’s languages"),
    }

    data object Refused : DictationProblem("Life cannot use the microphone.", Fix.OpenSettings)
    data object Busy : DictationProblem("The microphone is busy. Try again after your call.")
    data object NotStarted : DictationProblem("Dictation could not start. Try again.")

    data object NoRecognizer : DictationProblem("This phone can’t write what you say by itself.", Fix.UseComputer)
    data object OnlyLive : DictationProblem("This phone’s own dictation can’t read a recording, so Life can’t use it.", Fix.UseComputer)
    data object StillListening : DictationProblem("A microphone stayed on after this phone’s own dictation. If no other app uses it, restart your phone.", Fix.UseComputer)
    data object NoLanguage : DictationProblem("This phone can’t write your language by itself.", Fix.UseComputer)
    data object LanguageMissing : DictationProblem("Your language isn’t on this phone for dictation.", Fix.UseComputer, Fix.LanguageSettings)

    data object NotWritten : DictationProblem("Not written. Please say it again.", Fix.SpeakAgain)
    data object NotWrittenSaved : DictationProblem("Not written. Your recording is saved.")
    data object PhoneSilent : DictationProblem("This phone took too long to write it.")
    data object NotReached : DictationProblem("Your computer did not answer.")
    data class ComputerFailed(val reason: String) : DictationProblem("Your computer could not write it: $reason.")

    companion object {
        /** What `error` means for a recording that is held. */
        fun of(error: Exception): DictationProblem = when (error) {
            is DictationStartError -> error.problem
            is ComputerAskedError -> when (val cause = error.cause) {
                is ComputerSpeechError.Refused -> if (cause.reason.isBlank()) NotWrittenSaved else ComputerFailed(cause.reason)
                is ComputerSpeechError.NotReached -> NotReached
            }
            is ComputerSpeechError -> if (error is ComputerSpeechError.NotReached || error.isBusy) NotReached else NotWrittenSaved
            is PhoneSpeechError -> when (error.why) {
                PhoneSpeechError.Why.NoRecognizer -> NoRecognizer
                PhoneSpeechError.Why.OnlyLive -> OnlyLive
                PhoneSpeechError.Why.StillListening -> StillListening
                PhoneSpeechError.Why.NoLanguage -> NoLanguage
                PhoneSpeechError.Why.LanguageMissing -> LanguageMissing
                PhoneSpeechError.Why.Silent -> PhoneSilent
                PhoneSpeechError.Why.Failed -> NotWrittenSaved
            }
            else -> NotWrittenSaved
        }
    }
}
