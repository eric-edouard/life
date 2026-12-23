package com.ericedouard.life.pairing

import com.ericedouard.life.maclink.Seal

/** Flips every bit. `isBusy` fails as a Keystore that does not answer now, `isBroken` as a key that fails for good. */
class FlipSeal(var isBusy: Boolean = false, var isBroken: Boolean = false) : Seal {
    override fun close(open: ByteArray) = flip(open)
    override fun open(sealed: ByteArray) = flip(sealed)
    override fun drop() { isBroken = false }
    override fun doesAnotherWork() = !isBusy

    private fun flip(bytes: ByteArray): ByteArray {
        check(!isBusy) { "busy" }
        check(!isBroken) { "broken" }
        return ByteArray(bytes.size) { bytes[it].toInt().inv().toByte() }
    }
}
