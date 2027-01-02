package com.ericedouard.life.signin

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import java.time.Instant
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext

/**
 * In-memory metadata summary for Your Vault and Security (`VaultSummary.swift`, §7):
 * counts, computer statuses, and timestamps — never a site, account, password, card number, or key.
 * All local reads run on `Dispatchers.IO`; computer reads run in parallel preserving last-known values on failure.
 */
class VaultSummary(
    private val readLogins: suspend () -> Result<List<SavedLogin>>,
    private val readCards: suspend () -> Result<List<SavedCard>>,
    private val hasScreenLock: () -> Boolean,
    private val loginsWereLost: () -> Boolean,
    private val readComputerPasswordPresence: () -> Boolean?,
    private val currentPairingId: () -> String?,
    private val readSessions: suspend (pairingId: String) -> List<RetainedSession>,
    private val readOnePassword: suspend (pairingId: String) -> OnePassword,
    private val clock: () -> Instant = Instant::now,
) {
    sealed interface Read<out T> {
        data object Unread : Read<Nothing>
        data class Known<T>(val value: T, val at: Instant) : Read<T>
        data class Failed<T>(val last: T?, val at: Instant?) : Read<T>

        val lastValue: T?
            get() = when (this) {
                Unread -> null
                is Known -> value
                is Failed -> last
            }

        val lastAt: Instant?
            get() = when (this) {
                Unread -> null
                is Known -> at
                is Failed -> at
            }
    }

    data class Cards(val count: Int, val expired: Int)

    /** Last Sync comparison in this app run only: counts and time, never titles or key ids. */
    data class Compared(val at: Instant, val toDecide: Int, val toCopy: Int)

    data class State(
        val logins: Read<Int> = Read.Unread,
        val cards: Read<Cards> = Read.Unread,
        val isComputerPasswordSaved: Read<Boolean> = Read.Unread,
        val retainedSessions: Read<List<RetainedSession>> = Read.Unread,
        val onePassword: Read<OnePassword> = Read.Unread,
        val compared: Compared? = null,
        val hasScreenLock: Boolean = true,
        val loginsWereLost: Boolean = false,
    )

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    private val pairingEpoch = AtomicLong(0L)
    private val localGeneration = AtomicLong(0L)
    private val computerGeneration = AtomicLong(0L)

    /** Reads local Keystore/SharedPreferences metadata off the main thread without prompting biometrics. */
    suspend fun refreshLocal() {
        val epoch = pairingEpoch.get()
        val gen = localGeneration.incrementAndGet()
        val now = clock()
        val (lockAvailable, lost, loginsResult, cardsResult, pwPresence) = withContext(Dispatchers.IO) {
            val loginsRes = readLogins()
            val cardsRes = readCards()
            val presence = runCatching { readComputerPasswordPresence() }.getOrNull()
            LocalRead(
                hasScreenLock = runCatching { hasScreenLock() }.getOrDefault(true),
                loginsWereLost = runCatching { loginsWereLost() }.getOrDefault(false),
                logins = loginsRes,
                cards = cardsRes,
                computerPassword = presence,
            )
        }
        _state.update { current ->
            if (localGeneration.get() != gen) return@update current
            val nextLogins = loginsResult.fold(
                onSuccess = { Read.Known(it.size, now) },
                onFailure = { Read.Failed(current.logins.lastValue, current.logins.lastAt) },
            )
            val nextCards = cardsResult.fold(
                onSuccess = { list -> Read.Known(Cards(list.size, list.count { it.isExpired(now) }), now) },
                onFailure = { Read.Failed(current.cards.lastValue, current.cards.lastAt) },
            )
            val nextPw = if (pairingEpoch.get() != epoch) {
                current.isComputerPasswordSaved
            } else if (pwPresence != null) {
                Read.Known(pwPresence, now)
            } else {
                Read.Failed(current.isComputerPasswordSaved.lastValue, current.isComputerPasswordSaved.lastAt)
            }
            current.copy(
                logins = nextLogins,
                cards = nextCards,
                isComputerPasswordSaved = nextPw,
                hasScreenLock = lockAvailable,
                loginsWereLost = lost,
            )
        }
    }

    /** Reads `/sign-in/sessions` and `/vault/1password` in parallel, preserving last-known values + timestamps on failure. */
    suspend fun refreshComputer() {
        val epoch = pairingEpoch.get()
        val gen = computerGeneration.incrementAndGet()
        val pairingId = currentPairingId()
        if (pairingId == null) {
            _state.update { current ->
                if (pairingEpoch.get() != epoch || computerGeneration.get() != gen) return@update current
                current.copy(
                    retainedSessions = Read.Failed(current.retainedSessions.lastValue, current.retainedSessions.lastAt),
                    onePassword = Read.Failed(current.onePassword.lastValue, current.onePassword.lastAt),
                )
            }
            return
        }
        val (sessionsResult, onePasswordResult) = coroutineScope {
            val sessionsDeferred = async {
                try {
                    Result.success(readSessions(pairingId).sortedLastUsedFirst())
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Result.failure(e)
                }
            }
            val onePasswordDeferred = async {
                try {
                    Result.success(readOnePassword(pairingId))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Result.failure(e)
                }
            }
            sessionsDeferred.await() to onePasswordDeferred.await()
        }
        val now = clock()
        _state.update { current ->
            if (pairingEpoch.get() != epoch || computerGeneration.get() != gen || currentPairingId() != pairingId) {
                return@update current
            }
            val nextSessions = sessionsResult.fold(
                onSuccess = { Read.Known(it, now) },
                onFailure = { Read.Failed(current.retainedSessions.lastValue, current.retainedSessions.lastAt) },
            )
            val nextOp = onePasswordResult.fold(
                onSuccess = { Read.Known(it, now) },
                onFailure = { Read.Failed(current.onePassword.lastValue, current.onePassword.lastAt) },
            )
            current.copy(
                retainedSessions = nextSessions,
                onePassword = nextOp,
            )
        }
    }

    fun recordCompared(toDecide: Int, toCopy: Int) {
        val now = clock()
        _state.update { it.copy(compared = Compared(at = now, toDecide = toDecide, toCopy = toCopy)) }
    }

    fun updateRetainedSessions(sessions: List<RetainedSession>) {
        val now = clock()
        _state.update { it.copy(retainedSessions = Read.Known(sessions.sortedLastUsedFirst(), now)) }
    }

    fun updateOnePassword(status: OnePassword) {
        val now = clock()
        _state.update { it.copy(onePassword = Read.Known(status, now)) }
    }

    fun clearForPairingChange() {
        pairingEpoch.incrementAndGet()
        computerGeneration.incrementAndGet()
        _state.update {
            it.copy(
                isComputerPasswordSaved = Read.Unread,
                retainedSessions = Read.Unread,
                onePassword = Read.Unread,
                compared = null,
            )
        }
    }

    private data class LocalRead(
        val hasScreenLock: Boolean,
        val loginsWereLost: Boolean,
        val logins: Result<List<SavedLogin>>,
        val cards: Result<List<SavedCard>>,
        val computerPassword: Boolean?,
    )

    companion object {
        fun of(
            savedLogins: SavedLogins,
            macPassword: MacPassword,
            pairedMacLink: () -> String?,
            api: () -> LifeAPI?,
        ): VaultSummary = VaultSummary(
            readLogins = savedLogins::readAvailableLogins,
            readCards = savedLogins::readAvailableCards,
            hasScreenLock = savedLogins.hasScreenLock,
            loginsWereLost = { savedLogins.wereLost },
            readComputerPasswordPresence = { macPassword.readPresence(pairedMacLink()) },
            currentPairingId = { api()?.pairingId },
            readSessions = { pairingId ->
                val client = api()?.takeIf { it.pairingId == pairingId } ?: throw LifeError.NotPaired
                client.readRetainedSessions()
            },
            readOnePassword = { pairingId ->
                val client = api()?.takeIf { it.pairingId == pairingId } ?: throw LifeError.NotPaired
                client.readOnePassword()
            },
        )
    }
}
