package com.ericedouard.life.pendant

/** What an Omi's firmware version means for its recordings (the iPhone's `OmiFirmware` and `OmiFirmwareUpdate`, `docs/voice/research/omi.md`). */
object OmiFirmware {
    /** Older than the ring (3.0.20): it connects and never answers. */
    fun isTooOld(revision: String?) = version(revision)?.let { it < Version(3, 0, 20) } ?: false

    /** It erases a record as soon as Bluetooth delivered it (3.0.21 to 3.0.23), before the phone stored it. */
    fun freesOnDelivery(revision: String?) = version(revision)?.let { it >= Version(3, 0, 21) && it < Version(3, 0, 24) } ?: false

    /** Some units on 3.0.20 and 3.0.21 can't install an update, and nothing tells which (`OmiFirmwareUpdate.skippedRevisions`). */
    fun cantUpdateWirelessly(model: String?, revision: String?): Boolean {
        val isCv1 = model.isNullOrBlank() || model.trim { it <= ' ' } == "Omi CV 1"
        return isCv1 && version(revision)?.let { it >= Version(3, 0, 20) && it <= Version(3, 0, 21) } ?: false
    }

    /** "3.0.24" of "v3.0.24-beta"; null when it reads as no version. */
    fun words(revision: String?): String? = version(revision)?.let { "${it.major}.${it.minor}.${it.patch}" }

    private data class Version(val major: Int, val minor: Int, val patch: Int) : Comparable<Version> {
        override fun compareTo(other: Version) = compareValuesBy(this, other, { it.major }, { it.minor }, { it.patch })
    }

    private fun version(revision: String?): Version? {
        val parts = Regex("""\d+(\.\d+)+""").find(revision.orEmpty())?.value?.split('.')?.map { it.toIntOrNull() ?: return null } ?: return null
        return Version(parts[0], parts[1], parts.getOrElse(2) { 0 })
    }
}

class FirmwareTooOld(val version: String) : Exception("firmware $version has no ring")
