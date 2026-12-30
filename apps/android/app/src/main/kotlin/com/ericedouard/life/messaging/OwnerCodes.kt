package com.ericedouard.life.messaging

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.cards.OwnerPrompt
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal class OwnerCodes(
    private val scope: CoroutineScope,
    private val api: () -> LifeAPI?,
    private val root: File,
    private val prompt: OwnerPrompt,
    private val chats: Chats,
) {
    class Item(val row: MessageVault.Row, val record: CodeSaves.Record? = null) {
        val id get() = record?.id ?: row.id
        val sensitive get() = row.kind.isCopy || row.kind == VaultMessage.Kind.PhraseReference || row.kind == VaultMessage.Kind.KeyReference
        val title get() = when (row.kind) {
            VaultMessage.Kind.Password -> "Password"
            VaultMessage.Kind.Wifi -> "Wi-Fi password"
            VaultMessage.Kind.Token -> "API key"
            VaultMessage.Kind.Door -> "Door code"
            VaultMessage.Kind.Gate -> "Gate code"
            VaultMessage.Kind.PhraseReference, VaultMessage.Kind.PhraseCopy -> "Recovery phrase"
            VaultMessage.Kind.KeyReference, VaultMessage.Kind.KeyCopy -> "Private key"
        }
    }

    private val file = File(root, "code-copies/records")
    private val bound = File(root, "code-copies/pairing")
    private val kept = File(root, "code-copies/acknowledged")
    private val writer = Mutex()
    private var active: VaultSession? = null
    private var pairing: String? = null
    private var expiry: Job? = null
    private var saved = emptyList<Item>()
    private var generation = 0L
    var items by mutableStateOf(emptyList<Item>())
        private set
    var enabled by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var unlocked by mutableStateOf(false)
        private set
    var showing by mutableStateOf<String?>(null)
        private set
    var revealed by mutableStateOf<VaultMessage?>(null)
        private set
    var verified by mutableStateOf<Instant?>(null)
        private set
    var recoveryCode by mutableStateOf<String?>(null)
        private set
    var needsKey by mutableStateOf(false)
        private set
    var pending by mutableStateOf(false)
        private set
    var failure by mutableStateOf<String?>(null)
        private set

    fun hide() {
        showing = null
        revealed = null
        verified = null
    }

    fun lock() {
        generation++
        active?.lock()
        expiry?.cancel()
        hide()
        unlocked = false
        recoveryCode = null
        needsKey = false
    }

    fun disconnect() {
        lock()
        chats.vaultSession = null
        active = null
        pairing = null
        items = emptyList()
        saved = emptyList()
        enabled = false
        pending = false
        failure = null
    }

    suspend fun pair(confirmedAbsent: Boolean = false) {
        val id = api()?.pairingId
        if (id != null && id == pairing && active != null) return
        disconnect()
        val token = generation
        writer.withLock {
            if (token != generation || api()?.pairingId != id) return
            try {
                if (id != null || confirmedAbsent) withContext(Dispatchers.IO) {
                    MessageVault.sweep(File(root, "message-vault"), id)
                }
                if (id == null) return
                val session = VaultSession.device(scope, id, api, root, prompt, "Show codes and passwords")
                session.start(false)
                if (generation != token || api()?.pairingId != id) return
                pairing = id
                active = session
                session.onCapture = { if (active === session) refresh(session) }
                chats.vaultSession = session
                refresh(session)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failure = "Couldn’t open the codes on this device."
            }
        }
    }

    private suspend fun refresh(session: VaultSession) {
        val linked = session.rows()
        check(active === session)
        enabled = session.enabled
        items = saved + linked.filter { row -> saved.none { it.row.id == row.id } }.map { Item(it) }
    }

    suspend fun invalidate(refs: Set<String>) {
        val session = active ?: return
        if (refs.isEmpty()) return
        lock()
        items = saved
        try {
            session.invalidate(refs)
            refresh(session)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failure = "Couldn’t update these codes."
        }
    }

    fun cited(text: String): List<Item> {
        val session = active ?: return emptyList()
        if (items.isEmpty() || "life:msg:" !in text) return emptyList()
        val ids = Regex("""\]\(life:(msg:[^\s)]+)\)""").findAll(text).map {
            session.identifier(android.net.Uri.decode(it.groupValues[1]))
        }.toSet()
        return items.filter { it.row.id in ids }
    }

    fun matching(words: String): List<Item> {
        if (words.isBlank()) return emptyList()
        val terms = words.trim().split(Regex("\\s+"))
        return items.filter { item -> terms.all { (item.title + " " + item.row.network).contains(it, ignoreCase = true) } }
    }

    suspend fun toggle() {
        val session = active ?: return
        lock()
        writer.withLock {
            try {
                if (session.enabled) session.stop(false) else session.start(true)
                refresh(session)
                failure = null
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failure = "Check your screen lock and try again."
            } finally {
                session.lock()
            }
        }
    }

    suspend fun open(item: Item? = null, save: Boolean = false, code: String? = null, acknowledged: Boolean = false, remove: Boolean = false) {
        if (busy) return
        val session = active ?: return
        val token = generation
        val client = api()?.takeIf { it.pairingId == pairing } ?: return
        fun checkVisit() {
            check(token == generation && active === session && client.pairingId == api()?.pairingId)
            session.authorized()
        }
        busy = true
        hide()
        failure = null
        try {
            writer.withLock {
                check(token == generation)
                val fresh = item?.sensitive == true || remove
                session.authenticate(fresh && (item?.record != null || remove))
                checkVisit()
                if (fresh || expiry?.isActive != true) {
                    expiry?.cancel()
                    expiry = scope.launch { delay(30_000); lock() }
                }
                if (item != null && item.record == null && !save) {
                    val result = session.open(item.row)
                    checkVisit()
                    revealed = result.message
                    verified = result.offlineVerified
                    showing = item.id
                } else {
                    withContext(Dispatchers.IO) {
                        val local = if (file.exists()) VaultCopies.read(file) else null
                        var offline = false
                        val host = if (remove) null else try {
                            client.readCodeSaves()
                        } catch (e: LifeError.Unreachable) {
                            if (save || code != null) throw e
                            offline = true
                            null
                        }
                        checkVisit()
                        val known = bound.exists() && bound.readText() == session.identifier("pairing")
                        if (offline && !known) {
                            check(item == null)
                            return@withContext
                        }
                        if (host != null && local != null) check(host.vault == local.saves.vault)
                        val journal = local ?: run {
                            if (host != null && code == null) {
                                needsKey = true
                                return@withContext
                            }
                            if (host == null && !save) return@withContext
                            val recovery = code?.let { VaultRecovery.from(it) } ?: VaultRecovery()
                            if (host != null) {
                                check(host.vault == recovery.identity)
                                host.records.forEach { recovery.restore(it.decoded()) }
                            }
                            VaultCopies.enroll(recovery, KeystoreVaultKey("copies." + recovery.identity), file)
                        }
                        val key = journal.unlock(KeystoreVaultKey("copies." + journal.saves.vault))
                        checkVisit()
                        needsKey = false
                        if (remove) {
                            check(known)
                            journal.remove(checkNotNull(item?.record?.id ?: journal.pending?.save?.id))
                            journal.write(file)
                            saved = saved.filterNot { it.id == item?.id }
                            items = items.filterNot { it.id == item?.id }
                        }
                        pending = journal.pending != null
                        if (!offline) {
                            if (host == null && !known && !acknowledged) {
                                recoveryCode = key.code
                                return@withContext
                            }
                            if (acknowledged || host != null) {
                                kept.writeText(key.identity)
                                recoveryCode = null
                            }
                            if (!kept.exists() || kept.readText() != key.identity) {
                                recoveryCode = key.code
                                return@withContext
                            }
                            bound.writeText(session.identifier("pairing"))
                            saved = emptyList()
                            items = items.filter { it.record == null }
                            var useFirstRead = !remove
                            suspend fun sync() {
                                journal.sync(file, key, {
                                    checkVisit()
                                    if (useFirstRead) {
                                        useFirstRead = false
                                        host
                                    } else client.readCodeSaves()
                                }) {
                                    checkVisit()
                                    client.changeCodeSaves(it)
                                }
                                checkVisit()
                                pending = journal.pending != null
                            }
                            sync()
                            if (save && item != null) {
                                val record = checkNotNull(session.open(item.row, key).prepared)
                                checkVisit()
                                journal.prepare(record, item.record?.id, key)
                                journal.write(file)
                                pending = true
                                sync()
                                check(journal.saves.records.any { it.id == record.id })
                            }
                        }
                        val imported = journal.saves.records.map { record -> Item(session.label(key.restore(record.decoded()).message), record) }
                        checkVisit()
                        saved = imported
                        if (!save && !remove && item?.record != null) {
                            check(imported.any { it.record == item.record })
                            val result = key.restore(item.record.decoded())
                            checkVisit()
                            revealed = result.message
                            showing = item.id
                            verified = result.verified.takeIf { offline }
                        }
                    }
                }
                refresh(session)
                checkVisit()
                unlocked = true
            }
        } catch (e: CancellationException) {
            lock()
            throw e
        } catch (e: Exception) {
            if (token == generation) {
                lock()
                failure = when {
                    e is LifeError.Failed && e.status == 413 -> "Encrypted saves are full. Cancel the pending save or delete a copy."
                    pending -> "Still waiting for your computer to confirm the save."
                    else -> "Couldn’t verify access. Check your device lock and connection."
                }
            }
        } finally {
            busy = false
        }
    }
}
