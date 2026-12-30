package com.ericedouard.life.messaging

import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.connector.LifeError
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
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
    private val approve: suspend (Boolean) -> Boolean,
) {
    @Serializable data class Row(val id: String, val kind: VaultMessage.Kind, val at: WireInstant, val network: String,
        val chat: String, val person: String?)
    @Serializable private class Evidence(val message: VaultMessage, val person: String?, val verified: WireInstant)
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
        val sealed = writer.withLock {
            check(period == null)
            enrollment = attempt
            check(directory.isDirectory || directory.mkdirs())
            // Only explicit setup of an empty vault can create a key, including after interrupted enrollment.
            if (checkNotNull(directory.list()).isEmpty()) key.enroll()
            key.recipient().sealRecord(proof)
        }
        check(approve(true))
        writer.withLock {
            currentCoroutineContext().ensureActive()
            check(enrollment == attempt && MessageDigest.isEqual(key.decryptor().openRecord(sealed), proof))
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

    fun identifier(ref: String) = digest(scope + ref)

    fun row(message: VaultMessage, person: String?): Row {
        val network = message.id.removePrefix("msg:").substringBefore('|')
        return Row(digest(scope + message.id), message.kind, message.at, network.takeIf { it in networks } ?: "chat",
            digest(scope + message.chat), person?.let { digest(scope + it) })
    }

    suspend fun invalidate(refs: Set<String>) = writer.withLock {
        if (!directory.exists() || refs.isEmpty()) return@withLock
        if (period != null) period = UUID.randomUUID()
        val ids = refs.map { digest(scope + it) }.toSet()
        for (entry in checkNotNull(directory.listFiles())) {
            if (entry.extension != "sealed") continue
            val row = stored(entry.nameWithoutExtension).row
            if (row.id in ids || row.chat in ids || row.person in ids) Files.delete(entry.toPath())
        }
    }

    private suspend fun save(message: VaultMessage, person: String?, ticket: UUID) {
        val label = row(message, person)
        val output = file(label.id)
        val evidence = Evidence(message, person, java.time.Instant.now())
        val sealed = key.recipient().sealRecord(Json.encodeToString(evidence).toByteArray())
        currentCoroutineContext().ensureActive()
        check(period == ticket)
        replace(output, Json.encodeToString(Stored(label, Base64.getEncoder().encodeToString(sealed))))
    }

    suspend fun capture(page: ChatPageRead, ticket: UUID) = writer.withLock {
        check(period == ticket)
        for (item in page.messages) {
            val message = VaultMessage.read(item, page)
            if (message == null) Files.deleteIfExists(file(digest(scope + item.id)).toPath())
            else save(message, page.chat.personNotify?.person, ticket)
        }
    }

    class Opened(val message: VaultMessage, val prepared: VaultRecovery.Record?, val offlineVerified: WireInstant? = null)

    suspend fun open(label: Row, preserve: VaultRecovery? = null, current: suspend (String) -> ChatPageRead): Opened {
        val (ticket, record) = writer.withLock {
            checkNotNull(period) to stored(label.id)
        }
        check(approve(label.kind == VaultMessage.Kind.PhraseReference || label.kind == VaultMessage.Kind.KeyReference))
        val evidence = writer.withLock {
            check(ticket == period && record.row == label)
            val bytes = key.decryptor().openRecord(Base64.getDecoder().decode(record.sealed))
            try {
                Json.decodeFromString<Evidence>(bytes.decodeToString()).also { check(row(it.message, it.person) == label) }
            } finally {
                bytes.fill(0)
            }
        }
        val original = evidence.message
        val page = try {
            current(original.id)
        } catch (error: LifeError) {
            if (error is LifeError.Refused && (error.isAlreadyRemoved || error.reason.startsWith("no chat Messaging lists holds "))) {
                writer.withLock {
                    if (ticket == period && stored(label.id).sealed == record.sealed) Files.delete(file(label.id).toPath())
                }
            }
            if (error !== LifeError.Unreachable && !(error is LifeError.Failed && error.isGateways)) throw error
            return writer.withLock {
                currentCoroutineContext().ensureActive()
                check(preserve == null && original.value != null && ticket == period && stored(label.id).sealed == record.sealed)
                Opened(original, null, evidence.verified)
            }
        }
        return writer.withLock {
            currentCoroutineContext().ensureActive()
            check(ticket == period && stored(label.id).sealed == record.sealed)
            val checked = page.messages.singleOrNull { it.id == original.id }?.let {
                VaultMessage.read(it, page, preserve != null)
            }
            if (checked == null || checked.chat != original.chat || checked.at != original.at ||
                (preserve == null && !checked.matches(original))) {
                Files.delete(file(label.id).toPath())
                error("Message has changed")
            }
            if (preserve != null) {
                if (original.value != null && !checked.matches(original)) {
                    Files.delete(file(label.id).toPath())
                    if (checked.kind == original.kind) save(checked, page.chat.personNotify?.person, ticket)
                }
                check(when (original.kind) {
                    VaultMessage.Kind.PhraseReference -> checked.kind == VaultMessage.Kind.PhraseCopy
                    VaultMessage.Kind.KeyReference -> checked.kind == VaultMessage.Kind.KeyCopy
                    else -> checked.kind == original.kind
                })
                val prepared = preserve.seal(checked, java.time.Instant.now())
                Opened(checked, prepared)
            } else {
                save(checked, page.chat.personNotify?.person, ticket)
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
