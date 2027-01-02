package com.ericedouard.life.browserturn

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** What explicit one-attempt approval the sign-in pauses for. */
@Serializable
enum class ApprovalKind {
    @SerialName("redirect") Redirect,
    @SerialName("uncertainAccount") UncertainAccount,
    Unknown,
}

/** Pending one-attempt approval metadata returned with `Outcome.ApprovalNeeded`. */
@Serializable
data class SignInApproval(
    val kind: ApprovalKind = ApprovalKind.Unknown,
    val targetOrigin: String = "",
    val targetHost: String = "",
)

/** Non-secret 1Password binding metadata enabling an owner-confirmed OTP on the active code challenge. */
@Serializable
data class OnePasswordOtp(
    val vaultId: String,
    val itemId: String,
    val itemVersion: String,
    val challengeOrigin: String,
)
