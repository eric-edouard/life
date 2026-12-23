package com.ericedouard.life.share

import android.content.Intent
import android.net.Uri
import androidx.core.content.IntentCompat

/** What a share from another app holds: words, files, or both. */
class Shared(val words: String?, val files: List<Uri>) {
    val isEmpty: Boolean get() = words == null && files.isEmpty()

    companion object {
        fun isOne(intent: Intent) = intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE

        /** Another app wrote it: one that cannot be read holds nothing. */
        fun of(intent: Intent): Shared = runCatching {
            Shared(
                intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()?.ifEmpty { null },
                if (intent.action == Intent.ACTION_SEND_MULTIPLE) IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty().filterNotNull()
                else listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)),
            )
        }.getOrElse { Shared(null, emptyList()) }
    }
}
