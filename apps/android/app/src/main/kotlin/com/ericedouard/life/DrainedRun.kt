package com.ericedouard.life

import com.ericedouard.life.pendant.PendantStore

/**
 * One read's records on their way to the outbox, and how far the Omi may be advanced: one past the contiguous run of
 * ring numbers stored from the read's start, never across a hole and never past a record whose `store` failed.
 */
class DrainedRun(private val start: Long, private val store: (List<Pair<Long, ByteArray>>) -> Unit) {
    private var pending = mutableListOf<Pair<Long, ByteArray>>()
    private var end = start

    var stored = 0
        private set

    /** Where ADVANCE may go; null while nothing past the start is stored. */
    val advanceTo: Long? get() = end.takeIf { it > start }

    fun add(records: List<Pair<Long, ByteArray>>) {
        pending += records
    }

    /** Stores what is pending. If `store` throws, it stays pending and nothing moves. */
    fun flush() {
        if (pending.isEmpty()) return
        store(pending)
        for ((seq, _) in pending) if (seq == end) end++
        stored += pending.size
        pending = mutableListOf()
    }
}

/**
 * The read `info` opens, for the computer paired now: a cleared ring starts a new flash life first, and each record goes
 * to its own computer's file (`RingOwners`), never skipped, since ADVANCE could free a skipped one. `lastSeq` moves before
 * the append: a crash between the two leaves the records it can't vouch for with the computer they were read for.
 */
internal fun drainedRun(info: OmiRingInfo, computer: String?, store: PendantStore, outbox: Outbox): DrainedRun {
    if (info.startsNewLife(store.lastSeq, store.ringId)) store.newLife(info.ringId)
    val owners = store.ringOwners.reading(info.read, store.lastSeq, computer)
    store.ringOwners = owners
    val files = mutableMapOf<String?, Outbox.Drain>()
    return DrainedRun(info.read) { records ->
        store.lastSeq = maxOf(store.lastSeq, records.maxOf { it.first })
        for ((owner, own) in records.groupBy { owners.of(it.first) }) {
            files.getOrPut(owner) { outbox.drain(owner) }.append(own.map { (seq, record) -> store.lifeBase + seq to record })
        }
    }
}
