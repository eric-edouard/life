package com.ericedouard.life.signin

import com.ericedouard.life.messaging.CodeSaves
import java.time.Instant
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

/** One foreground comparison. The encrypted local entries and remote revisions are the action preconditions. */
internal class VaultSync(
    private val saved: SavedLogins,
    private val key: VaultItemsKey,
    enrolling: Boolean,
    private val isPaired: () -> Boolean,
    private val read: suspend () -> CodeSaves?,
    private val change: suspend (CodeSaves.Change) -> Unit,
) {
    private var hasComputerCopy = !enrolling

    class Comparison(
        val local: SavedLogins.Snapshot,
        val opened: List<VaultItem>,
        val remote: CodeSaves?,
        val rows: List<VaultRow>,
    )

    private suspend fun guard() {
        currentCoroutineContext().ensureActive()
        if (!isPaired()) throw VaultProblem("Your pairing changed. Open Vault sync again.")
    }

    private suspend fun verifyPhone(local: SavedLogins.Snapshot) {
        guard()
        if (withContext(Dispatchers.IO) { saved.snapshot() } != local) changed()
        guard()
    }

    private fun changed(): Nothing = throw VaultProblem("Your Vault changed. Compare again before choosing a copy.")

    private suspend fun verify(shown: Comparison) {
        guard()
        val latest = read()
        if (latest?.vault != shown.remote?.vault || latest?.records != shown.remote?.records || latest?.deleted != shown.remote?.deleted) changed()
        verifyPhone(shown.local)
    }

    suspend fun compare(previous: Comparison? = null): Comparison = compare(previous?.local, previous?.opened)

    private suspend fun compare(prior: SavedLogins.Snapshot?, cached: List<VaultItem>?): Comparison {
        guard()
        val remote = read()
        if (remote == null && hasComputerCopy) throw VaultProblem("The computer copy is missing. Lock Vault and check your pairing.")
        if (remote != null) hasComputerCopy = true
        val computer = withContext(Dispatchers.Default) { key.open(remote) }
        guard()
        val local = withContext(Dispatchers.IO) { saved.snapshot() }
        val opened = if (prior == local && cached != null) cached else saved.openForSync(local)
        verifyPhone(local)
        val phone = opened.associateBy { it.identity }
        require(phone.size == opened.size)
        val groups = computer.entries.groupBy { it.value.identity }
        val rows = buildList {
            for ((identity, copies) in groups) {
                for ((id, item) in copies) add(VaultRow(phone[identity], item, id, copies.size > 1))
            }
            for (item in opened) if (item.identity !in groups) add(VaultRow(item, null, null, false))
        }
        return Comparison(local, opened, remote, rows)
    }

    enum class Action { SyncNew, Upload, Import, Delete }

    suspend fun apply(shown: Comparison, action: Action, row: VaultRow? = null): Comparison {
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
        val uploads = when (action) {
            Action.SyncNew -> selected.filter { it.phone != null }
            Action.Import -> emptyList()
            else -> selected
        }
        for (entry in uploads) {
            val item = if (action == Action.Delete) VaultItem.Deleted(requireNotNull(entry.revision)) else requireNotNull(entry.phone)
            val record = key.seal(item)
            verifyPhone(local)
            change(CodeSaves.Change(key.vault, record, entry.revision, create = true.takeUnless { hasComputerCopy }))
            hasComputerCopy = true
        }
        return compare(local, opened)
    }
}
