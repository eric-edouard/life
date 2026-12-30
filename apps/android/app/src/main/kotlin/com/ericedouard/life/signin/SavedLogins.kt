package com.ericedouard.life.signin

import android.content.SharedPreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import java.util.Base64
import javax.crypto.Cipher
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

/** One login saved on this phone: `site` is its `siteOf`; `sealed` its password, which only his check opens. */
@Serializable
data class SavedLogin(val site: String, val account: String, val sealed: String) {
    val words: String get() = "Sign in with saved login · $account"

    fun isFor(site: String, account: String) = this.site == site && this.account == account
}

/** The one https address a login is for, as he reads it: the host, with its port when not the default. No other site, not
 * even one above or under it, is the same. Null for anything but https. */
internal fun siteOf(url: String?): String? = url?.toHttpUrlOrNull()?.takeIf { it.isHttps }?.let {
    val host = it.host.removeSuffix(".").let { host -> if (':' in host) "[$host]" else host }
    if (it.port == 443) host else "$host:${it.port}"
}

/**
 * The website logins he saved on this phone alone (the iPhone's `SavedLogins`): each password sealed by a key Android
 * gives for one use after his fingerprint, face or screen lock, and lost with that lock. A login he typed waits here, in
 * memory, until he answers the toast, the sign-in fails or its time is up. `check` runs on the main thread.
 */
class SavedLogins(
    private val prefs: SharedPreferences,
    private val key: LoginKey,
    private val hasScreenLock: () -> Boolean,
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
        data class Not(val why: String) : Read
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
                change { kept -> kept.filterNot { it.isFor(login.site, login.account) } + SavedLogin(login.site, login.account, sealed) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
    }

    /** One login's password, after his check. */
    suspend fun read(login: SavedLogin): Read = try {
        val sealed = Base64.getDecoder().decode(login.sealed)
        val cipher = withContext(Dispatchers.IO) { key.cipher(sealed.copyOf(LoginKey.IV)).also { if (it == null) lose() } }
        if (cipher == null) Read.Not(LOST)
        else when (val outcome = check("Sign in to ${login.site}", cipher)) {
            is Outcome.NotPassed -> Read.Not(outcome.why)
            is Outcome.Passed -> withContext(Dispatchers.IO) {
                cipher.updateAAD(boundTo(login.site, login.account))
                Read.Password(cipher.doFinal(sealed, LoginKey.IV, sealed.size - LoginKey.IV).decodeToString())
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        Read.Not("This phone couldn’t read that login. Try again, or type it.")
    }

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

    /** Saves a bounded batch of validated imported logins into this phone's Keystore-backed store. */
    suspend fun importBatch(
        candidates: List<ImportCandidate>,
        conflictPolicy: ImportConflictPolicy = ImportConflictPolicy.KeepExisting,
    ): ImportBatchResult {
        if (candidates.isEmpty()) return ImportBatchResult(0, 0, 0, 0)
        if (!hasScreenLock()) return ImportBatchResult(0, 0, 0, candidates.size)
        val existingIds = list().map { "${it.site}|${it.account}" }.toMutableSet()
        val seen = mutableSetOf<String>()
        var saved = 0
        var updated = 0
        var skipped = 0
        var failed = 0

        for (candidate in candidates) {
            if (!seen.add(candidate.id)) {
                skipped += 1
                continue
            }
            val exists = candidate.id in existingIds
            if (exists && conflictPolicy == ImportConflictPolicy.KeepExisting) {
                skipped += 1
                continue
            }
            val ok = try {
                val cipher = withContext(Dispatchers.IO) { cipherToSave() }
                check("Save your login for ${candidate.site}", cipher) is Outcome.Passed && withContext(Dispatchers.IO) {
                    cipher.updateAAD(boundTo(candidate.site, candidate.account))
                    val sealed = Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(candidate.password.toByteArray()))
                    change { kept -> kept.filterNot { it.isFor(candidate.site, candidate.account) } + SavedLogin(candidate.site, candidate.account, sealed) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                false
            }
            if (ok) {
                if (exists) updated += 1 else saved += 1
                existingIds += candidate.id
            } else {
                failed += 1
            }
        }
        return ImportBatchResult(saved, updated, skipped, failed)
    }

    /** Whether what he saved went with the phone's screen lock, until he saves again. */
    val wereLost: Boolean get() = prefs.getBoolean(WERE_LOST, false)

    private fun cipherToSave(): Cipher {
        // With nothing to open any more, a key that fails is replaced.
        val held = try {
            key.cipher(null)
        } catch (e: Exception) {
            if (kept().isEmpty()) null else throw e
        }
        if (held != null) return held
        if (kept().isNotEmpty()) lose()
        key.make()
        return checkNotNull(key.cipher(null))
    }

    /** Android ends the key with the screen lock. A Keystore that does not answer now says nothing. */
    private fun isKeyGone() = !hasScreenLock() || runCatching { key.cipher(null) == null }.getOrDefault(false)

    private fun kept(): List<SavedLogin> = prefs.getString(LOGINS, null)?.let { Json.decodeFromString<List<SavedLogin>>(it) }.orEmpty()

    private fun lose() = change(areLost = true) { emptyList() }

    @Synchronized private fun change(areLost: Boolean = false, to: (List<SavedLogin>) -> List<SavedLogin>): Boolean {
        val before = prefs.getString(LOGINS, null)
        val isWritten = prefs.edit().putString(LOGINS, Json.encodeToString(to(kept()))).putBoolean(WERE_LOST, areLost).commit()
        // Android shows a failed write to every later read all the same: what was there is put back.
        if (!isWritten) prefs.edit().putString(LOGINS, before).apply()
        return isWritten
    }

    companion object {
        const val LOST = "Your saved logins are gone: they go when this phone’s screen lock is removed."
        private const val LOGINS = "savedLogins"
        private const val WERE_LOST = "savedLoginsLost"

        /** Sealed into each password, so it opens as that login's alone. */
        private fun boundTo(site: String, account: String) = "$site\n$account".toByteArray()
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
