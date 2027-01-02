package com.ericedouard.life.settings.hub

import com.ericedouard.life.settings.*

import com.ericedouard.life.connector.OutOfReachReason

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.padding
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.pendant.PendantState
import com.ericedouard.life.pendant.pendantState
import com.ericedouard.life.settings.privacy.connectedAppsLine
import com.ericedouard.life.signin.PhoneBiometry
import com.ericedouard.life.signin.VaultSummary
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.unlock.UnlockPage

private const val MAX_SKILL_TEXT_LENGTH = 2_000

/** Preferences home: editable preferences (`personality`, `format`, `approvals`), learned skills, instructions, and Developer mode. */
@Composable
internal fun PreferencesRows(app: App) {
    val store = app.store.settings
    val instructions = app.store.instructions
    WhileInFront { instructions.refresh() }
    var isShown by remember { mutableStateOf(store.isDeveloperShown) }
    val view = instructions.view
    if (view != null && view.preferences.isNotEmpty()) {
        SettingsHeading("How Life behaves")
        view.preferences.forEach { pref ->
            SettingsRow(
                pref.title,
                if (pref.isCustomized) "Custom" else "Default",
            ) { app.pages.open(SettingsPathPage(SettingsPath.Preference(pref.key))) }
        }
    }
    if (view != null && view.skills.isNotEmpty()) {
        SettingsHeading("Learned skills")
        view.skills.forEach { skill ->
            val stateWord = when (skill.status) {
                InstructionsView.LearnedSkillStatus.Active -> "On"
                InstructionsView.LearnedSkillStatus.Disabled -> "Off"
                InstructionsView.LearnedSkillStatus.Removed -> "Removed"
                InstructionsView.LearnedSkillStatus.Unknown -> "Unknown"
            }
            SettingsRow(skill.description, stateWord) {
                app.pages.open(SettingsPathPage(SettingsPath.LearnedSkill(skill.id)))
            }
        }
    }
    SettingsHeading("Instructions")
    SettingsRow("Your instructions", "Personality, replies and defaults") {
        app.pages.open(OwnWordsPage(null))
    }
    SettingsHeading("For building Life")
    SwitchRow("Developer mode", isOn = isShown) {
        isShown = it
        store.isDeveloperShown = it
    }
    if (isShown) {
        SettingsRow(app, SettingsPath.Developer, "Developer", "Building and testing")
    }
}

/** Editable detail page for a structured preference (`personality`, `format`, `approvals`, `#5416`). */
@Composable
internal fun PreferenceDetailContent(app: App, key: String) {
    val model = app.store.instructions
    WhileInFront { model.refresh() }
    val pref = model.view?.preference(key)
    val isOutOfReach = app.thread.outOfReachSince != null
    val title = pref?.title ?: "Preference"
    SettingsFrame(app, title, if (pref?.isCustomized == true) "Custom wording" else "Using default") {
        if (pref == null) {
            if (model.view != null) QuietNote("This preference isn’t available.")
            else QuietNote("Reading…")
            return@SettingsFrame
        }
        val field = rememberTextFieldState(pref.current)
        var failure by remember(pref.key, pref.line) { mutableStateOf<String?>(null) }
        val isThisBusy = model.busy == "pref:${pref.key}"
        val isMutatingDisabled = isOutOfReach || model.busy != null
        val trimmed = field.text.trim().toString()
        val canSave = !isMutatingDisabled && trimmed.isNotEmpty() && trimmed != pref.current
        if (isOutOfReach) {
            Said(
                if (app.thread.outOfReachReason == OutOfReachReason.UnknownPhone) OutOfReachReason.UnknownPhone.shortLine
                else "Last known, from before the connection was lost."
            )
        }
        SettingField(field, "What should Life do?", isOneLine = false, dictationHost = app.dictationHost, dictationTarget = "pref:${pref.key}")
        Pill(if (isThisBusy) "Saving…" else "Save changes", primary = true, Modifier.inset.padding(vertical = 4.dp)) {
            if (!canSave) return@Pill
            val request = pref.saveRequest(trimmed) ?: return@Pill
            failure = null
            model.change("pref:${pref.key}", InstructionChange.Apply(request)) { why -> failure = why }
        }
        if (pref.isCustomized && !isMutatingDisabled) {
            Pill("Reset to default", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                val request = pref.resetRequest() ?: return@Pill
                failure = null
                model.change("pref:${pref.key}", InstructionChange.Apply(request)) { why ->
                    failure = why
                    if (why == null) field.setTextAndPlaceCursorAtEnd(pref.defaultText)
                }
            }
        }
        failure?.let { Said(it, isProblem = true) }
        if (pref.defaultText.isNotBlank()) {
            SettingsHeading("Default")
            Said(pref.defaultText)
        }
    }
}

/** Detail page for one learned skill from scoped feedback (`LearnedSkillPage.swift`, `#5462`). */
@Composable
internal fun LearnedSkillContent(app: App, id: String) {
    val model = app.store.instructions
    WhileInFront { model.refresh() }
    val skill = model.view?.skill(id)
    val isOutOfReach = app.thread.outOfReachSince != null
    SettingsFrame(app, "Learned skill", skill?.description) {
        if (skill == null) {
            if (model.view != null) QuietNote("This skill is no longer available.")
            else QuietNote("Reading…")
            return@SettingsFrame
        }
        var editingBase by remember(skill.id) { mutableStateOf<InstructionsView.LearnedSkill?>(null) }
        var undo by remember(skill.id) { mutableStateOf<Pair<String, String>?>(null) }
        var failure by remember(skill.id) { mutableStateOf<String?>(null) }
        val isThisBusy = model.busy == "skill:${skill.id}"
        val isMutatingDisabled = isOutOfReach || model.busy != null

        fun applySkillChange(
            kind: InstructionsView.SkillChangeKind,
            newText: String? = null,
            target: InstructionsView.LearnedSkill = skill,
        ) {
            if (isMutatingDisabled) return
            val request = target.request(kind, newText) ?: return
            failure = null
            model.change("skill:${target.id}", InstructionChange.Apply(request)) { why ->
                failure = why
                if (why != null) return@change
                editingBase = null
                undo = if (kind == InstructionsView.SkillChangeKind.Edited && newText != null) {
                    model.view?.skill(target.id)?.takeIf { it.text == newText && it.at != target.at }?.let { it.at to target.text }
                } else {
                    null
                }
            }
        }

        if (isOutOfReach) {
            Said(
                if (app.thread.outOfReachReason == OutOfReachReason.UnknownPhone) OutOfReachReason.UnknownPhone.shortLine
                else "Last known, from before the connection was lost."
            )
        }
        val base = editingBase
        if (base != null) {
            val draft = rememberTextFieldState(base.text)
            val words = draft.text.trim().toString()
            val canSave = !isMutatingDisabled && words.isNotEmpty() && words != base.text && words.length <= MAX_SKILL_TEXT_LENGTH
            SettingField(draft, "How should Life handle this?", isOneLine = false, dictationHost = app.dictationHost, dictationTarget = "skill:${skill.id}")
            Pill(if (isThisBusy) "Saving…" else "Save changes", primary = true, Modifier.inset.padding(vertical = 4.dp)) {
                if (canSave) applySkillChange(InstructionsView.SkillChangeKind.Edited, words, target = base)
            }
            Pill("Cancel", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                if (model.busy == null) {
                    editingBase = null
                    failure = null
                }
            }
        } else {
            Said(skill.text, isLarge = true)
            SettingsHeading("Why Life learned this")
            Said(skill.reason)
            when (skill.status) {
                InstructionsView.LearnedSkillStatus.Active,
                InstructionsView.LearnedSkillStatus.Disabled,
                -> {
                    SwitchRow(
                        "Use this skill",
                        isOn = skill.status == InstructionsView.LearnedSkillStatus.Active,
                        isEnabled = !isMutatingDisabled,
                    ) { isOn ->
                        applySkillChange(
                            if (isOn) InstructionsView.SkillChangeKind.Enabled else InstructionsView.SkillChangeKind.Disabled,
                        )
                    }
                    Pill("Edit", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                        if (!isMutatingDisabled) {
                            editingBase = skill
                            failure = null
                        }
                    }
                    undo?.takeIf { it.first == skill.at }?.let { (_, oldText) ->
                        Pill("Undo edit", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                            applySkillChange(InstructionsView.SkillChangeKind.Edited, oldText)
                        }
                    }
                    Pill("Remove skill", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                        applySkillChange(InstructionsView.SkillChangeKind.Removed)
                    }
                }
                InstructionsView.LearnedSkillStatus.Removed -> {
                    Pill("Restore and turn on", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                        applySkillChange(InstructionsView.SkillChangeKind.Enabled)
                    }
                }
                InstructionsView.LearnedSkillStatus.Unknown -> {
                    QuietNote("This skill’s status isn’t recognized by this version of Life.")
                }
            }
        }
        failure?.let { Said(it, isProblem = true) }
    }
}

/** Security area split out from Privacy (`SecurityPage.swift`, `#5504`). */
@Composable
internal fun SecurityArea(app: App) {
    SettingsFrame(
        app,
        SettingsArea.Security.title,
        "Who can use Life, and what opens with your device.",
        SettingsAsk.of(SettingsArea.Security),
    ) { view ->
        val biometry = PhoneBiometry.current(LocalContext.current)
        val unlockState = app.store.unlockStore.state(view)
        val unlockDetail = if (unlockState.isReady) "On, with ${biometry.name}" else unlockState.summary(biometry)
        val summary by app.store.vaultSummary.state.collectAsStateWithLifecycle()
        WhileInFront { app.store.vaultSummary.refreshLocal() }
        val (vaultDetail, vaultFlagged) = securityVaultSummaryLine(summary)
        val vaultDetailAlpha by animateFloatAsState(
            targetValue = if (vaultDetail.isEmpty()) 0f else 1f,
            animationSpec = Motion.finiteSpec(Motion.Standard, isReducedMotion),
            label = "securityVaultDetailAlpha",
        )
        val place = com.ericedouard.life.pendant.pendantPlace(app).presence
        if (pendantState(app) == PendantState.Paired) {
            view.listed(place).firstOrNull { it.key == SettingsMap.HEY_LIFE_CHECK }?.let { setting ->
                SettingEditorOf(app, view, setting, isNamed = true)
            }
        }
        SettingsRow("Unlock from phone", unlockDetail) { app.pages.open(UnlockPage) }
        SettingsRow(app, SettingsPath.Codes, "Codes and passwords", "From your messages")
        SettingsRow(
            title = "Your Vault",
            detail = vaultDetail,
            isFlagged = vaultFlagged,
            detailColor = (if (vaultFlagged) Brand.current.flag else Brand.current.muted).copy(alpha = vaultDetailAlpha),
        ) { app.openSettings(SettingsOpening(listOf(SettingsPath.Vault))) }
        SettingsRow(app, SettingsPath.Privacy(PrivacyPage.ConnectedApps), "Connected apps", connectedAppsLine(view.pairedApps))
        val plugins = view.plugins
        val pendingPlugins = plugins.count { it.needsApproval == true || it.isPendingApproval }
        val brokenPlugins = plugins.count { it.error != null }
        val pluginsDetail = when {
            plugins.isEmpty() -> "None"
            pendingPlugins == 1 -> "1 needs review"
            pendingPlugins > 1 -> "$pendingPlugins need review"
            brokenPlugins == 1 -> "1 can’t run"
            brokenPlugins > 1 -> "$brokenPlugins can’t run"
            else -> {
                val onCount = plugins.count { it.isEnabled }
                if (onCount == 0) "${plugins.size} off" else "$onCount of ${plugins.size} on"
            }
        }
        SettingsRow(app, SettingsPath.Plugins, "Plugins", pluginsDetail)
        val changed = SettingsMap.changed(SettingsArea.Security, view, place).size
        SettingsRow(
            app,
            SettingsPath.Defaults(SettingsArea.Security),
            "Defaults",
            when (changed) {
                0 -> "Nothing changed"
                1 -> "1 setting changed"
                else -> "$changed settings changed"
            },
        )
    }
}

/** Detail line for Security's Your Vault row (§5.9): never counts computer password; empty string reserves height while unread. */
internal fun securityVaultSummaryLine(summary: VaultSummary.State): Pair<String, Boolean> {
    val logins = summary.logins
    val cards = summary.cards
    if (logins is VaultSummary.Read.Unread && cards is VaultSummary.Read.Unread) return "" to false
    if (logins is VaultSummary.Read.Failed && logins.last == null || cards is VaultSummary.Read.Failed && cards.last == null) {
        return "Couldn’t read what’s saved" to true
    }
    val loginCount = logins.lastValue ?: 0
    val cardCount = cards.lastValue?.count ?: 0
    if (loginCount == 0 && cardCount == 0) return "Logins and cards. None yet" to false
    val parts = buildList {
        if (loginCount > 0) add(if (loginCount == 1) "1 login" else "$loginCount logins")
        if (cardCount > 0) add(if (cardCount == 1) "1 card" else "$cardCount cards")
    }
    return parts.joinToString(", ") to false
}
