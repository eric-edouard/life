package com.ericedouard.life.dictation

/**
 * What one composer (`AskField` / `ChatComposer`) speaks to (port of Swift `ComposerOwner.swift`, `#5342`).
 * One source of truth for whether Send is allowed while a page loads and whether active dictation survives navigation.
 */
sealed interface ComposerOwner {
    data object Thread : ComposerOwner
    data class Ask(val id: String, val ref: String?) : ComposerOwner
    data class Voices(val id: String) : ComposerOwner
    data class Settled(val id: String) : ComposerOwner
    data class Matter(val id: String, val resolved: Boolean) : ComposerOwner
    data class Profile(val id: String, val resolved: Boolean) : ComposerOwner
    data class Naming(val target: String) : ComposerOwner
    data class Chat(val key: String) : ComposerOwner
    data object PluginChat : ComposerOwner

    /** Whether dictation audio may be saved on disk for crash/retry recovery. False for the ephemeral side chat. */
    val keepsDictationRecovery: Boolean
        get() = this !is PluginChat

    /** False while an Ask, Matter, or Profile page is still loading or unresolved. */
    val canSend: Boolean
        get() = when (this) {
            is Ask -> ref != null
            is Matter -> resolved
            is Profile -> resolved
            else -> true
        }

    /** True when `this` was a loading overlay that resolved in place on the same presentation. */
    fun resolvedInto(next: ComposerOwner): Boolean = when {
        this is Ask && next is Ask -> id == next.id && ref == null && next.ref != null
        this is Matter && next is Matter -> id == next.id && !resolved && next.resolved
        this is Profile && next is Profile -> id == next.id && !resolved && next.resolved
        else -> false
    }

    /**
     * True when navigating from `this` to `next` keeps typed words and active dictation alive:
     * same owner, a loading overlay resolving in place, or returning from a Matter back to the main Life thread (`#5342`).
     * Chats, other overlays, and reverse navigation (`Thread -> Matter`) never carry across.
     */
    fun continuesComposer(next: ComposerOwner): Boolean =
        this == next || resolvedInto(next) || (this is Matter && next is Thread)

    /** True when continuity switches destination (`Matter -> Thread`), so any pending auto-send MUST be disarmed. */
    fun disarmsPendingSend(next: ComposerOwner): Boolean =
        this != next && !resolvedInto(next) && continuesComposer(next)
}
