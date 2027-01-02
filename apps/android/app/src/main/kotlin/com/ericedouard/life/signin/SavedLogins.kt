package com.ericedouard.life.signin

import android.content.SharedPreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.PhoneProtection
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import java.security.SecureRandom
import java.time.Instant
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** One login saved on this phone: `site` is its `siteOf`; `sealed` its password, which only his check opens.
 * Batch-imported logins wrap an ephemeral batch AES key under `DeviceAuthAesKey` in `wrappedKey` so one unlock saves the
 * whole batch while every read still requires a fresh per-use Keystore unlock. */
@Serializable
data class SavedLogin(
    val site: String, val account: String, val sealed: String, val wrappedKey: String? = null,
    /** When its password last changed, in seconds since 1970, if known: he typed it here, or its password app said. */
    val changedAt: Long? = null,
) {
    val words: String get() = "Sign in with saved login · $account"

    fun isFor(site: String, account: String) = this.site == site && this.account == account
}

/** One payment card saved on this phone: what he may see of it, and the rest sealed as an imported login's password is. */
@Serializable
data class SavedCard(val brand: String, val lastFour: String, val expiry: String, val sealed: String, val wrappedKey: String, val position: Int = 1) {
    fun isFor(face: PaymentCard.Face) = brand == face.brand && lastFour == face.lastFour && expiry == face.expiry.toString()
}

/** What only his check opens of a card. */
@Serializable
private class CardSecret(val number: String, val holder: String, val code: String?)

/** The one https address a login is for, as he reads it: the host, with its port when not the default. No other site, not
 * even one above or under it, is the same. Null for anything but https. */
internal fun siteOf(url: String?): String? = url?.toHttpUrlOrNull()?.takeIf { it.isHttps }?.let {
    val host = it.host.removeSuffix(".").let { host -> if (':' in host) "[$host]" else host }
    if (it.port == 443) host else "$host:${it.port}"
}

/**
 * The website logins and payment cards he saved on this phone alone (the iPhone's `SavedLogins` and `SavedCards`), under one
 * key, so one unlock saves what an app sent and neither is lost for the other's sake: each password sealed by a key Android
 * gives for one use after his fingerprint, face or screen lock, and lost with that lock. A login he typed waits here, in
 * memory, until he answers the toast, the sign-in fails or its time is up. `check` runs on the main thread.
 */
class SavedLogins(
    private val prefs: SharedPreferences,
    private val key: DeviceAuthAesKey,
    val hasScreenLock: () -> Boolean,
    private val scope: CoroutineScope,
    /** The longest a typed password waits, through any code step. */
    private val waitMillis: Long = 600_000,
    private val check: suspend (reason: String, cipher: Cipher) -> Outcome,
) {
    /** What the toast after a typed sign-in says; `action` null when nothing can be saved. */
    data class Offer(val ref: String, val site: String, val action: Action?)

    enum class Action(val words: String) { Save("Save login"), Update("Update login") }

    sealed interface Read {
        class Password(val words: String) : Read
        data class Not(val why: String, val refusal: VaultRefusal? = null) : Read
    }

    /** `password` null: nothing secret is kept, for want of a screen lock or an account. */
    private class Typed(val ref: String, val site: String, val account: String, val password: String?)

    private var typed: Typed? = null
    private var ending: Job? = null
    private val offer = MutableStateFlow<Offer?>(null)
    val offered: StateFlow<Offer?> get() = offer

    /** A sign-in he typed begins: it waits in place of any other. */
    @Synchronized fun began(ref: String, url: String?, account: String?, password: String) {
        drop()
        val site = siteOf(url) ?: return
        val name = account.orEmpty().trim()
        typed = Typed(ref, site, name, password.takeIf { name.isNotEmpty() && hasScreenLock() })
        ending = scope.launch {
            delay(waitMillis)
            drop()
        }
    }

    /** What waits goes; with `ref`, only that card's. */
    @Synchronized fun drop(ref: String? = null) {
        if (ref != null && typed?.ref != ref) return
        typed = null
        offer.value = null
        ending?.cancel()
        ending = null
    }

    /** Signed in on card `ref`: what he typed there, if he did, is offered. */
    suspend fun signedIn(ref: String) {
        val held = waiting(ref) ?: return
        val action = if (held.password == null) null else if (list().any { it.isFor(held.site, held.account) }) Action.Update else Action.Save
        synchronized(this) { if (typed === held) offer.value = Offer(ref, held.site, action) }
    }

    @Synchronized private fun waiting(ref: String) = typed?.takeIf { it.ref == ref }

    @Synchronized private fun taken(ref: String) = waiting(ref)?.also { drop() }

    /** His tap on Save or Update, for card `ref` and no later one: whether it is saved. */
    suspend fun save(ref: String): Boolean {
        val login = taken(ref) ?: return false
        val password = login.password ?: return false
        return try {
            val cipher = withContext(Dispatchers.IO) { cipherToSave() }
            check("Save your login for ${login.site}", cipher) is Outcome.Passed && withContext(Dispatchers.IO) {
                cipher.updateAAD(boundTo(login.site, login.account))
                val sealed = Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(password.toByteArray()))
                change { kept -> kept.filterNot { it.isFor(login.site, login.account) } + SavedLogin(login.site, login.account, sealed, changedAt = System.currentTimeMillis() / 1000) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
    }

    /** One login's password, after his check. */
    suspend fun read(login: SavedLogin): Read = read(login, "Sign in to ${login.site}")

    private suspend fun read(login: SavedLogin, reason: String, syncing: Boolean = false): Read = try {
        val wrapped = login.wrappedKey
        if (wrapped == null) {
            val sealed = Base64.getDecoder().decode(login.sealed)
            val cipher = withContext(Dispatchers.IO) { key.cipher(sealed.copyOf(DeviceAuthAesKey.IV)).also { if (it == null && !syncing) lose() } }
            if (cipher == null) Read.Not(LOST)
            else when (val outcome = check(reason, cipher)) {
                is Outcome.NotPassed -> Read.Not(outcome.why)
                is Outcome.Passed -> withContext(Dispatchers.IO) {
                    cipher.updateAAD(boundTo(login.site, login.account))
                    Read.Password(cipher.doFinal(sealed, DeviceAuthAesKey.IV, sealed.size - DeviceAuthAesKey.IV).decodeToString())
                }
            }
        } else {
            openWrapped(login.sealed, wrapped, boundTo(login.site, login.account), reason, syncing)
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        Read.Not("This phone couldn’t read that login. Try again, or type it.")
    }

    /** What a batch sealed, after his check opens the batch's own key. */
    private suspend fun openWrapped(sealedWords: String, wrapped: String, bound: ByteArray, reason: String, syncing: Boolean = false): Read {
        val wrappedBytes = Base64.getDecoder().decode(wrapped)
        val wrapCipher = withContext(Dispatchers.IO) { key.cipher(wrappedBytes.copyOf(DeviceAuthAesKey.IV)).also { if (it == null && !syncing) lose() } }
            ?: return Read.Not(LOST)
        return when (val outcome = check(reason, wrapCipher)) {
            is Outcome.NotPassed -> Read.Not(outcome.why, refusalOf(outcome))
            is Outcome.Passed -> withContext(Dispatchers.IO) {
                wrapCipher.updateAAD(BATCH_WRAP_AAD)
                val batchKeyBytes = wrapCipher.doFinal(wrappedBytes, DeviceAuthAesKey.IV, wrappedBytes.size - DeviceAuthAesKey.IV)
                try {
                    val sealed = Base64.getDecoder().decode(sealedWords)
                    val dataCipher = Cipher.getInstance("AES/GCM/NoPadding")
                    dataCipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(batchKeyBytes, "AES"), GCMParameterSpec(128, sealed, 0, DeviceAuthAesKey.IV))
                    dataCipher.updateAAD(bound)
                    Read.Password(dataCipher.doFinal(sealed, DeviceAuthAesKey.IV, sealed.size - DeviceAuthAesKey.IV).decodeToString())
                } finally {
                    batchKeyBytes.fill(0)
                }
            }
        }
    }

    /** Every saved card that still opens: what he may see of each, without his check. */
    suspend fun cards(): List<SavedCard> = withContext(Dispatchers.IO) {
        val kept = keptCards()
        if (kept.isNotEmpty() && isKeyGone()) {
            lose()
            emptyList()
        } else {
            kept.sortedWith(compareBy({ it.brand }, { it.lastFour }, { it.expiry }))
        }
    }

    /** Fallible metadata read of saved logins in site/account order: surfaces corrupt JSON or Keystore probe errors as
     * `Result.failure` instead of collapsing to empty. Never prompts biometrics. */
    suspend fun readAvailableLogins(): Result<List<SavedLogin>> = withContext(Dispatchers.IO) {
        try {
            val kept = kept()
            if (kept.isNotEmpty() && isKeyGoneStrict()) {
                lose()
                Result.success(emptyList())
            } else {
                Result.success(kept.sortedWith(compareBy({ it.site }, { it.account })))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /** Fallible metadata read of saved cards in saved order: surfaces corrupt JSON or Keystore probe errors as
     * `Result.failure` instead of collapsing to empty. Never prompts biometrics. */
    suspend fun readAvailableCards(): Result<List<SavedCard>> = withContext(Dispatchers.IO) {
        try {
            val kept = keptCards()
            if (kept.isNotEmpty() && isKeyGoneStrict()) {
                lose()
                Result.success(emptyList())
            } else {
                Result.success(kept)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /** One card whole, after his check; null if he cancels, it can't be read, or it has expired since. `refused` hears why, when
     * known. */
    suspend fun card(card: SavedCard, reason: String, now: Instant = Instant.now(), refused: (VaultRefusal) -> Unit = {}): PaymentCard? = try {
        when (val read = openWrapped(card.sealed, card.wrappedKey, boundTo(card), reason)) {
            is Read.Not -> {
                read.refusal?.let(refused)
                null
            }
            is Read.Password -> {
                val secret = Json.decodeFromString<CardSecret>(read.words)
                PaymentCard.of(secret.number, secret.holder, card.expiry, secret.code, now)
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /** Whether it is gone. */
    suspend fun delete(card: SavedCard): Boolean =
        withContext(Dispatchers.IO) { changeBoth { logins, cards -> logins to cards.filterNot { it == card } } }

    /** Every saved login that still opens. */
    suspend fun list(): List<SavedLogin> = withContext(Dispatchers.IO) {
        val kept = kept()
        if (kept.isNotEmpty() && isKeyGone()) {
            lose()
            emptyList()
        } else {
            kept.sortedWith(compareBy({ it.site }, { it.account }))
        }
    }

    /** The logins he may tap on a card of that very address. */
    suspend fun matching(url: String?): List<SavedLogin> = siteOf(url)?.let { site -> list().filter { it.site == site } }.orEmpty()

    /** Whether it is gone. */
    suspend fun delete(login: SavedLogin): Boolean =
        withContext(Dispatchers.IO) { change { kept -> kept.filterNot { it.isFor(login.site, login.account) } } }

    /** Saves a bounded batch of validated imported logins with ONE biometric unlock and ONE atomic commit.
     * Each password is sealed with an ephemeral 256-bit AES-GCM batch key wrapped under Keystore `DeviceAuthAesKey`,
     * so every subsequent `read()` still requires a fresh per-use hardware unlock. A login already saved here stays, unless
     * the imported password is known to be newer. Payment cards sent with them are sealed in the same unlock; one already
     * here stays. */
    suspend fun importBatch(candidates: List<ImportCandidate>, cards: List<PaymentCard> = emptyList()): ImportBatchResult {
        if (candidates.isEmpty() && cards.isEmpty()) return ImportBatchResult(0, 0, 0, 0)
        fun counts(cardsSaved: Int, cardsSkipped: Int, cardsFailed: Int) =
            if (cards.isEmpty()) null else ImportBatchResult(cardsSaved, 0, cardsSkipped, cardsFailed)
        if (!hasScreenLock()) return ImportBatchResult(0, 0, 0, candidates.size, counts(0, 0, cards.size), VaultRefusal.NoScreenLock)
        val heldCards = cards()
        val known = mutableSetOf<Pair<String, java.time.YearMonth>>()
        for (saved in heldCards) {
            if (cards.none { saved.isFor(it.face) }) continue
            var refusal: VaultRefusal? = null
            val opened = card(saved, "Check for a matching card", refused = { refusal = it })
                ?: return ImportBatchResult(0, 0, 0, candidates.size, counts(0, 0, cards.size), refusal)
            known += opened.number to opened.expiry
        }
        val newCards = cards.filter { known.add(it.number to it.expiry) }
        val cardsSkipped = cards.size - newCards.size
        val existing = list().associateBy { "${it.site}|${it.account}" }
        val seen = mutableSetOf<String>()
        val toWrite = mutableListOf<ImportCandidate>()
        var preSkipped = 0

        for (candidate in candidates) {
            if (!seen.add(candidate.id)) {
                preSkipped += 1
                continue
            }
            if (existing[candidate.id]?.let { !candidate.isNewerThan(it.changedAt) } == true) {
                preSkipped += 1
                continue
            }
            toWrite += candidate
        }
        if (toWrite.isEmpty() && newCards.isEmpty()) return ImportBatchResult(0, 0, preSkipped, 0, counts(0, cardsSkipped, 0))
        return writeBatch(toWrite, newCards, heldCards, preSkipped, cardsSkipped)
    }

    internal data class Snapshot(val logins: List<SavedLogin>, val cards: List<SavedCard>)

    @Synchronized internal fun snapshot() = Snapshot(kept(), keptCards())

    /** True when items live under more than one key (or any unwrapped login exists), so consolidation enables single-unlock sync. */
    internal fun needsConsolidation(snapshot: Snapshot): Boolean {
        val total = snapshot.logins.size + snapshot.cards.size
        if (total == 0) return false
        if (snapshot.logins.any { it.wrappedKey == null }) return true
        val keys = (snapshot.logins.mapNotNull { it.wrappedKey } + snapshot.cards.map { it.wrappedKey }).toSet()
        return keys.size > 1
    }

    /** Returns the one shared wrapped key if every saved login and card already uses the same non-null wrapper. */
    private fun singleSharedWrappedKey(snapshot: Snapshot): String? {
        if (snapshot.logins.any { it.wrappedKey == null }) return null
        val keys = (snapshot.logins.mapNotNull { it.wrappedKey } + snapshot.cards.map { it.wrappedKey }).toSet()
        return keys.singleOrNull()
    }

    /** Read the exact protected entries or stop, reusing each distinct batch key once per operation. */
    internal suspend fun openForSync(snapshot: Snapshot): List<VaultItem> {
        val batchKeys = mutableMapOf<String, ByteArray>()
        try {
            suspend fun openWithBatchKey(wrapped: String, sealedWords: String, bound: ByteArray, reason: String): String {
                val batchKeyBytes = batchKeys[wrapped] ?: run {
                    val wrappedBytes = Base64.getDecoder().decode(wrapped)
                    val wrapCipher = withContext(Dispatchers.IO) { key.cipher(wrappedBytes.copyOf(DeviceAuthAesKey.IV)) }
                        ?: throw VaultProblem(LOST)
                    when (val outcome = check(reason, wrapCipher)) {
                        is Outcome.NotPassed -> throw VaultProblem(outcome.why)
                        is Outcome.Passed -> withContext(Dispatchers.IO) {
                            wrapCipher.updateAAD(BATCH_WRAP_AAD)
                            wrapCipher.doFinal(wrappedBytes, DeviceAuthAesKey.IV, wrappedBytes.size - DeviceAuthAesKey.IV)
                        }
                    }.also { batchKeys[wrapped] = it }
                }
                return withContext(Dispatchers.IO) {
                    val sealed = Base64.getDecoder().decode(sealedWords)
                    val dataCipher = Cipher.getInstance("AES/GCM/NoPadding")
                    dataCipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(batchKeyBytes, "AES"), GCMParameterSpec(128, sealed, 0, DeviceAuthAesKey.IV))
                    dataCipher.updateAAD(bound)
                    dataCipher.doFinal(sealed, DeviceAuthAesKey.IV, sealed.size - DeviceAuthAesKey.IV).decodeToString()
                }
            }

            val items = mutableListOf<VaultItem>()
            for (login in snapshot.logins) {
                val password = if (login.wrappedKey == null) {
                    when (val result = read(login, "Compare your login for ${login.site}", syncing = true)) {
                        is Read.Password -> result.words
                        is Read.Not -> throw VaultProblem(result.why)
                    }
                } else {
                    openWithBatchKey(login.wrappedKey, login.sealed, boundTo(login.site, login.account), "Unlock your saved items to compare")
                }
                items += VaultItem.Login(login.site, login.account, password)
            }
            for (entry in snapshot.cards) {
                val words = openWithBatchKey(entry.wrappedKey, entry.sealed, boundTo(entry), "Unlock your saved items to compare")
                val secret = Json.decodeFromString<CardSecret>(words)
                val card = requireNotNull(PaymentCard.of(secret.number, secret.holder, entry.expiry, secret.code, Instant.EPOCH))
                require(entry.isFor(card.face))
                items += VaultItem.Card(card)
            }
            return items
        } finally {
            batchKeys.values.forEach { it.fill(0) }
            batchKeys.clear()
        }
    }

    /** Re-seals all existing logins and cards under one fresh shared wrapped key, verifies every record by decrypting before
     * synchronous commit, and retains originals on any failure or concurrent change. */
    internal suspend fun consolidateForSync(expected: Snapshot): Snapshot {
        if (!hasScreenLock() || snapshot() != expected) throw VaultProblem("Your Vault changed. Compare again.")
        if (expected.logins.isEmpty() && expected.cards.isEmpty()) return expected
        val opened = openForSync(expected)
        val openedLogins = opened.take(expected.logins.size).map { it as VaultItem.Login }
        val openedCards = opened.drop(expected.logins.size).map { it as VaultItem.Card }
        val batchKeyBytes = ByteArray(32).also(SecureRandom()::nextBytes)
        return try {
            val wrapCipher = withContext(Dispatchers.IO) { checkNotNull(key.cipher(null)) }
            if (check("Combine your saved items into one key", wrapCipher) !is Outcome.Passed) {
                throw VaultProblem("Consolidation cancelled. Your saved items weren’t changed.")
            }
            withContext(Dispatchers.IO) {
                wrapCipher.updateAAD(BATCH_WRAP_AAD)
                val wrappedKey = Base64.getEncoder().encodeToString(wrapCipher.iv + wrapCipher.doFinal(batchKeyBytes))
                val batchSpec = SecretKeySpec(batchKeyBytes, "AES")
                val rng = SecureRandom()
                fun seal(words: String, bound: ByteArray): String {
                    val iv = ByteArray(DeviceAuthAesKey.IV).also(rng::nextBytes)
                    val dataCipher = Cipher.getInstance("AES/GCM/NoPadding")
                    dataCipher.init(Cipher.ENCRYPT_MODE, batchSpec, GCMParameterSpec(128, iv))
                    dataCipher.updateAAD(bound)
                    return Base64.getEncoder().encodeToString(iv + dataCipher.doFinal(words.toByteArray()))
                }
                fun openCheck(sealedWords: String, bound: ByteArray): String {
                    val sealed = Base64.getDecoder().decode(sealedWords)
                    val dataCipher = Cipher.getInstance("AES/GCM/NoPadding")
                    dataCipher.init(Cipher.DECRYPT_MODE, batchSpec, GCMParameterSpec(128, sealed, 0, DeviceAuthAesKey.IV))
                    dataCipher.updateAAD(bound)
                    return dataCipher.doFinal(sealed, DeviceAuthAesKey.IV, sealed.size - DeviceAuthAesKey.IV).decodeToString()
                }
                val newLogins = expected.logins.zip(openedLogins).map { (orig, plain) ->
                    val sealed = seal(plain.password, boundTo(orig.site, orig.account))
                    check(openCheck(sealed, boundTo(orig.site, orig.account)) == plain.password) { "Login verification failed" }
                    SavedLogin(orig.site, orig.account, sealed, wrappedKey, orig.changedAt)
                }
                val newCards = expected.cards.zip(openedCards).map { (orig, plain) ->
                    val card = plain.payment()
                    val plainJson = Json.encodeToString(CardSecret(card.number, card.holder, card.code))
                    val bound = boundTo(orig)
                    val sealed = seal(plainJson, bound)
                    val verified = Json.decodeFromString<CardSecret>(openCheck(sealed, bound))
                    check(verified.number == card.number && verified.holder == card.holder && verified.code == card.code) { "Card verification failed" }
                    orig.copy(sealed = sealed, wrappedKey = wrappedKey)
                }
                val next = Snapshot(newLogins, newCards)
                val committed = changeBoth { kept, keptCards ->
                    if (expected != Snapshot(kept, keptCards)) throw VaultProblem("Your Vault changed. Compare again.")
                    next.logins to next.cards
                }
                if (!committed) throw VaultProblem("Couldn’t save consolidated keys. Your original items were kept.")
                next
            }
        } catch (e: CancellationException) {
            throw e
        } finally {
            batchKeyBytes.fill(0)
        }
    }

    internal suspend fun importForSync(
        expected: Snapshot, items: List<VaultItem>, replacing: SavedCard?, verifyComputer: suspend () -> Unit,
    ): Snapshot {
        val logins = items.filterIsInstance<VaultItem.Login>().map { ImportCandidate(it.site, it.account, it.password) }
        val cards = items.filterIsInstance<VaultItem.Card>().map { it.payment() }
        require(replacing == null || cards.size == 1 && replacing in expected.cards && replacing.isFor(cards.single().face))
        if (!hasScreenLock() || snapshot() != expected) throw VaultProblem("Check your screen lock and compare again.")
        var written: Snapshot? = null
        val result = writeBatch(logins, cards, expected.cards, 0, 0, expected, replacing, verifyComputer) { written = it }
        if (result.saved + result.updated + (result.cards?.saved ?: 0) != items.size) {
            throw VaultProblem("Couldn’t save on this phone. Unlock it and compare again.")
        }
        return checkNotNull(written)
    }

    private suspend fun writeBatch(
        toWrite: List<ImportCandidate>, newCards: List<PaymentCard>, heldCards: List<SavedCard>,
        preSkipped: Int, cardsSkipped: Int, expected: Snapshot? = null, replacing: SavedCard? = null,
        verifyComputer: suspend () -> Unit = {}, onWrite: (Snapshot) -> Unit = {},
    ): ImportBatchResult {
        fun counts(saved: Int, skipped: Int, failed: Int) =
            if (newCards.isEmpty() && cardsSkipped == 0) null else ImportBatchResult(saved, 0, skipped, failed)
        val failed = ImportBatchResult(0, 0, preSkipped, toWrite.size, counts(0, cardsSkipped, newCards.size))

        val reusedWrapped = expected?.let { singleSharedWrappedKey(it) }
        val batchKeyBytes = if (reusedWrapped != null) ByteArray(0) else ByteArray(32).also(SecureRandom()::nextBytes)
        var activeBatchKey = batchKeyBytes
        return try {
            val wrappedKey: String
            if (reusedWrapped != null) {
                val wrappedBytes = Base64.getDecoder().decode(reusedWrapped)
                val wrapCipher = withContext(Dispatchers.IO) { checkNotNull(key.cipher(wrappedBytes.copyOf(DeviceAuthAesKey.IV))) }
                val outcome = check(savingWords(toWrite, newCards), wrapCipher)
                if (outcome is Outcome.NotPassed) return failed.copy(refusal = refusalOf(outcome))
                activeBatchKey = withContext(Dispatchers.IO) {
                    wrapCipher.updateAAD(BATCH_WRAP_AAD)
                    wrapCipher.doFinal(wrappedBytes, DeviceAuthAesKey.IV, wrappedBytes.size - DeviceAuthAesKey.IV)
                }
                wrappedKey = reusedWrapped
            } else {
                val wrapCipher = withContext(Dispatchers.IO) {
                    if (expected != null && !hasNothing()) checkNotNull(key.cipher(null)) else cipherToSave()
                }
                val outcome = check(savingWords(toWrite, newCards), wrapCipher)
                if (outcome is Outcome.NotPassed) return failed.copy(refusal = refusalOf(outcome))
                wrappedKey = withContext(Dispatchers.IO) {
                    wrapCipher.updateAAD(BATCH_WRAP_AAD)
                    Base64.getEncoder().encodeToString(wrapCipher.iv + wrapCipher.doFinal(activeBatchKey))
                }
            }
            withContext(Dispatchers.IO) {
                val batchSpec = SecretKeySpec(activeBatchKey, "AES")
                val rng = SecureRandom()
                fun seal(words: String, bound: ByteArray): String {
                    val iv = ByteArray(DeviceAuthAesKey.IV).also(rng::nextBytes)
                    val dataCipher = Cipher.getInstance("AES/GCM/NoPadding")
                    dataCipher.init(Cipher.ENCRYPT_MODE, batchSpec, GCMParameterSpec(128, iv))
                    dataCipher.updateAAD(bound)
                    return Base64.getEncoder().encodeToString(iv + dataCipher.doFinal(words.toByteArray()))
                }
                val sealedEntries = toWrite.map {
                    SavedLogin(it.site, it.account, seal(it.password, boundTo(it.site, it.account)), wrappedKey, it.changedAt)
                }
                val assigned = mutableMapOf<PaymentCard.Face, Int>()
                val sealedCards = newCards.map { card ->
                    val position = replacing?.position ?: (assigned[card.face] ?: heldCards.filter { it.isFor(card.face) }.maxOfOrNull { it.position } ?: 0) + 1
                    assigned[card.face] = position
                    val face = SavedCard(card.face.brand, card.face.lastFour, card.expiry.toString(), sealed = "", wrappedKey, position)
                    face.copy(sealed = seal(Json.encodeToString(CardSecret(card.number, card.holder, card.code)), boundTo(face)))
                }
                verifyComputer()
                var saved = 0
                var updated = 0
                var cardsAdded = 0
                val committed = changeBoth { kept, keptCards ->
                    if (expected != null && expected != Snapshot(kept, keptCards)) throw VaultProblem("Your Vault changed. Compare again.")
                    val current = kept.toMutableList()
                    for (entry in sealedEntries) {
                        val idx = current.indexOfFirst { it.isFor(entry.site, entry.account) }
                        if (idx >= 0) {
                            current[idx] = entry
                            updated += 1
                        } else {
                            current += entry
                            saved += 1
                        }
                    }
                    // One saved while he was asked stays, as any card already here.
                    val added = newCards.zip(sealedCards).filter { (card, _) ->
                        keptCards.filter { it.isFor(card.face) } == heldCards.filter { it.isFor(card.face) }
                    }.map { it.second }
                    cardsAdded = added.size
                    val nextCards = keptCards.filterNot { it == replacing } + added
                    onWrite(Snapshot(current, nextCards))
                    current to nextCards
                }
                if (committed) ImportBatchResult(saved, updated, preSkipped, 0, counts(cardsAdded, cardsSkipped + newCards.size - cardsAdded, 0)) else failed
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (expected != null) throw e
            failed
        } finally {
            batchKeyBytes.fill(0)
            activeBatchKey.fill(0)
        }
    }

    /** Whether what he saved went with the phone's screen lock, until he saves again. */
    val wereLost: Boolean get() = prefs.getBoolean(WERE_LOST, false)

    private fun cipherToSave(): Cipher {
        // With nothing to open any more, a key that fails is replaced.
        val held = try {
            key.cipher(null)
        } catch (e: Exception) {
            if (hasNothing()) null else throw e
        }
        if (held != null) return held
        if (!hasNothing()) lose()
        key.make()
        return checkNotNull(key.cipher(null))
    }

    /** Android ends the key with the screen lock. A Keystore that does not answer now says nothing. */
    private fun isKeyGone() = !hasScreenLock() || runCatching { key.cipher(null) == null }.getOrDefault(false)

    /** Strict variant for fallible metadata reads: throws on Keystore error so callers surface Read.Failed instead of empty. */
    private fun isKeyGoneStrict(): Boolean = !hasScreenLock() || key.cipher(null) == null

    private fun kept(): List<SavedLogin> = prefs.getString(LOGINS, null)?.let { Json.decodeFromString<List<SavedLogin>>(it) }.orEmpty()

    private fun keptCards(): List<SavedCard> = prefs.getString(CARDS, null)?.let { Json.decodeFromString<List<SavedCard>>(it) }.orEmpty()

    private fun hasNothing() = kept().isEmpty() && keptCards().isEmpty()

    private fun lose() = changeBoth(areLost = true) { _, _ -> emptyList<SavedLogin>() to emptyList() }

    private fun change(to: (List<SavedLogin>) -> List<SavedLogin>): Boolean = changeBoth { logins, cards -> to(logins) to cards }

    @Synchronized private fun changeBoth(
        areLost: Boolean = false,
        to: (List<SavedLogin>, List<SavedCard>) -> Pair<List<SavedLogin>, List<SavedCard>>,
    ): Boolean {
        val before = prefs.getString(LOGINS, null)
        val cardsBefore = prefs.getString(CARDS, null)
        val (logins, cards) = to(kept(), keptCards())
        val isWritten = prefs.edit().putString(LOGINS, Json.encodeToString(logins)).putString(CARDS, Json.encodeToString(cards))
            .putBoolean(WERE_LOST, areLost).commit()
        // Android shows a failed write to every later read all the same: what was there is put back.
        if (!isWritten) prefs.edit().putString(LOGINS, before).putString(CARDS, cardsBefore).apply()
        return isWritten
    }

    companion object {
        const val LOST = "Your saved logins and cards are gone: they go when this phone’s screen lock is removed."
        private const val LOGINS = "savedLogins"
        private const val CARDS = "savedCards"
        private const val WERE_LOST = "savedLoginsLost"

        private fun refusalOf(outcome: Outcome.NotPassed): VaultRefusal? = when {
            outcome == Outcome.NotPassed.cancelled -> VaultRefusal.Cancelled
            outcome.missing == PhoneProtection.ScreenLock -> VaultRefusal.NoScreenLock
            outcome.isLockout -> VaultRefusal.TooManyTries
            else -> null
        }

        /** Sealed into each password, so it opens as that login's alone. */
        private fun boundTo(site: String, account: String) = "$site\n$account".toByteArray()
        private fun boundTo(card: SavedCard) = "card\n${card.brand}\n${card.lastFour}\n${card.expiry}".toByteArray()

        private fun savingWords(logins: List<ImportCandidate>, cards: List<PaymentCard>): String {
            val one = logins.singleOrNull()
            if (one != null && cards.isEmpty()) return "Save your login for ${one.site}"
            val parts = listOfNotNull(
                logins.size.takeIf { it > 0 }?.let { if (it == 1) "1 login" else "$it logins" },
                cards.size.takeIf { it > 0 }?.let { if (it == 1) "1 card" else "$it cards" },
            )
            return "Save ${parts.joinToString(" and ")} on this phone"
        }

        private val BATCH_WRAP_AAD = "saved-logins-batch-wrap".toByteArray()
    }
}

/** Says "Signed in to …" after a sign-in he typed, with Save or Update: what waits goes with the toast. */
suspend fun SavedLogins.offerOn(toasts: Toasts, scope: CoroutineScope): Nothing = offered.collectLatest { offer ->
    if (offer == null) return@collectLatest toasts.withdraw(OFFER)
    val action = offer.action?.let {
        Toast.Action(it.words) {
            scope.launch {
                val isSaved = save(offer.ref)
                toasts.post(Toast(if (isSaved) "Login saved" else "Login not saved", tone = if (isSaved) Toast.Tone.Done else Toast.Tone.Problem), SAVED)
            }
        }
    }
    toasts.post(Toast("Signed in to ${offer.site}", action = action, tone = Toast.Tone.Done), OFFER, millis = 8_000)
    toasts.untilGone(OFFER)
    drop(offer.ref)
}

private const val OFFER = "login-offer"
private const val SAVED = "login-saved"
