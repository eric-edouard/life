package com.ericedouard.life.connection

import com.ericedouard.life.answers.WireInstant
import java.time.Instant
import java.util.Locale
import kotlinx.serialization.Serializable
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError

/** A code that approves one other app, once (`MintedPairingCode.swift`). */
@Serializable data class MintedPairingCode(val code: String, val expiresAt: WireInstant) {
    /** What is left of it at `now`, as `m:ss`; null once it expired. */
    fun left(now: Instant): String? {
        val seconds = (expiresAt.toEpochMilli() - now.toEpochMilli() + 999) / 1000
        return if (seconds <= 0) null else "%d:%02d".format(Locale.ROOT, seconds / 60, seconds % 60)
    }
}

/** His tap: a new code, good for 5 minutes, in place of any other (`mint_pairing_code`). It never lets in a phone. */
suspend fun LifeAPI.mintPairingCode(): MintedPairingCode {
    val text = call("mint_pairing_code", isChange = true)
    return failingAsLifeError { LifeAPI.json.decodeFromString(text) }
}
