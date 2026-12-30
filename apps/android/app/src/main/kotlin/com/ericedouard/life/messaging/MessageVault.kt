package com.ericedouard.life.messaging

import com.ericedouard.life.answers.WireInstant
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
import javax.crypto.Cipher
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** One pairing's private no-backup directory. Run on IO, switching to the foreground for the owner prompt only. */
internal class MessageVault(
    root: File,
    pairingId: String,
    testingKey: VaultKey? = null,
    private val approve: suspend (Cipher) -> Boolean,
) {
    @Serializable data class Row(val id: String, val kind: VaultMessage.Kind, val at: WireInstant, val network: String)
    @Serializable private class Stored(val row: Row, val sealed: String)

    private val scope = digest(pairingId.also { require(it.isNotBlank()) })
    private val directory = File(root, scope)
    private val key = testingKey ?: KeystoreVaultKey(scope)
    private val marker = File(directory, "enabled")
    private val writer = Mutex()
    private var period: UUID? = null
    private var enrollment: UUID? = null

    suspend fun ticket() = writer.withLock { period }

    suspend fun resume() = writer.withLock {
        if (period == null && marker.isFile) {
            check(marker.readText() == scope)
            period = UUID.randomUUID()
        }
    }

    suspend fun enable() {
        val attempt = UUID.randomUUID()
        val proof = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val (cipher, sealed) = writer.withLock {
            check(period == null)
            enrollment = attempt
            check(directory.isDirectory || directory.mkdirs())
            // Only explicit setup of an empty vault can create a key, including after interrupted enrollment.
            if (checkNotNull(directory.list()).isEmpty()) key.enroll()
            key.decryptor() to key.recipient().sealRecord(proof)
        }
        check(approve(cipher))
        writer.withLock {
            currentCoroutineContext().ensureActive()
            check(enrollment == attempt && MessageDigest.isEqual(cipher.openRecord(sealed), proof))
            replace(marker, scope)
            enrollment = null
            period = UUID.randomUUID()
        }
    }

    private fun stop() {
        period = null
        enrollment = null
        Files.deleteIfExists(marker.toPath())
    }

    suspend fun disable() = writer.withLock { stop() }

    suspend fun forget() = writer.withLock {
        stop()
        key.forget()
        check(!directory.exists() || directory.deleteRecursively())
    }

    private fun replace(file: File, text: String) {
        val next = File(directory, "next")
        try {
            next.writeText(text)
            Files.move(next.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            next.delete()
        }
    }

    private fun file(id: String): File {
        require(id.matches(Regex("[0-9a-f]{64}")))
        return File(directory, "$id.sealed")
    }

    private fun stored(id: String) = Json.decodeFromString<Stored>(file(id).readText()).also { check(it.row.id == id) }

    suspend fun rows() = writer.withLock {
        if (period == null) emptyList() else checkNotNull(directory.listFiles())
            .filter { it.extension == "sealed" }.map { stored(it.nameWithoutExtension).row }.sortedByDescending { it.at }
    }

    private fun row(message: VaultMessage): Row {
        val network = message.id.removePrefix("msg:").substringBefore('|')
        return Row(digest(scope + message.id), message.kind, message.at, network.takeIf { it in networks } ?: "chat")
    }

    private suspend fun save(message: VaultMessage, ticket: UUID) {
        val label = row(message)
        val output = file(label.id)
        if (!label.kind.isCopy && output.exists() && stored(label.id).row.kind.isCopy) return
        val sealed = key.recipient().sealRecord(Json.encodeToString(message).toByteArray())
        currentCoroutineContext().ensureActive()
        check(period == ticket)
        replace(output, Json.encodeToString(Stored(label, Base64.getEncoder().encodeToString(sealed))))
    }

    suspend fun capture(page: ChatPageRead, ticket: UUID) = writer.withLock {
        check(period == ticket)
        for (item in page.messages) VaultMessage.read(item, page)?.let { save(it, ticket) }
    }

    class Opened(val message: VaultMessage, val prepared: VaultRecovery.Record?)

    suspend fun open(label: Row, preserve: VaultRecovery? = null, current: suspend (String) -> ChatPageRead): Opened {
        val (ticket, record, cipher) = writer.withLock {
            Triple(checkNotNull(period), stored(label.id), key.decryptor())
        }
        check(approve(cipher))
        val original = writer.withLock {
            check(ticket == period && record.row == label)
            val bytes = cipher.openRecord(Base64.getDecoder().decode(record.sealed))
            try {
                Json.decodeFromString<VaultMessage>(bytes.decodeToString()).also { check(row(it) == label) }
            } finally {
                bytes.fill(0)
            }
        }
        val page = current(original.id)
        return writer.withLock {
            currentCoroutineContext().ensureActive()
            check(ticket == period && stored(label.id).sealed == record.sealed)
            val match = page.messages.single { it.id == original.id }
            val checked = checkNotNull(VaultMessage.read(match, page, preserve != null || label.kind.isCopy))
            if (preserve != null) {
                check(checked.chat == original.chat && checked.at == original.at)
                check(when (original.kind) {
                    VaultMessage.Kind.PhraseReference, VaultMessage.Kind.PhraseCopy -> checked.kind == VaultMessage.Kind.PhraseCopy
                    VaultMessage.Kind.KeyReference, VaultMessage.Kind.KeyCopy -> checked.kind == VaultMessage.Kind.KeyCopy
                    else -> checked.kind == original.kind
                })
                val prepared = preserve.seal(checked, java.time.Instant.now())
                save(checked, ticket)
                Opened(checked, prepared)
            } else {
                check(checked.matches(original))
                Opened(original, null)
            }
        }
    }

    companion object {
        // Called only after a definitive pairing load. A locked store cannot establish absence.
        fun sweep(root: File, keeping: String?, keyFor: (String) -> VaultKey = ::KeystoreVaultKey) {
            if (!root.exists()) return
            val keep = keeping?.let { digest(it.also { id -> require(id.isNotBlank()) }) }
            for (dir in checkNotNull(root.listFiles())) {
                if (dir.name == keep || !dir.name.matches(Regex("[0-9a-f]{64}")) ||
                    !dir.isDirectory || Files.isSymbolicLink(dir.toPath())
                ) continue
                keyFor(dir.name).forget()
                check(dir.deleteRecursively())
            }
        }

        private val networks = setOf("whatsapp", "telegram", "imessage", "signal", "messenger")
        private fun digest(text: String) = MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
    }
}
