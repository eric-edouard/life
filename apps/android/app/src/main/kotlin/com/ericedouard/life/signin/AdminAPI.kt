package com.ericedouard.life.signin

import com.ericedouard.life.answers.WireWord
import com.ericedouard.life.answers.WireWordReader
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.phoneOnly
import com.ericedouard.life.connector.readable
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What macOS made of his computer's password on `POST /admin/run` (`AdminRun.swift`). */
@Serializable(with = AdminRunOutcome.Reader::class)
enum class AdminRunOutcome(override val wire: String) : WireWord {
    ACCEPTED("accepted"),
    REFUSED("refused"),
    NOT_ASKED("notAsked"),
    UNKNOWN("unknown");

    object Reader : WireWordReader<AdminRunOutcome>("AdminRunOutcome", entries, UNKNOWN)
}

@Serializable
internal data class AdminRunAnswer(val outcome: AdminRunOutcome = AdminRunOutcome.UNKNOWN)

/** His "Run once" on an admin command card (`POST /admin/run`), over the Mac link alone (`isSecret = true`). */
suspend fun LifeAPI.runAsAdmin(ref: String, cardVersion: String, password: String): AdminRunOutcome =
    readable<AdminRunAnswer>(
        phoneOnly(
            "/admin/run",
            buildJsonObject {
                put("ref", ref)
                put("cardVersion", cardVersion)
                put("password", password)
            },
            ADMIN_SECONDS,
            isSecret = true,
        ),
    ).outcome

/** macOS sudo `-v` check waits up to 20 s plus network margin. */
private const val ADMIN_SECONDS = 30L
