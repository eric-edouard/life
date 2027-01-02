package com.ericedouard.life.signin

import com.ericedouard.life.connector.CodeSaves
import com.ericedouard.life.connector.LifeError
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

internal class VaultRow(
    val phone: VaultItem?,
    val computer: VaultItem?,
    val revision: String?,
    val duplicate: Boolean,
) {
    val item = requireNotNull(phone ?: computer)
    val synced = phone != null && computer != null && phone.matches(computer)
    val unavailable = item is VaultItem.Card && (item.year !in 2000..2099 ||
        PaymentCard.of(item.number, item.holder, item.payment().expiry.toString(), item.code, Instant.now()) == null)
    val isNew = !unavailable && !duplicate && (phone == null || computer == null)
}

/** One foreground comparison and atomic snapshot writer. Every write replaces the full remote snapshot with live records only. */
internal class VaultSync(
    private val saved: SavedLogins,
    private var key: VaultItemsKey,
    enrolling: Boolean,
    private val isPaired: () -> Boolean,
    private val read: suspend () -> CodeSaves?,
    private val replace: suspend (expected: CodeSaves?, replacement: CodeSaves) -> Unit,
) {
    private var hasComputerCopy = !enrolling

    val activeKey: VaultItemsKey get() = key

    /** Tracks an unresolved write so a lost reply can be reconciled or safely retried while both keys remain accessible. */
    class PendingWrite(
        val expected: CodeSaves?,
        val replacement: CodeSaves,
        val previousKey: VaultItemsKey,
        val nextKey: VaultItemsKey,
        val kind: Kind,
    ) {
        enum class Kind { Change, Rotate, Reset }
    }

    sealed interface PendingResolution {
        class Committed(val comparison: Comparison) : PendingResolution
        class CanRetry(val pending: PendingWrite) : PendingResolution
        /** Remote snapshot diverged from both expected and replacement: keep both keys on screen until explicit reload/leave. */
        class NeedsReload(val pending: PendingWrite) : PendingResolution
    }

    var pending: PendingWrite? = null
        private set

    class Comparison(
        val local: SavedLogins.Snapshot,
        val opened: List<VaultItem>,
        val remote: CodeSaves?,
        val remoteRecords: List<OpenedRecord>,
        val rows: List<VaultRow>,
    )

    private suspend fun guard() {
        currentCoroutineContext().ensureActive()
        if (!isPaired()) throw VaultProblem("Connect to your paired computer and try again.")
    }

    private suspend fun verifyPhone(local: SavedLogins.Snapshot) {
        guard()
        if (withContext(Dispatchers.IO) { saved.snapshot() } != local) changed()
        guard()
    }

    private fun changed(): Nothing = throw VaultProblem("Your Vault changed. Compare again.")

    private suspend fun verify(shown: Comparison) {
        guard()
        val latest = read()
        if (!sameSnapshot(latest, shown.remote)) changed()
        verifyPhone(shown.local)
    }

    suspend fun compare(previous: Comparison? = null): Comparison = compare(previous?.local, previous?.opened)

    private suspend fun compare(prior: SavedLogins.Snapshot?, cached: List<VaultItem>?): Comparison {
        guard()
        val remote = read()
        if (remote == null && hasComputerCopy) throw VaultProblem("The computer copy is missing. Lock Vault and check your pairing.")
        if (remote != null) hasComputerCopy = true
        val remoteRecords = withContext(Dispatchers.Default) { key.openRecords(remote) }
        guard()
        val local = withContext(Dispatchers.IO) { saved.snapshot() }
        val opened = if (prior == local && cached != null) cached else saved.openForSync(local)
        verifyPhone(local)
        val phone = opened.associateBy { it.identity }
        require(phone.size == opened.size)
        val groups = remoteRecords.groupBy { it.item.identity }
        val rows = buildList {
            for ((identity, copies) in groups) {
                for (openedRecord in copies) {
                    add(VaultRow(phone[identity], openedRecord.item, openedRecord.record.id, copies.size > 1))
                }
            }
            for (item in opened) if (item.identity !in groups) add(VaultRow(item, null, null, false))
        }
        return Comparison(local, opened, remote, remoteRecords, rows)
    }

    enum class Action { SyncNew, Upload, Import, Delete }

    suspend fun apply(shown: Comparison, action: Action, row: VaultRow? = null): Comparison {
        check(pending == null) { "Resolve the pending update before making another change." }
        val selected = if (action == Action.SyncNew) shown.rows.filter { it.isNew } else listOf(requireNotNull(row))
        require(selected.isNotEmpty() && if (action == Action.SyncNew) row == null else row != null && row in shown.rows)
        require(action == Action.Delete || selected.none { it.unavailable })
        verify(shown)
        val imports = when (action) {
            Action.SyncNew -> selected.mapNotNull { it.computer }
            Action.Import -> listOf(requireNotNull(selected.single().computer))
            else -> emptyList()
        }
        var local = shown.local
        var opened = shown.opened
        if (imports.isNotEmpty()) {
            val card = row?.phone as? VaultItem.Card
            val replacing = card?.let { shown.local.cards[shown.opened.indexOf(it) - shown.local.logins.size] }
            local = saved.importForSync(shown.local, imports, replacing) { verify(shown) }
            // Reuse only values from this authenticated write, in the order the protected store committed.
            val logins = (shown.opened + imports).filterIsInstance<VaultItem.Login>().associateBy { it.site to it.account }
            opened = local.logins.map { logins.getValue(it.site to it.account) } +
                shown.opened.filterIsInstance<VaultItem.Card>().filterNot { it === card } + imports.filterIsInstance<VaultItem.Card>()
        }
        val removeIds = mutableSetOf<String>()
        val addItems = mutableListOf<VaultItem>()
        when (action) {
            Action.SyncNew -> for (entry in selected) {
                if (entry.phone != null) addItems += entry.phone
            }
            Action.Upload -> {
                val entry = selected.single()
                entry.revision?.let(removeIds::add)
                addItems += requireNotNull(entry.phone)
            }
            Action.Delete -> removeIds += requireNotNull(selected.single().revision)
            Action.Import -> Unit
        }
        if (removeIds.isEmpty() && addItems.isEmpty()) return compare(local, opened)

        // Preserve every untouched authenticated live record (id + ciphertext + order), including duplicates and unsupported cards.
        val nextRecords = buildList {
            for (existing in shown.remoteRecords) {
                if (existing.record.id !in removeIds) add(existing.record)
            }
            for (item in addItems) add(key.seal(item))
        }
        val replacement = CodeSaves(key.vault, nextRecords, emptyList())
        verifyPhone(local)
        val write = PendingWrite(shown.remote, replacement, key, key, PendingWrite.Kind.Change)
        sendPending(write)
        return compare(local, opened)
    }

    /** Re-seals all live authenticated records (including duplicates and unsupported/expired cards) under `newKey`. */
    suspend fun rotate(shown: Comparison, newKey: VaultItemsKey): Comparison {
        check(pending == null) { "Resolve the pending update before rotating your key." }
        require(shown.remote != null) { "No computer Vault exists yet to rotate." }
        verify(shown)
        val reSealed = withContext(Dispatchers.Default) {
            shown.remoteRecords.map { newKey.seal(it.item) }
        }
        val replacement = CodeSaves(newKey.vault, reSealed, emptyList())
        val write = PendingWrite(shown.remote, replacement, key, newKey, PendingWrite.Kind.Rotate)
        sendPending(write)
        return compare(shown.local, shown.opened)
    }

    /** Destructive reset of the computer copy bound to the exact snapshot shown; never touches local phone items. */
    suspend fun resetComputer(expectedRemote: CodeSaves, newKey: VaultItemsKey): Comparison {
        check(pending == null) { "Resolve the pending update before resetting." }
        guard()
        val replacement = CodeSaves(newKey.vault, emptyList(), emptyList())
        val write = PendingWrite(expectedRemote, replacement, key, newKey, PendingWrite.Kind.Reset)
        sendPending(write)
        return compare()
    }

    private suspend fun sendPending(write: PendingWrite) {
        pending = write
        try {
            replace(write.expected, write.replacement)
            key = write.nextKey
            hasComputerCopy = true
            pending = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            // HTTP 413 and client-side size cap are definite refusals: clear pending so Review stays usable.
            if (isDefiniteFullRefusal(e)) pending = null
            throw e
        }
    }

    /** Resolves a lost reply: exact replacement commits, exact old state permits retry, anything else keeps both keys visible (`NeedsReload`). */
    suspend fun resolvePending(previous: Comparison? = null): PendingResolution {
        val write = checkNotNull(pending) { "No pending update to resolve." }
        guard()
        val latest = read()
        return when {
            sameSnapshot(latest, write.replacement) -> {
                withContext(Dispatchers.Default) { write.nextKey.openRecords(latest) }
                key = write.nextKey
                hasComputerCopy = true
                pending = null
                PendingResolution.Committed(compare(previous))
            }
            sameSnapshot(latest, write.expected) -> PendingResolution.CanRetry(write)
            else -> PendingResolution.NeedsReload(write)
        }
    }

    /** Retries a pending write only when the remote still matches its exact expected snapshot; keeps both keys on divergence. */
    suspend fun retryPending(previous: Comparison? = null): PendingResolution {
        val write = checkNotNull(pending) { "No pending update to retry." }
        guard()
        val latest = read()
        if (sameSnapshot(latest, write.replacement)) {
            withContext(Dispatchers.Default) { write.nextKey.openRecords(latest) }
            key = write.nextKey
            hasComputerCopy = true
            pending = null
            return PendingResolution.Committed(compare(previous))
        }
        if (!sameSnapshot(latest, write.expected)) {
            return PendingResolution.NeedsReload(write)
        }
        sendPending(write)
        return PendingResolution.Committed(compare(previous))
    }

    fun clearPending() {
        pending = null
    }
}

internal fun isDefiniteFullRefusal(error: Throwable): Boolean =
    (error is LifeError.Failed && error.status == 413) ||
        (error is VaultProblem && error.words == VAULT_FULL_MESSAGE)
