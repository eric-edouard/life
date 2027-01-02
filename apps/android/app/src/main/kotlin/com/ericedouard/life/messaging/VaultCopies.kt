package com.ericedouard.life.messaging

import com.ericedouard.life.connector.CodeSaves

import com.ericedouard.life.connector.LifeError
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Base64
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Stored in noBackupFilesDir outside the pairing's disposable linked rows. */
@Serializable
internal class VaultCopies private constructor(
    private val wrapped: String,
    private var state: CodeSaves,
    var labels: Map<String, MessageVault.Row> = emptyMap(),
    private var change: CodeSaves.Change? = null,
    private var cancellation: CodeSaves.Change? = null,
) {
    val saves get() = state
    val pending get() = change
    val cancelling get() = cancellation

    // A different vault on the same computer rules out a committed first save.
    fun canAdopt(sameComputer: Boolean) = change == null && state.records.isEmpty() &&
        state.deleted.isEmpty() && labels.isEmpty() && (cancellation == null || (sameComputer && cancellation?.remove == null))

    companion object {
        fun read(file: File) = Json.decodeFromString<VaultCopies>(file.readText())

        fun enroll(recovery: VaultRecovery, key: VaultKey, file: File, sameComputer: Boolean = false): VaultCopies {
            if (file.exists()) read(file).let { check(it.canAdopt(sameComputer) && it.saves.vault != recovery.identity) }
            key.enroll()
            val wrapped = key.recipient().sealRecord(recovery.code.toByteArray())
            val copies = VaultCopies(Base64.getEncoder().encodeToString(wrapped), CodeSaves(recovery.identity, emptyList(), emptyList()))
            copies.unlock(key)
            copies.write(file)
            return copies
        }
    }

    fun unlock(key: VaultKey): VaultRecovery {
        val bytes = key.decryptor().openRecord(Base64.getDecoder().decode(wrapped))
        return try {
            VaultRecovery.from(bytes.decodeToString()).also { check(it.identity == state.vault) }
        } finally {
            bytes.fill(0)
        }
    }

    fun write(file: File) {
        val folder = checkNotNull(file.parentFile)
        check(folder.isDirectory || folder.mkdirs())
        val next = File.createTempFile("copies", ".tmp", folder)
        try {
            next.writeText(Json.encodeToString(this))
            Files.move(next.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            next.delete()
        }
    }

    fun prepare(record: VaultRecovery.Record, replacing: String?, recovery: VaultRecovery) {
        check(change == null && cancellation == null && state.vault == recovery.identity && record.id !in state.deleted && state.records.none { it.id == record.id })
        val next = recovery.restore(record).message
        if (replacing != null) {
            val prior = state.records.single { it.id == replacing }
            check(recovery.restore(prior.decoded()).message.id == next.id)
        }
        change = CodeSaves.Change(state.vault, record.toCodeSaveRecord(), replacing)
    }

    fun remove(id: String) {
        if (change?.save?.id == id) {
            cancellation = change
            change = null
            return
        }
        check(state.records.any { it.id == id })
        labels = labels - id
        state = CodeSaves(state.vault, state.records.filterNot { it.id == id }, state.deleted + id)
    }

    // Write this state before sending. Only an exact readback confirms a save.
    fun reconcile(remote: CodeSaves?, recovery: VaultRecovery): List<CodeSaves.Change> {
        val vault = state.vault
        val host = remote ?: CodeSaves(vault, emptyList(), emptyList())
        val ids = host.records.map { it.id } + host.deleted
        check(vault == recovery.identity && host.vault == vault && ids.distinct().size == ids.size &&
            ids.all { it.matches(Regex("[0-9a-f]{32}")) })
        val deleted = (state.deleted + host.deleted).toSet()
        labels = labels - deleted
        state = CodeSaves(vault, state.records.filterNot { it.id in deleted }, deleted.toList())
        val records = state.records.associateBy { it.id }.toMutableMap()
        for (record in host.records) {
            if (record.id in deleted) continue
            val local = records[record.id]
            if (local == null) {
                recovery.restore(record.decoded())
                records[record.id] = record
            } else check(record == local)
        }
        val changes = (deleted - host.deleted.toSet()).map { CodeSaves.Change(vault, remove = it) }.toMutableList()
        val present = host.records.map { it.id }.toSet()
        for (record in state.records) if (record.id !in present) changes.add(CodeSaves.Change(vault, record))
        (cancellation ?: change)?.let { pending ->
            val save = checkNotNull(pending.save)
            if (save.id in records) check(records[save.id] == save && (pending.remove == null || pending.remove in deleted))
            when {
                save.id in deleted || save.id in records -> {
                    change = null
                    cancellation = null
                }
                cancellation != null -> changes.add(CodeSaves.Change(vault, remove = save.id, unlessCommitted = true))
                pending.remove !in deleted -> {
                    changes.add(pending)
                }
            }
        }
        state = CodeSaves(vault, records.values.toList(), state.deleted)
        return changes
    }
}

internal suspend fun VaultCopies.sync(
    file: File,
    recovery: VaultRecovery,
    read: suspend () -> CodeSaves?,
    send: suspend (CodeSaves.Change) -> Unit,
) {
    write(file)
    repeat(2) { attempt ->
        currentCoroutineContext().ensureActive()
        val host = read()
        currentCoroutineContext().ensureActive()
        val changes = try {
            reconcile(host, recovery)
        } finally {
            // Keep known deletions even when another incoming record fails validation.
            write(file)
        }
        if (changes.isEmpty()) return
        check(attempt == 0)
        for (change in changes) {
            currentCoroutineContext().ensureActive()
            try {
                send(change)
            } catch (e: LifeError.Failed) {
                // A concurrent save may have won. Resolve it from the readback.
                if (change.unlessCommitted != true || e.status != 409) throw e
            }
        }
    }
}

internal fun VaultRecovery.Record.toCodeSaveRecord(): CodeSaves.Record =
    CodeSaves.Record(id, Base64.getEncoder().encodeToString(sealed))

internal fun CodeSaves.Record.decoded(): VaultRecovery.Record =
    VaultRecovery.Record(id, Base64.getDecoder().decode(sealed))
