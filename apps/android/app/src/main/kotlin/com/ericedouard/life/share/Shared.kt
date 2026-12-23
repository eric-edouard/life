package com.ericedouard.life.share

import android.content.Intent
import android.os.BadParcelableException

/** What a share from another app holds that Life takes, and why something of it stayed out. */
class Shared(val words: String?, val leftOut: String?) {
    companion object {
        /** Another app wrote it: extras that cannot be read hold nothing. */
        fun of(intent: Intent) = try {
            of(intent.getCharSequenceExtra(Intent.EXTRA_TEXT), hasFile = intent.hasExtra(Intent.EXTRA_STREAM))
        } catch (_: BadParcelableException) {
            of(null, hasFile = false)
        }

        /** A text file is shared under the same type as words, with no words. */
        fun of(text: CharSequence?, hasFile: Boolean): Shared {
            val words = text?.toString()?.trim()?.ifEmpty { null }
            return Shared(
                words,
                when {
                    hasFile -> "Life can’t take files on Android yet."
                    words == null -> "There was nothing Life can take."
                    else -> null
                },
            )
        }
    }
}
