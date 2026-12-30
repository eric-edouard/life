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
) {
    companion object {
        fun device(
            scope: CoroutineScope, pairing: String, api: () -> LifeAPI?, noBackupFilesDir: File,
            prompt: OwnerPrompt, reason: String,
        ): VaultSession {
            val vault = MessageVault(File(noBackupFilesDir, "message-vault"), pairing) { cipher ->
                withContext(Dispatchers.Main.immediate) {
                    prompt.check(reason, cipher) is OwnerCheck.Outcome.Passed
                }
            }
            return VaultSession(scope, pairing, api, vault)
        }
    }

    @Volatile private var ticket: UUID? = null
    @Volatile var saveFailed = false
        private set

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

    fun capture(): ((ChatPageRead) -> Unit)? {
        val grant = ticket ?: return null
        return { page ->
            scope.launch(Dispatchers.IO) {
                try {
                    if (ticket != grant) return@launch
                    current()
                    vault.capture(page, grant)
                    if (ticket == grant) saveFailed = false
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
            current()
            check(grant == ticket)
        }
    }

    suspend fun stop(forget: Boolean) {
        ticket = null
        withContext(NonCancellable + Dispatchers.IO) {
            if (forget) vault.forget() else vault.disable()
        }
    }
}
