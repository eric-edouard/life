package com.ericedouard.life.messaging

import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.cards.OwnerPrompt
import com.ericedouard.life.connector.LifeAPI
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A read starts with the current consent ticket. A late reply cannot borrow a new grant. */
internal class VaultSession(
    private val scope: CoroutineScope,
    private val pairing: String,
    private val api: () -> LifeAPI?,
    private val vault: MessageVault,
    private val visit: Visit? = null,
) {
    internal class Visit(private val now: () -> Long = { android.os.SystemClock.elapsedRealtime() }, private val checkOwner: suspend () -> Boolean) {
        @Volatile private var expires = 0L
        @Volatile private var generation = UUID.randomUUID()

        @Synchronized fun close() {
            generation = UUID.randomUUID()
            expires = 0L
        }

        suspend fun approve(fresh: Boolean): Boolean {
            if (!fresh && active()) return true
            close()
            val started = generation
            if (!checkOwner()) return false
            return synchronized(this) {
                if (generation != started) return false
                expires = now() + 30_000
                true
            }
        }

        fun remaining() = (expires - now()).coerceAtLeast(0L)
        fun active() = remaining() > 0
    }

    companion object {
        fun device(
            scope: CoroutineScope, pairing: String, api: () -> LifeAPI?, noBackupFilesDir: File,
            prompt: OwnerPrompt, reason: String,
        ): VaultSession {
            val visit = Visit {
                withContext(Dispatchers.Main.immediate) {
                    prompt.check(reason) is OwnerCheck.Outcome.Passed
                }
            }
            val vault = MessageVault(File(noBackupFilesDir, "message-vault"), pairing, approve = visit::approve)
            return VaultSession(scope, pairing, api, vault, visit)
        }
    }

    @Volatile private var ticket: UUID? = null
    @Volatile var saveFailed = false
        private set

    val enabled get() = ticket != null
    fun label(message: VaultMessage) = vault.row(message, null)
    fun identifier(ref: String) = vault.identifier(ref)
    suspend fun authenticate(fresh: Boolean) = check(checkNotNull(visit).approve(fresh))
    fun remaining() = checkNotNull(visit).remaining()

    private fun current() = checkNotNull(api()).also { check(it.pairingId == pairing) }

    suspend fun start(enroll: Boolean) = withContext(Dispatchers.IO) {
        current()
        if (enroll) vault.enable() else vault.resume()
        val grant = vault.ticket()
        current()
        ticket = grant
    }

    suspend fun rows(): List<MessageVault.Row> = withContext(Dispatchers.IO) {
        val grant = ticket ?: return@withContext emptyList()
        current()
        vault.rows().also {
            current()
            check(grant == ticket)
        }
    }

    var onCapture: (suspend () -> Unit)? = null

    fun capture(): ((ChatPageRead) -> Unit)? {
        val grant = ticket ?: return null
        return { page ->
            scope.launch(Dispatchers.IO) {
                try {
                    if (ticket != grant) return@launch
                    current()
                    vault.capture(page, grant)
                    if (ticket == grant) {
                        saveFailed = false
                        withContext(Dispatchers.Main.immediate) { if (ticket == grant) onCapture?.invoke() }
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    if (ticket == grant) saveFailed = true
                }
            }
        }
    }

    suspend fun open(row: MessageVault.Row, preserve: VaultRecovery? = null) = withContext(Dispatchers.IO) {
        val grant = checkNotNull(ticket)
        current()
        vault.open(row, preserve) { ref ->
            check(grant == ticket)
            current().readChatPage(ChatTarget(), around = ref).also {
                current()
                check(grant == ticket)
            }
        }.also {
            check(visit?.active() != false)
            current()
            check(grant == ticket)
        }
    }

    fun lock() = visit?.close()

    suspend fun invalidate(refs: Set<String>) = withContext(Dispatchers.IO) {
        if (refs.isEmpty()) return@withContext
        ticket = null
        lock()
        vault.invalidate(refs)
        current()
        ticket = vault.ticket()
    }

    suspend fun stop(forget: Boolean) {
        lock()
        ticket = null
        withContext(NonCancellable + Dispatchers.IO) {
            if (forget) vault.forget() else vault.disable()
        }
    }
}
