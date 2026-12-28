package com.ericedouard.life.connector

import com.ericedouard.life.connector.LifeError

/** Why Life cannot be reached right now: the one shared reason read by every out-of-reach surface. */
enum class OutOfReachReason {
    Offline,
    NotAnswering,
    UnknownPhone;

    val toastTitle: String get() = when (this) {
        Offline -> "You’re offline"
        NotAnswering -> "Your computer isn’t answering"
        UnknownPhone -> "Your computer doesn’t know this phone"
    }

    val messagingWords: String get() = when (this) {
        Offline -> "Connect to the internet to change chats."
        NotAnswering -> "Chat changes are unavailable until your computer answers."
        UnknownPhone -> "Chat changes are unavailable until your computer knows this phone again"
    }

    val shortLine: String get() = when (this) {
        Offline -> "This phone is offline."
        NotAnswering -> "Your computer isn’t answering right now."
        UnknownPhone -> LifeError.UnknownPhone.reason
    }

    val pageLoadLine: String get() = when (this) {
        Offline -> "This phone is offline."
        NotAnswering -> "Your computer isn’t answering right now."
        UnknownPhone -> "Your computer doesn’t know this phone right now. It’ll open once your computer knows it again."
    }

    val chatLoadLine: String get() = when (this) {
        Offline -> "This chat opens when you’re back online"
        NotAnswering -> "This chat opens when your computer answers"
        UnknownPhone -> "Your computer doesn’t know this phone right now. It’ll open once your computer knows it again."
    }

    val draftBlockedLine: String get() = when (this) {
        Offline -> "This phone is offline"
        NotAnswering -> "Your computer is offline"
        UnknownPhone -> LifeError.UnknownPhone.reason
    }

    companion object {
        const val UNKNOWN_PHONE_CONNECTION_LINE =
            "Your computer doesn’t know this phone right now. Life keeps trying. If this stays, or you removed this phone, pair again."
        const val UNKNOWN_PHONE_VOICE_LINE =
            "$UNKNOWN_PHONE_CONNECTION_LINE Recordings wait on this phone."
        const val WAITING_DELETED_LINE =
            "Answers, drafts and files still waiting on this phone will be deleted."
    }
}
