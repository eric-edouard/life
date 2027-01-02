package com.ericedouard.life.messaging

import com.ericedouard.life.connector.changeCodeSaves

import com.ericedouard.life.connector.readCodeSaves

import com.ericedouard.life.connector.CodeSaves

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
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal class OwnerCodes(
    private val scope: CoroutineScope,
    private val api: () -> LifeAPI?,
    private val root: File,
    private val prompt: OwnerPrompt,
    private val chats: Chats,
    private val deviceKey: (String) -> VaultKey = ::KeystoreVaultKey,
    private val newSession: (String) -> VaultSession = { id ->
        VaultSession.device(scope, id, api, root, prompt, "Show codes and passwords")
    },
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
    private val refusal = File(root, "message-vault/refused")
    private var refused = false
    private val bound = File(root, "code-copies/pairing")
    private val kept = File(root, "code-copies/acknowledged")
    private val writer = Mutex()
    private var active: VaultSession? = null
    private var pairing: String? = null
    private var expiry: Job? = null
    private var saved = emptyList<Item>()
    private var linked = emptyList<MessageVault.Row>()
    var hasRecoveryKey by mutableStateOf(false)
        private set

    fun canReplace(item: Item) = item.record != null && linked.any { it.id == item.row.id }
    private var generation = 0L
    var items by mutableStateOf(emptyList<Item>())
        private set
    var enabled by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var unlocked by mutableStateOf(false)
        private set
    var presenter by mutableStateOf<Any?>(null)
        private set
    var failedPresenter by mutableStateOf<Any?>(null)
        private set
    var hasSource by mutableStateOf(false)
        private set
    fun leave(id: Any) {
        if (presenter === id) lock()
    }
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
    var checkingDeletions by mutableStateOf(false)
        private set
    var pending by mutableStateOf(false)
        private set
    var failure by mutableStateOf<String?>(null)
        private set

    fun revoke() {
        val session = active ?: return
        if (refused) return
        lock()
        refused = true
        chats.vaultSession = null
        items = emptyList()
        saved = emptyList()
        linked = emptyList()
        hasRecoveryKey = false
        try {
            refusal.parentFile?.mkdirs()
            val next = File(root, "message-vault/refused.next")
            next.writeText(session.identifier("pairing"))
            java.nio.file.Files.move(next.toPath(), refusal.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE)
        } catch (_: Exception) {
            failure = "Couldn’t record the pairing change."
        }
    }

    fun hide() {
        showing = null
        presenter = null
        hasSource = false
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
        hidden = emptySet()
        active = null
        pairing = null
        items = emptyList()
        saved = emptyList()
        linked = emptyList()
        hasRecoveryKey = false
        enabled = false
        checkingDeletions = false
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
                    MessageVault.sweep(File(root, "message-vault"), id, deviceKey)
                }
                if (id == null) return
                val session = newSession(id)
                session.start(false)
                if (generation != token || api()?.pairingId != id) return
                pairing = id
                active = session
                session.onCapture = { if (active === session) refresh(session) }
                refused = refusal.exists()
                if (refused && refusal.readText() != session.identifier("pairing")) {
                    java.nio.file.Files.deleteIfExists(refusal.toPath())
                    refused = false
                }
                if (!refused) {
                    chats.vaultSession = session
                    val journal = withContext(Dispatchers.IO) {
                        if (bound.exists() && bound.readText() == session.identifier("pairing") && file.exists())
                            VaultCopies.read(file) else null
                    }
                    if (active !== session || refused) return
                    if (journal != null) {
                        saved = journal.saves.records.mapNotNull { record -> journal.labels[record.id]?.let { Item(it, record) } }
                        pending = journal.pending != null
                        checkingDeletions = journal.cancelling != null || journal.saves.deleted.isNotEmpty()
                    }
                }
                refresh(session)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failure = "Couldn’t open the codes on this device."
            }
        }
    }

    private suspend fun refresh(session: VaultSession) {
        val rows = session.rows()
        check(active === session)
        enabled = session.enabled
        if (refused) return
        linked = rows
        items = saved + linked.filter { row -> saved.none { it.row.id == row.id } }.map { Item(it) }
    }

    private var hidden = emptySet<String>()

    suspend fun updateHidden(refs: Set<String>) {
        val session = active ?: return
        if (applyHide(refs - hidden, session) && active === session) hidden = refs
    }

    suspend fun invalidate(refs: Set<String>) {
        applyHide(refs, active ?: return)
    }

    private suspend fun applyHide(refs: Set<String>, session: VaultSession): Boolean {
        if (refs.isEmpty()) return true
        lock()
        items = saved
        linked = emptyList()
        try {
            writer.withLock {
                if (active !== session) return false
                session.invalidate(refs)
                refresh(session)
            }
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failure = "Couldn’t update these codes."
            return false
        }
    }

    fun cited(text: String): List<Item> {
        val session = active ?: return emptyList()
        if (items.isEmpty() || "life:msg:" !in text) return emptyList()
        return cited(text, items, session::identifier)
    }

    fun context(item: Item): String? {
        val session = active ?: return null
        return context(item, chats.list.rows, hidden, session::identifier)
    }

    fun matching(words: String) = matching(words, items, ::context)

    companion object {
        fun cited(text: String, items: List<Item>, identifier: (String) -> String): List<Item> {
            val ids = Regex("""\]\(life:(msg:[^\s)]+)\)""").findAll(text).map {
                runCatching { identifier(java.net.URLDecoder.decode(it.groupValues[1].replace("+", "%2B"), "UTF-8")) }.getOrNull()
            }.toSet()
            return items.filter { it.row.id in ids }
        }

        private val nameForm = Regex("""\p{L}+(?:[ '’-]\p{L}+)*""")
        private val credential = Regex("password|passcode|pin|code|key|token|phrase|otp|wi-?fi|secret|seed")
        fun safeName(raw: String): String? = java.text.Normalizer.normalize(raw, java.text.Normalizer.Form.NFC).takeIf {
            it.length <= 40 && it.count { c -> c == ' ' } < 4 && nameForm.matches(it) && !credential.containsMatchIn(it.lowercase())
        }

        fun context(item: Item, rows: List<ChatRow>, hidden: Set<String>, identifier: (String) -> String): String? {
            var result: String? = null
            for (row in rows) {
                val refs = listOfNotNull(row.ref) + row.merged.orEmpty().map { it.ref }
                if (refs.none { identifier(it) == item.row.chat }) continue
                if (row.marks.hiddenInLife || row.marks.archived || row.person in hidden || refs.any { it in hidden }) return null
                val name = safeName(row.name) ?: return null
                if (result != null && result != name) return null
                result = name
            }
            return result
        }

        fun matching(words: String, items: List<Item>, context: (Item) -> String? = { null }): List<Item> {
            if (words.isBlank()) return emptyList()
            val terms = words.trim().split(Regex("\\s+"))
            return items.filter { item ->
                val label = item.title + " " + item.row.network + " " + context(item).orEmpty()
                terms.all { label.contains(it, ignoreCase = true) }
            }
        }

    }

    suspend fun toggle() {
        val session = active ?: return
        lock()
        writer.withLock {
            try {
                if (session.enabled) session.stop(false) else { check(!refused); session.start(true) }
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

    suspend fun open(item: Item? = null, save: Boolean = false, code: String? = null, acknowledged: Boolean = false, remove: Boolean = false, showKey: Boolean = false, presenter: Any? = null) {
        if (busy) return
        val session = active ?: return
        val reference = item?.sensitive == true && item.record == null && !save && !remove && !showKey
        val token = generation
        val client = api()?.takeIf { it.pairingId == pairing } ?: return
        fun checkVisit() {
            check(token == generation && active === session && client.pairingId == api()?.pairingId)
            check(session.remaining() > 0)
        }
        fun scheduleLock() {
            expiry?.cancel()
            expiry = scope.launch {
                delay(session.remaining())
                if (token == generation) lock()
            }
        }
        busy = true
        hide()
        this.presenter = presenter
        failedPresenter = null
        failure = null
        try {
            writer.withLock {
                check(token == generation)
                val fresh = showKey || remove || (item?.sensitive == true && !save)
                if (fresh || session.remaining() == 0L) {
                    expiry?.cancel()
                    recoveryCode = null
                }
                // Opening a linked reference already requires a fresh check inside MessageVault.
                if (refused || !reference) {
                    session.authenticate(fresh && !reference)
                    checkVisit()
                    if (!reference && (fresh || expiry?.isActive != true)) scheduleLock()
                }
                if (refused) {
                    client.readCodeSaves()
                    checkVisit()
                    java.nio.file.Files.deleteIfExists(refusal.toPath())
                    refused = false
                    chats.vaultSession = session
                    refresh(session)
                    checkVisit()
                }
                if (item != null && item.record == null && !save) {
                    val result = session.open(item.row)
                    checkVisit()
                    if (reference) scheduleLock()
                    revealed = result.message
                    hasSource = result.offlineVerified == null
                    verified = result.offlineVerified
                    showing = item.id
                } else {
                    withContext(Dispatchers.IO) {
                        val local = if (file.exists()) VaultCopies.read(file) else null
                        var offline = false
                        if (showKey) {
                            check(hasRecoveryKey && local != null)
                            val recovery = local.unlock(deviceKey("copies." + local.saves.vault))
                            checkVisit()
                            recoveryCode = recovery.code
                            return@withContext
                        }
                        val known = bound.exists() && bound.readText() == session.identifier("pairing")
                        val removalKey = if (remove) {
                            val journal = checkNotNull(local)
                            val key = journal.unlock(deviceKey("copies." + journal.saves.vault))
                            checkVisit()
                            check(known)
                            journal.remove(checkNotNull(item?.record?.id ?: journal.pending?.save?.id))
                            journal.write(file)
                            saved = saved.filterNot { it.id == item?.id }
                            items = items.filterNot { it.id == item?.id }
                            pending = journal.pending != null
                            checkingDeletions = true
                            key
                        } else null
                        val host = try {
                            client.readCodeSaves()
                        } catch (e: LifeError) {
                            if (save || code != null || (e !== LifeError.Unreachable && !(e is LifeError.Failed && e.isGateways))) throw e
                            offline = true
                            null
                        }
                        checkVisit()
                        if (offline && !known) {
                            check(item == null)
                            return@withContext
                        }
                        val journal = local?.takeUnless {
                            val mismatch = host != null && host.vault != it.saves.vault
                            check(!mismatch || it.canAdopt(known))
                            mismatch
                        } ?: run {
                            if (host != null && code == null) {
                                recoveryCode = null
                                needsKey = true
                                return@withContext
                            }
                            if (host == null && !save) return@withContext
                            if (host == null && !acknowledged) {
                                recoveryCode = VaultRecovery().code
                                return@withContext
                            }
                            val recovery = VaultRecovery.from(checkNotNull(if (host == null) recoveryCode else code))
                            if (host != null) {
                                check(host.vault == recovery.identity)
                                host.records.forEach { recovery.restore(it.decoded()) }
                            }
                            VaultCopies.enroll(recovery, deviceKey("copies." + recovery.identity), file, sameComputer = known)
                        }
                        val key = removalKey ?: journal.unlock(deviceKey("copies." + journal.saves.vault))
                        checkVisit()
                        needsKey = false
                        hasRecoveryKey = true
                        pending = journal.pending != null
                        checkingDeletions = journal.cancelling != null || journal.saves.deleted.isNotEmpty()
                        if (acknowledged || host != null) {
                            kept.writeText(key.identity)
                            recoveryCode = null
                        }
                        if (!offline) {
                            if (host == null && !known && !acknowledged) {
                                recoveryCode = key.code
                                return@withContext
                            }
                            if (!kept.exists() || kept.readText() != key.identity) {
                                recoveryCode = key.code
                                return@withContext
                            }
                            bound.writeText(session.identifier("pairing"))
                            var useFirstRead = true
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
                                checkingDeletions = false
                            }
                            try {
                                sync()
                                if (save && item != null) {
                                    val source = linked.single { it.id == item.row.id }
                                    if (item.sensitive) expiry?.cancel()
                                    val record = checkNotNull(session.open(source, key).prepared)
                                    check(item.record == null || key.restore(record).message.kind == item.row.kind)
                                    checkVisit()
                                    if (item.sensitive) scheduleLock()
                                    journal.prepare(record, item.record?.id, key)
                                    journal.write(file)
                                    pending = true
                                    sync()
                                    check(journal.saves.records.any { it.id == record.id })
                                }
                            } catch (e: LifeError.Failed) {
                                if (e.status != 413 || expiry?.isActive != true) throw e
                                failure = "Encrypted saves are full. Cancel the pending save or delete a copy."
                            } catch (e: LifeError.Unreachable) {
                                if (!remove) throw e
                                offline = true
                            } finally {
                                if (active === session) {
                                    val deleted = journal.saves.deleted.toSet()
                                    saved = saved.filterNot { it.id in deleted }
                                    items = items.filterNot { it.id in deleted }
                                }
                            }
                        }
                        val imported = journal.saves.records.map { record -> Item(session.label(key.restore(record.decoded()).message), record) }
                        checkVisit()
                        val labels = imported.associate { it.id to it.row }
                        if (labels != journal.labels) {
                            journal.labels = labels
                            journal.write(file)
                        }
                        saved = imported
                        if (!save && !remove && item?.record != null) {
                            check(imported.any { it.record == item.record })
                            val result = key.restore(item.record.decoded())
                            val original = result.message
                            val current = if (offline) false else try {
                                val page = client.readChatPage(ChatTarget(), around = original.id)
                                val match = page.messages.singleOrNull { it.id == original.id }
                                match != null && original.chat !in hidden && page.chat.personNotify?.person !in hidden &&
                                    VaultMessage.read(match, page, explicit = true)?.matches(original) == true
                            } catch (e: LifeError) {
                                when {
                                    e === LifeError.Unreachable || e is LifeError.Failed && e.isGateways -> offline = true
                                    e is LifeError.Refused && (e.isAlreadyRemoved || e.reason.startsWith("no chat Messaging lists holds ")) -> Unit
                                    else -> throw e
                                }
                                false
                            }
                            coroutineContext.ensureActive()
                            checkVisit()
                            hasSource = current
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
                if (e === LifeError.UnknownPhone) revoke()
                lock()
                failedPresenter = presenter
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
