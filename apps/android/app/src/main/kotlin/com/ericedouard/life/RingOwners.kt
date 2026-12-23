package com.ericedouard.life

import kotlinx.serialization.Serializable

/**
 * Which computer each record still on the Omi belongs to, by ring number. An interrupted drain frees nothing on custody
 * firmware, so the next one reads its records again: up to the newest one stored before he paired with another computer,
 * they stay the former computer's (`former`, oldest first); everything after is `current`'s. A null computer is none: its
 * records wait for his word (`Outbox`).
 */
@Serializable
data class RingOwners(val former: List<Former> = emptyList(), val current: String? = null) {
    /** The records up to `last` are `computer`'s. */
    @Serializable
    data class Former(val last: Long, val computer: String?)

    /** As a read from `read` begins for `computer`, with `lastSeq` the newest record stored: what the ring no longer
     * holds is forgotten. */
    fun reading(read: Long, lastSeq: Long, computer: String?) = RingOwners(
        (if (computer == current) former else former + Former(lastSeq, current)).filter { it.last >= read },
        computer,
    )

    fun of(seq: Long): String? = (former.firstOrNull { seq <= it.last } ?: return current).computer

    /** His word: what belongs to a computer `whose` holds for is `to`'s. */
    fun claimed(to: String, whose: (String?) -> Boolean): RingOwners {
        fun owner(computer: String?) = if (whose(computer)) to else computer
        return RingOwners(former.map { it.copy(computer = owner(it.computer)) }, owner(current))
    }
}
