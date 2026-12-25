package com.ericedouard.life.settings.networks

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.messaging.NetworkMark
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.chatColours
import com.ericedouard.life.ui.small
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.text
import com.ericedouard.life.settings.with

/** Signals people on a network can see of the owner (`ChatSignal` in `ReceiptSign.swift`). */
enum class ChatSignal(val settingKey: String, val label: String, val switchTitle: String) {
    ReadReceipts("messaging.readReceipts", "read receipts", "They see when you’ve read"),
    Typing("messaging.typing", "typing", "They see when you type");

    fun isTakenBy(reach: NetworkReach): Boolean = when (this) {
        ReadReceipts -> reach.takes.readReceipts
        Typing -> reach.takes.typing
    }
}

/** What the other person's app draws under their newest message (`ReceiptSign.swift`). */
sealed interface ReceiptSign {
    data object Nothing : ReceiptSign
    /** Ticks under the message; `isLit` uses the network's own read colour. */
    data class Ticks(val count: Int, val isLit: Boolean) : ReceiptSign
    data class Words(val text: String) : ReceiptSign

    companion object {
        fun of(source: String, isRead: Boolean): ReceiptSign = when (source) {
            "whatsapp" -> Ticks(2, isLit = isRead)
            "telegram" -> Ticks(if (isRead) 2 else 1, isLit = false)
            "imessage" -> Words(if (isRead) "Read 14:02" else "Delivered")
            "messenger" -> Words(if (isRead) "Seen" else "Delivered")
            "instagram", "linkedin" -> if (isRead) Words("Seen") else Nothing
            else -> if (isRead) Words("Read") else Nothing
        }
    }
}

/** What people on one network actually see; `null` preserves unknown state (never claims privacy/"off"). */
data class SeenSignals(val read: Boolean?, val typing: Boolean?) {
    constructor(reach: NetworkReach, isOn: (ChatSignal) -> Boolean?) : this(
        read = if (!reach.takes.readReceipts) false else isOn(ChatSignal.ReadReceipts),
        typing = if (!reach.takes.typing) false else isOn(ChatSignal.Typing),
    )

    fun spoken(networkLabel: String): String {
        val readWords = when (read) {
            true -> "see that you read"
            false -> "don’t see that you read"
            null -> "may or may not see that you read"
        }
        val typingWords = when (typing) {
            true -> "see that you type"
            false -> "don’t see that you type"
            null -> "may or may not see that you type"
        }
        return "In $networkLabel, people $readWords, and $typingWords."
    }
}

/** Refused switches that have no row in front of the owner: another app's, or one the shown app can't take now. */
object MissedRefusals {
    fun lines(
        networks: List<NetworkReach>,
        shown: String,
        refusal: (source: String, signal: ChatSignal) -> String?,
    ): List<String> = networks.flatMap { network ->
        ChatSignal.entries.mapNotNull { signal ->
            if (network.source == shown && signal.isTakenBy(network)) return@mapNotNull null
            val why = refusal(network.source, signal) ?: return@mapNotNull null
            "${network.label} ${signal.label}. $why"
        }
    }
}

/**
 * Per-network read receipts and typing page (`ReadReceiptsPage.swift`, row B157):
 * shows their phone preview, the app picker grid, and the picked app's two switches.
 */
@Composable
internal fun ReadReceiptsContent(app: App) {
    val networksModel = app.store.networks
    WhileInFront { networksModel.refresh() }
    SettingsFrame(
        app,
        title = "Read receipts and typing",
        question = "What can people see?",
        ask = SettingsAsk.of(SettingsArea.Privacy),
    ) { view ->
        val networks = networksModel.reaches
        if (networks == null) {
            val problem = networksModel.problem
            if (problem != null) Said(problem, isProblem = true) else Said("One moment")
            return@SettingsFrame
        }
        if (networks.isEmpty()) {
            Said("Connect a messaging app first.", isLarge = true)
            return@SettingsFrame
        }
        var picked by remember { mutableStateOf<String?>(null) }
        val network = networks.firstOrNull { it.source == picked } ?: networks.first()
        val settingsModel = app.store.settingsModel

        fun isOn(signal: ChatSignal, reach: NetworkReach): Boolean? {
            val setting = view.setting(signal.settingKey) ?: return null
            val shown = settingsModel.shown(setting)?.takeIf(setting::isKnown) ?: return null
            return shown.parts[reach.source]?.isOn == true
        }

        val seen = SeenSignals(network) { isOn(it, network) }
        Column(
            Modifier.fillMaxWidth().inset.padding(vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            TheirPhonePreview(network.source, seen, Modifier.clearAndSetSemantics { contentDescription = seen.spoken(network.label) })
            BasicText("Their phone, in ${network.label}", style = small(Brand.current.muted))
            ReceiptsAppGrid(networks, network, { SeenSignals(it) { sig -> isOn(sig, it) } }) { picked = it }
        }

        val isOffline = app.thread.outOfReachSince != null
        Column(Modifier.fillMaxWidth().alpha(if (isOffline) 0.5f else 1f)) {
            for (signal in ChatSignal.entries) {
                val setting = view.setting(signal.settingKey)
                val shown = setting?.let { settingsModel.shown(it)?.takeIf(it::isKnown) }
                if (!signal.isTakenBy(network)) {
                    PlainRow(signal.switchTitle, "Not available right now")
                } else if (setting == null || shown == null) {
                    PlainRow(signal.switchTitle, Setting.CANT_TELL)
                } else {
                    SwitchRow(
                        title = signal.switchTitle,
                        isOn = shown.parts[network.source]?.isOn == true,
                    ) { next ->
                        if (!isOffline) {
                            networksModel.setSignalRefusal(network.source, signal, null)
                            settingsModel.changePart(
                                setting,
                                kept = { networksModel.setSignalRefusal(network.source, signal, null) },
                                lost = { why -> networksModel.setSignalRefusal(network.source, signal, why) },
                            ) { it.with(network.source, JsonPrimitive(next)) }
                        }
                    }
                    networksModel.signalRefusal(network.source, signal)?.let { Said(it, isProblem = true) }
                }
            }
        }
        val missed = MissedRefusals.lines(networks, shown = network.source, refusal = networksModel::signalRefusal)
        missed.forEach { Said(it, isProblem = true) }
        if (network.takes.readReceipts) {
            Said("Off, opening a chat in Life tells nobody.")
        }
    }
}

@Composable
private fun TheirPhonePreview(source: String, seen: SeenSignals, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val colours = chatColours(source)
    val sign = seen.read?.let { ReceiptSign.of(source, isRead = it) }
    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(24.dp))
            .background(brand.card)
            .padding(horizontal = 16.dp, vertical = 18.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            Modifier
                .clip(RoundedCornerShape(16.dp))
                .background(brand.tint)
                .padding(horizontal = 12.dp, vertical = 8.dp),
        ) {
            BasicText("See you at the market?", style = body(brand.ink))
        }
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Box(
                Modifier
                    .clip(RoundedCornerShape(16.dp))
                    .background(colours.sent)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
            ) {
                BasicText("Yes! Shall we say ten?", style = body(colours.text))
            }
            Box(Modifier.heightIn(min = 18.dp).padding(end = 4.dp), contentAlignment = Alignment.CenterEnd) {
                when (sign) {
                    null -> BasicText(Setting.CANT_TELL, style = small(brand.muted))
                    ReceiptSign.Nothing -> {}
                    is ReceiptSign.Ticks -> Row(horizontalArrangement = Arrangement.spacedBy((-4).dp)) {
                        repeat(sign.count) {
                            Icon(
                                painterResource(R.drawable.ic_tick),
                                contentDescription = null,
                                modifier = Modifier.size(14.dp),
                                tint = if (sign.isLit) brand.ai else brand.muted,
                            )
                        }
                    }
                    is ReceiptSign.Words -> BasicText(sign.text, style = small(brand.muted))
                }
            }
        }
        Box(Modifier.heightIn(min = 28.dp), contentAlignment = Alignment.CenterStart) {
            when (seen.typing) {
                true -> Row(
                    Modifier
                        .clip(RoundedCornerShape(16.dp))
                        .background(brand.tint)
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    repeat(3) { Box(Modifier.size(6.dp).background(brand.muted, CircleShape)) }
                }
                null -> BasicText(Setting.CANT_TELL, style = small(brand.muted))
                false -> {}
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReceiptsAppGrid(
    networks: List<NetworkReach>,
    selectedNetwork: NetworkReach,
    seenOf: (NetworkReach) -> SeenSignals,
    onPick: (String) -> Unit,
) {
    val brand = Brand.current
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (app in networks) {
            val isPicked = app.source == selectedNetwork.source
            val spoken = seenOf(app).spoken(app.label)
            Column(
                Modifier
                    .widthIn(min = 76.dp)
                    .heightIn(min = 64.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(if (isPicked) brand.tint else brand.page)
                    .clickable(role = Role.RadioButton) { onPick(app.source) }
                    .padding(horizontal = 10.dp, vertical = 8.dp)
                    .semantics {
                        selected = isPicked
                        contentDescription = app.label
                        stateDescription = spoken
                    },
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                NetworkMark(app.source, Modifier.size(28.dp))
                BasicText(app.label, style = small(brand.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}
