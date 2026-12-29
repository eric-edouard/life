package com.ericedouard.life.thread

import com.ericedouard.life.answers.NeedRow
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.bankApp
import com.ericedouard.life.answers.isBrokenSetup
import com.ericedouard.life.answers.payCode
import com.ericedouard.life.cards.RequestMediaGallery
import com.ericedouard.life.cards.activeVisual
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

/**
 * Pairing-scoped local presentation state for quietly dismissed thread appearances (`#5489`).
 * Stores only SHA-256 digests and monotonic eviction order (never prose, refs, or URLs on disk) and resurfaces
 * an appearance whenever its actionable version or decision evidence changes.
 */
@Serializable
data class DismissedThreadAppearances(
    /** SHA-256 hex digest of the active pairing (`origin` + `clientId`), or null when unscoped. */
    val scope: String? = null,
    val nextOrder: Long = 1L,
    val entries: List<Entry> = emptyList(),
) {
    @Serializable
    data class Entry(
        /** SHA-256 hex digest of the request `ref`. */
        val k: String,
        /** SHA-256 hex digest of actionable version and decision evidence (`signature(card)`). */
        val s: String,
        /** Monotonic insertion order for deterministic bounded eviction. */
        val n: Long,
    )

    /** Records quiet dismissal of `ask`'s current appearance. Returns unchanged state if `ask` has no open card. */
    fun dismiss(ask: RequestThreadItem): DismissedThreadAppearances {
        val sig = signature(ask) ?: return this
        val key = refDigest(ask.ref)
        val order = nextOrder.coerceAtLeast(1L)
        val updated = entries.filterNot { it.k == key } + Entry(k = key, s = sig, n = order)
        return copy(nextOrder = order + 1L, entries = enforceCap(updated))
    }

    /** Reverses quiet dismissal for `ref`. */
    fun undo(ref: String): DismissedThreadAppearances {
        val key = refDigest(ref)
        val filtered = entries.filterNot { it.k == key }
        return if (filtered.size == entries.size) this else copy(entries = filtered)
    }

    /** Whether `ask`'s current actionable version and decision evidence match a dismissed appearance. */
    fun isDismissed(ask: RequestThreadItem): Boolean {
        val sig = signature(ask) ?: return false
        val key = refDigest(ask.ref)
        return entries.firstOrNull { it.k == key }?.s == sig
    }

    /** Keeps only entries matching an open, live waiting request with the same signature, bounded by [MAX_ENTRIES]. */
    fun prune(liveAsks: List<RequestThreadItem>): DismissedThreadAppearances {
        val liveSignatures = HashMap<String, String>(liveAsks.size)
        for (ask in liveAsks) {
            val card = ask.card ?: continue
            if (!ask.isAnswerable || card.replacedBy != null || card.isBrokenSetup) continue
            liveSignatures[refDigest(ask.ref)] = signature(card)
        }
        val kept = enforceCap(entries.filter { liveSignatures[it.k] == it.s })
        return if (kept == entries) this else copy(entries = kept)
    }

    /** Merges in-memory entries onto a matching-scope persisted snapshot; ignores mismatched scopes completely. */
    fun mergeMatching(saved: DismissedThreadAppearances): DismissedThreadAppearances {
        if (saved.scope != scope) return this
        val byKey = LinkedHashMap<String, Entry>()
        for (entry in saved.entries) {
            val prior = byKey[entry.k]
            if (prior == null || entry.n >= prior.n) byKey[entry.k] = entry
        }
        var maxOrder = maxOf(nextOrder.coerceAtLeast(1L), saved.nextOrder.coerceAtLeast(1L))
        for (local in entries) {
            byKey[local.k] = Entry(k = local.k, s = local.s, n = maxOrder++)
        }
        val merged = enforceCap(byKey.values.sortedBy { it.n })
        return copy(nextOrder = maxOrder, entries = merged)
    }

    companion object {
        const val MAX_ENTRIES = 128

        /** Opaque pairing scope digest so dismissed state never crosses pairings or leaks origins/client IDs on disk. */
        fun pairingScope(origin: String?, clientId: String?): String? {
            val cleanOrigin = origin?.trim().orEmpty()
            val cleanClient = clientId?.trim().orEmpty()
            if (cleanOrigin.isEmpty() && cleanClient.isEmpty()) return null
            return sha256Hex("$cleanOrigin\u0000$cleanClient")
        }

        /** Opaque SHA-256 hex digest key for a request ref. */
        fun refDigest(ref: String): String = sha256Hex(ref)

        /** Digest of actionable version and decision evidence, or null when `ask` carries no open card. */
        fun signature(ask: RequestThreadItem): String? = ask.card?.let(::signature)

        /**
         * Deterministic SHA-256 digest of the actionable version and decision evidence of an open request.
         * Excludes wall clock, time zones, `at`, `pushId`, `ridesOn`, `edits`, `recommended`, `draft.recent`,
         * and other incidental refresh metadata.
         */
        fun signature(card: RequestForOwner): String {
            val digest = MessageDigest.getInstance("SHA-256")
            fun feed(tag: String, value: String?) {
                digest.update(tag.toByteArray(Charsets.UTF_8))
                digest.update(0)
                if (value != null) {
                    val bytes = value.toByteArray(Charsets.UTF_8)
                    digest.update("1:${bytes.size}:".toByteArray(Charsets.UTF_8))
                    digest.update(bytes)
                } else {
                    digest.update("0:".toByteArray(Charsets.UTF_8))
                }
                digest.update(0)
            }

            fun feedSaid(prefix: String, said: RequestForOwner.Said?) {
                if (said == null) {
                    feed(prefix, null)
                    return
                }
                feed("$prefix.at", said.at)
                feed("$prefix.by", said.by)
                feed("$prefix.channel", said.channel)
                feed("$prefix.to", said.to)
                feed("$prefix.text", said.text)
            }

            fun glyphName(glyph: NeedRow.Glyph): String = when (glyph) {
                NeedRow.Glyph.BANK -> "bank"
                NeedRow.Glyph.CARD -> "card"
                NeedRow.Glyph.PERSON -> "person"
                NeedRow.Glyph.AMOUNT -> "amount"
                NeedRow.Glyph.LINK -> "link"
                NeedRow.Glyph.NOTE -> "note"
            }

            feed("ref", card.ref)
            feed("cardVersion", card.cardVersion)
            feed("replaces", card.replaces)
            feed("title", card.title.trim())
            feed("question", card.question.trim())
            feed("context", card.context?.trim())
            feed("deadline", card.deadline?.toEpochMilli()?.toString())
            feed("onSilence", card.onSilence)
            feed("blockedBy", card.blockedBy?.at)
            feed("handEditedAt", card.handEditedAt)
            // A Send that failed brings a hidden row back; with none, what he hid before this stays hidden.
            card.notSent?.let { feed("notSent", it.at) }

            feedSaid("said", card.said)
            feedSaid("since", card.since)

            feed("options.count", card.options.size.toString())
            card.options.forEachIndexed { i, option ->
                feed("opt[$i].id", option.id)
                feed("opt[$i].label", option.label)
                feed("opt[$i].role", option.role?.wire)
                feed("opt[$i].takes", option.takes?.wire)
                feed("opt[$i].plainNo", if (option.plainNo) "1" else "0")
                feed("opt[$i].showsComputer", if (option.showsComputer) "1" else "0")
            }

            val visual = card.activeVisual
            if (visual != null) {
                feed("visual.title", visual.title)
                feed("visual.fallback", visual.fallback)
                feed("visual.html", visual.html)
                feed("visual.refs.count", visual.refs.size.toString())
                visual.refs.forEachIndexed { i, ref -> feed("visual.ref[$i]", ref) }
            } else {
                feed("visual", null)
            }

            feed("needs.count", card.needs.size.toString())
            card.needs.forEachIndexed { i, need ->
                feed("need[$i].kind", need.kind.wire)
                feed("need[$i].line", need.line)
                val rows = need.rows
                feed("need[$i].rows.count", rows.size.toString())
                rows.forEachIndexed { j, row ->
                    feed("need[$i].row[$j].glyph", glyphName(row.glyph))
                    feed("need[$i].row[$j].text", row.text)
                    feed("need[$i].row[$j].detail", row.detail)
                    feed("need[$i].row[$j].figure", if (row.isFigure) "1" else "0")
                    when (val action = row.action) {
                        is NeedRow.Action.Copy -> feed("need[$i].row[$j].action", "copy:${action.label}:${action.text}")
                        is NeedRow.Action.Open -> feed("need[$i].row[$j].action", "open:${action.label}:${action.url}")
                        null -> feed("need[$i].row[$j].action", null)
                    }
                }
                feed("need[$i].place", need.place)
                feed("need[$i].place.googleMaps", need.googleMapsUrl)
                feed("need[$i].place.appleMaps", need.appleMapsUrl)
                feed("need[$i].place.bolt", need.boltUrl)
                need.call?.let { call ->
                    feed("need[$i].call.name", call.name)
                    feed("need[$i].call.number", call.number)
                    feed("need[$i].call.role", call.role)
                    feed("need[$i].call.source", call.source)
                    feed("need[$i].call.url", call.url)
                }
                need.adminCommand?.let { admin ->
                    feed("need[$i].admin.cmd", admin.commandLine)
                    feed("need[$i].admin.computer", admin.computer)
                    feed("need[$i].admin.affects", admin.affects)
                    feed("need[$i].admin.uses", admin.uses.joinToString("\u0000"))
                }
                feed("need[$i].signInSite", need.signInSite)
                feed("need[$i].signInAccount", need.signInAccount)
                need.code?.let { code ->
                    feed("need[$i].code.text", code.text)
                    feed("need[$i].code.label", code.label)
                    feed("need[$i].code.copy", if (code.canCopy) "1" else "0")
                }
                val steps = need.steps.orEmpty()
                if (need.steps != null) {
                    feed("need[$i].steps.count", steps.size.toString())
                    steps.forEachIndexed { j, step ->
                        feed("need[$i].step[$j].text", step.text)
                        feed("need[$i].step[$j].check", step.check)
                        feed("need[$i].step[$j].freeGb", step.freeGb?.toString())
                        feed("need[$i].step[$j].status", step.status)
                    }
                }
            }

            feed("bankApp", card.bankApp?.name)
            feed("doneSeenBy", card.doneSeenBy?.wire)
            val doneSeen = card.doneSeen
            if (doneSeen != null) {
                feed("doneSeen.state", doneSeen.state.wire)
                feed("doneSeen.line", doneSeen.line)
            } else {
                feed("doneSeen", null)
            }

            val payCode = card.payCode
            if (payCode != null) {
                feed("payCode.payload", payCode.payload)
                feed("payCode.source", payCode.source)
                feed("payCode.ref", payCode.ref)
                feed("payCode.amount", payCode.amount)
                feed("payCode.invoiceAmount", payCode.invoiceAmount)
                feed("payCode.payee", payCode.payee)
            } else {
                feed("payCode", null)
            }

            val contextPictures = RequestMediaGallery.contextPictures(card.ref, card.lifeLinks).items
            feed("pictures.count", contextPictures.size.toString())
            contextPictures.forEachIndexed { i, item -> feed("picture[$i].id", item.id) }

            feed("reviewFiles.count", card.reviewFiles.size.toString())
            card.reviewFiles.forEachIndexed { i, file ->
                feed("reviewFile[$i].id", file.id)
                feed("reviewFile[$i].sha256", file.sha256)
                feed("reviewFile[$i].name", file.name)
                feed("reviewFile[$i].mime", file.mime)
                feed("reviewFile[$i].size", file.size.toString())
                feed("reviewFile[$i].label", file.label)
                feed("reviewFile[$i].optionId", file.optionId)
                feed("reviewFile[$i].changed", if (file.isChanged) "1" else "0")
                feed("reviewFile[$i].available", if (file.isAvailable) "1" else "0")
            }

            val draftFiles = card.draft?.files.orEmpty()
            feed("draftFiles.count", draftFiles.size.toString())
            draftFiles.forEachIndexed { i, file ->
                feed("draftFile[$i].name", file.name)
                feed("draftFile[$i].size", file.size.toString())
                feed("draftFile[$i].mime", file.mime)
            }

            feed("desktopSurface", card.desktopSurface?.wire)
            val handoff = card.computerHandoff
            if (handoff != null) {
                feed("handoff.id", handoff.id)
                feed("handoff.title", handoff.title)
                feed("handoff.state", handoff.state.wire)
                feed("handoff.requestedAt", handoff.requestedAt.toEpochMilli().toString())
                feed("handoff.acknowledgedAt", handoff.acknowledgedAt?.toEpochMilli()?.toString())
                feed("handoff.nextStep", handoff.nextStep)
            } else {
                feed("handoff", null)
            }

            feed("plan.count", card.plan.size.toString())
            card.plan.forEachIndexed { i, step ->
                feed("plan[$i].by", step.by.wire)
                feed("plan[$i].text", step.text)
                feed("plan[$i].when", step.`when`)
                feed("plan[$i].channel", step.channel)
            }
            feed("gathered", card.gathered?.text)

            val revision = card.revision
            if (revision != null) {
                feed("revision.at", revision.at)
                feed("revision.state", revision.state.wire)
                feed("revision.words", revision.words)
            } else {
                feed("revision", null)
            }
            val revised = card.revised
            if (revised != null) {
                feed("revised.at", revised.at)
                feed("revised.words", revised.words)
            } else {
                feed("revised", null)
            }
            feed("changed", card.changed.takeIf { it.isNotEmpty() }?.joinToString(",") { it.wire })

            feed("confirm.count", card.confirm.size.toString())
            card.confirm.forEachIndexed { i, nested ->
                feed("confirm[$i].ref", nested.ref)
                feed("confirm[$i].cardVersion", nested.cardVersion)
                feed("confirm[$i].title", nested.title)
                feed("confirm[$i].question", nested.question)
            }

            return digest.digest().joinToString("") { "%02x".format(it) }
        }

        private fun enforceCap(entries: List<Entry>): List<Entry> =
            if (entries.size <= MAX_ENTRIES) entries else entries.sortedBy { it.n }.takeLast(MAX_ENTRIES)

        private fun sha256Hex(text: String): String =
            MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
    }
}

/**
 * Disk persistence for [DismissedThreadAppearances] under an opaque scope filename so dismissed state never crosses
 * pairings or leaves raw origins/client IDs on disk.
 */
class DismissedAppearancesStore(
    private val dir: File,
    private val currentScope: () -> String?,
) {
    private val json = Json { ignoreUnknownKeys = true }

    @Synchronized
    fun load(scope: String? = currentScope()): DismissedThreadAppearances {
        val active = scope ?: return DismissedThreadAppearances()
        if (active != currentScope()) return DismissedThreadAppearances(scope = active)
        val file = File(dir, "$active.json")
        val decoded = runCatching { json.decodeFromString<DismissedThreadAppearances>(file.readText()) }.getOrNull()
        return if (decoded != null && decoded.scope == active) decoded else DismissedThreadAppearances(scope = active)
    }

    @Synchronized
    fun save(state: DismissedThreadAppearances) {
        val active = currentScope() ?: return
        val scope = state.scope ?: return
        if (scope != active) return
        val file = File(dir, "$scope.json")
        val next = File(dir, "$scope.json.next")
        runCatching {
            dir.mkdirs()
            next.writeText(json.encodeToString(state))
            if (!next.renameTo(file)) {
                try {
                    Files.move(next.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
                } catch (_: Exception) {
                    Files.move(next.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
                }
            }
        }.onFailure { next.delete() }
    }

    @Synchronized
    fun dropOthers(keepingScope: String? = currentScope()) {
        val keptFile = keepingScope?.let { "$it.json" }
        dir.listFiles()?.filter { it.name != keptFile }?.forEach { it.delete() }
    }

    @Synchronized
    fun clear() {
        runCatching { dir.deleteRecursively() }
    }
}
