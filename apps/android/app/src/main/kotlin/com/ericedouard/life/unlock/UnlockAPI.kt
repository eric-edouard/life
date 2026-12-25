package com.ericedouard.life.unlock

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.phoneOnly
import com.ericedouard.life.connector.readable
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.Base64

/** Answer to `POST /unlock/start` (`Unlock.swift`, `unlock-routes.ts`). */
@Serializable
data class UnlockStartAnswer(
    val status: String,
    /** One-use 32-byte Curve25519 public key (base64), present when `status == "ready"`. */
    val key: String? = null,
    val why: String? = null,
)

/** Answer to `POST /unlock/finish` (`Unlock.swift`, `unlock-routes.ts`). */
@Serializable
data class UnlockFinishAnswer(
    val outcome: String,
    val why: String? = null,
    val cleared: Boolean? = null,
)

/** Unlock endpoints over the Mac link alone (`MCPClient+Unlock.swift`). */
interface UnlockTransport {
    suspend fun startUnlock(): UnlockStartAnswer
    suspend fun finishUnlock(sealed: ByteArray): UnlockFinishAnswer
}

/** Asks the Mac to prepare a lock-screen unlock and mint a one-use Curve25519 key (`POST /unlock/start`). */
suspend fun LifeAPI.startUnlock(): UnlockStartAnswer =
    readable(phoneOnly("/unlock/start", JsonObject(emptyMap()), UNLOCK_START_SECONDS, isSecret = true))

/** Sends the 304-byte HPKE-sealed password once (`POST /unlock/finish`). Never retried. */
suspend fun LifeAPI.finishUnlock(sealed: ByteArray): UnlockFinishAnswer =
    readable(
        phoneOnly(
            "/unlock/finish",
            buildJsonObject { put("sealed", Base64.getEncoder().encodeToString(sealed)) },
            UNLOCK_FINISH_SECONDS,
            isSecret = true,
        ),
    )

fun LifeAPI.asUnlockTransport(): UnlockTransport = object : UnlockTransport {
    override suspend fun startUnlock(): UnlockStartAnswer = this@asUnlockTransport.startUnlock()
    override suspend fun finishUnlock(sealed: ByteArray): UnlockFinishAnswer = this@asUnlockTransport.finishUnlock(sealed)
}

/** One try at unlocking his computer (`UnlockTry.swift`): asks biometrics only once the computer is ready. */
object UnlockTry {
    sealed interface End {
        /** Null answer: the sealed password left this phone and no answer came back (never re-sent). */
        data class Answered(val answer: UnlockFinishAnswer?) : End
        /** The computer said why before any password left this phone. */
        data class Refused(val why: String?) : End
        data object OutOfReach : End
        data object Cancelled : End
        data object BiometryChanged : End
    }

    suspend fun run(
        api: UnlockTransport,
        password: suspend () -> com.ericedouard.life.signin.MacPassword.Kept,
        sending: suspend () -> Unit,
    ): End {
        val start = try {
            api.startUnlock()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return End.OutOfReach
        }
        val key = if (start.status == "ready") UnlockSeal.decodePublicKey(start.key) else null
        if (key == null) return End.Refused(start.why)

        val sealed = when (val read = password()) {
            is com.ericedouard.life.signin.MacPassword.Kept.Cancelled -> return End.Cancelled
            com.ericedouard.life.signin.MacPassword.Kept.Gone -> return End.BiometryChanged
            is com.ericedouard.life.signin.MacPassword.Kept.Read -> try {
                UnlockSeal.seal(read.password, key)
            } catch (_: Exception) {
                return End.Refused(null)
            }
        }
        sending()
        return try {
            End.Answered(api.finishUnlock(sealed))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            End.Answered(null)
        }
    }
}

/** Mac checks lock state and generates a one-use key; up to 25 s (`MCPClient+Unlock.swift`). */
private const val UNLOCK_START_SECONDS = 25L
/** Mac types and waits for unlock confirmation; up to 55 s (`MCPClient+Unlock.swift`). */
private const val UNLOCK_FINISH_SECONDS = 55L
