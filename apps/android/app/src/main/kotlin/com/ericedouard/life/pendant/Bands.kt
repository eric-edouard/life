package com.ericedouard.life.pendant

/** The active flash life's band and the highest band ever given out: a new life or a re-band takes the next one, so no
 * two share a band. */
data class Bands(val life: Long, val highest: Long) {
    fun newLife() = (highest + 1).let { Bands(it, it) }

    /**
     * A 409 at `conflict`: the band after `highest`, for it and the later pages of its band (`Uploader.rebanded`), and
     * the bands after. A conflict in the active life means its ring was cleared unseen or a reinstall forgot the band:
     * the life moves too, and the ring's next records follow. One in an older life (a queued ring before a new ring id)
     * moves alone: the active ring keeps its life, and its id with it.
     */
    fun rebanded(conflict: Long): Pair<Bands, Long> {
        val band = highest + 1
        return Bands(if (Band.of(conflict) == life) band else life, band) to Band.base(band)
    }
}

/** Page indices are a band, the flash life, times 2^40 plus the ring number, as on the iPhone (`SourceStore`). */
object Band {
    private const val BITS = 40

    fun base(life: Long) = life shl BITS

    fun of(page: Long) = page shr BITS

    fun seq(page: Long) = page and (1L shl BITS) - 1
}
