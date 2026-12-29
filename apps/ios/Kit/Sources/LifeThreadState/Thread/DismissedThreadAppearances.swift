import CryptoKit
import Foundation
import LifeWire

/// Pairing-scoped local presentation state for quietly dismissed independent `From Life` thread appearances.
/// Stores only SHA-256 digests and monotonic eviction order (never request prose, refs, or URLs on disk) and
/// resurfaces an appearance whenever its actionable version or decision evidence changes.
public struct DismissedThreadAppearances: Codable, Equatable, Sendable {
    public struct Entry: Codable, Equatable, Sendable {
        /// SHA-256 hex digest of the request `ref`.
        public let k: String
        /// SHA-256 hex digest of actionable version + decision evidence (`signature(for:)`).
        public let s: String
        /// Monotonic insertion order for deterministic bounded eviction.
        public let n: UInt64

        public init(k: String, s: String, n: UInt64) {
            (self.k, self.s, self.n) = (k, s, n)
        }
    }

    public static let maxEntries = 128

    /// SHA-256 hex digest of the active pairing (`origin` + `clientID`), or nil when unscoped.
    public var scope: String?
    public private(set) var nextOrder: UInt64
    public private(set) var entries: [Entry]

    public init(scope: String? = nil, nextOrder: UInt64 = 1, entries: [Entry] = []) {
        self.scope = scope
        self.nextOrder = max(1, nextOrder)
        self.entries = entries
    }

    /// Opaque pairing scope digest so dismissed state never crosses pairings or leaks origins/client IDs on disk.
    public static func pairingScope(origin: URL?, clientID: String?) -> String? {
        let trimmedClient = clientID?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard origin != nil || !trimmedClient.isEmpty else { return nil }
        return sha256Hex("\(origin?.absoluteString ?? "")\0\(trimmedClient)")
    }

    /// Opaque digest key for a request ref.
    public static func refDigest(_ ref: String) -> String {
        sha256Hex(ref)
    }

    /// Deterministic SHA-256 digest of the actionable version and decision evidence of an open request.
    /// Includes `cardVersion`, title/question/options, `context`, `said`, `since`, `needs` (including place details),
    /// `activeVisual`, `bankApp`/`doneSeenBy`/`doneSeen`, `payCode`, context pictures/review files/draft files,
    /// `computerHandoff`/`desktopSurface`, `plan`, `deadline`, `onSilence`, revision/edit markers and nested `confirm`
    /// versions. Excludes wall clock, time zones, `at`, `pushId`, `ridesOn`, `edits`, `recommended`, `draft.recent`,
    /// translations, icons and other incidental refresh metadata.
    public static func signature(for ask: RequestThreadItem) -> String? {
        guard let card = ask.requestForOwner else { return nil }
        return signature(for: card)
    }

    public static func signature(for card: RequestForOwner) -> String {
        var hasher = SHA256()

        func feed(_ tag: String, _ value: String?) {
            hasher.update(data: Data(tag.utf8))
            hasher.update(data: Data([0]))
            if let value {
                let bytes = Data(value.utf8)
                hasher.update(data: Data("1:\(bytes.count):".utf8))
                hasher.update(data: bytes)
            } else {
                hasher.update(data: Data("0:".utf8))
            }
            hasher.update(data: Data([0]))
        }

        func feedSaid(_ prefix: String, _ said: RequestForOwner.Said?) {
            guard let said else {
                feed(prefix, nil)
                return
            }
            feed("\(prefix).at", said.at)
            feed("\(prefix).by", said.by)
            feed("\(prefix).channel", said.channel)
            feed("\(prefix).to", said.to)
            feed("\(prefix).text", said.text)
        }

        func glyphName(_ glyph: NeedRow.Glyph) -> String {
            switch glyph {
            case .bank: "bank"
            case .card: "card"
            case .person: "person"
            case .amount: "amount"
            case .link: "link"
            case .note: "note"
            }
        }

        feed("ref", card.ref)
        feed("cardVersion", card.cardVersion)
        feed("replaces", card.replaces)
        feed("title", card.title.trimmingCharacters(in: .whitespacesAndNewlines))
        feed("question", card.question.trimmingCharacters(in: .whitespacesAndNewlines))
        feed("context", card.context?.trimmingCharacters(in: .whitespacesAndNewlines))
        feed("deadline", card.deadline.map { String(Int64(($0.timeIntervalSince1970 * 1000).rounded())) })
        feed("onSilence", card.onSilence)
        feed("blockedBy", card.blockedBy?.at)
        feed("handEditedAt", card.handEditedAt)
        // A Send that failed brings a hidden row back; with none, what he hid before this stays hidden.
        if let notSent = card.notSent { feed("notSent", notSent.at) }

        feedSaid("said", card.said)
        feedSaid("since", card.since)

        feed("options.count", String(card.options.count))
        for (i, option) in card.options.enumerated() {
            feed("opt[\(i)].id", option.id)
            feed("opt[\(i)].label", option.label)
            feed("opt[\(i)].role", option.role?.rawValue)
            feed("opt[\(i)].takes", option.takes?.rawValue)
            feed("opt[\(i)].plainNo", option.plainNo.map { $0 ? "1" : "0" })
            feed("opt[\(i)].showsComputer", option.showsComputer.map { $0 ? "1" : "0" })
        }

        if let visual = card.activeVisual {
            feed("visual.title", visual.title)
            feed("visual.fallback", visual.fallback)
            feed("visual.html", visual.html)
            feed("visual.refs.count", String(visual.refs.count))
            for (i, ref) in visual.refs.enumerated() {
                feed("visual.ref[\(i)]", ref)
            }
        } else {
            feed("visual", nil)
        }

        let needs = card.needs ?? []
        feed("needs.count", String(needs.count))
        for (i, need) in needs.enumerated() {
            feed("need[\(i)].kind", need.kind.rawValue)
            feed("need[\(i)].line", need.line)
            let rows = need.rows
            feed("need[\(i)].rows.count", String(rows.count))
            for (j, row) in rows.enumerated() {
                feed("need[\(i)].row[\(j)].glyph", glyphName(row.glyph))
                feed("need[\(i)].row[\(j)].text", row.text)
                feed("need[\(i)].row[\(j)].detail", row.detail)
                feed("need[\(i)].row[\(j)].figure", row.isFigure ? "1" : "0")
                switch row.action {
                case .copy(let value, let label):
                    feed("need[\(i)].row[\(j)].action", "copy:\(label):\(value)")
                case .open(let url, let label):
                    feed("need[\(i)].row[\(j)].action", "open:\(label):\(url.absoluteString)")
                case nil:
                    feed("need[\(i)].row[\(j)].action", nil)
                }
            }
            if let place = need.placeBlock {
                feed("need[\(i)].place.name", place.name)
                feed("need[\(i)].place.address", place.address)
            }
            feed("need[\(i)].place.googleMaps", need.httpsGoogleMapsURL?.absoluteString)
            feed("need[\(i)].place.appleMaps", need.httpsAppleMapsURL?.absoluteString)
            feed("need[\(i)].place.bolt", need.httpsBoltURL?.absoluteString)
            if let call = need.call {
                feed("need[\(i)].call.name", call.name)
                feed("need[\(i)].call.number", call.number)
                feed("need[\(i)].call.role", call.role)
                feed("need[\(i)].call.source", call.source)
                feed("need[\(i)].call.url", call.url.absoluteString)
            }
            if let admin = need.adminCommand {
                feed("need[\(i)].admin.cmd", admin.commandLine)
                feed("need[\(i)].admin.computer", admin.computer)
                feed("need[\(i)].admin.affects", admin.affects)
                feed("need[\(i)].admin.uses", admin.uses.joined(separator: "\0"))
            }
            feed("need[\(i)].signInURL", need.signInURL?.absoluteString)
            feed("need[\(i)].signInAccount", need.signInAccount)
            if let code = need.codeNeed {
                feed("need[\(i)].code.text", code.text)
                feed("need[\(i)].code.label", code.label)
                feed("need[\(i)].code.copy", code.canCopy ? "1" : "0")
            }
            if let steps = need.steps {
                feed("need[\(i)].steps.count", String(steps.count))
                for (j, step) in steps.enumerated() {
                    feed("need[\(i)].step[\(j)].text", step.text)
                    feed("need[\(i)].step[\(j)].check", step.check)
                    feed("need[\(i)].step[\(j)].freeGb", step.freeGb.map { String($0) })
                    feed("need[\(i)].step[\(j)].status", step.status)
                }
            }
        }

        feed("bankApp", card.bankApp?.rawValue)
        feed("doneSeenBy", card.doneSeenBy?.rawValue)
        if let doneSeen = card.doneSeen {
            feed("doneSeen.state", doneSeen.state.rawValue)
            feed("doneSeen.line", doneSeen.line)
        } else {
            feed("doneSeen", nil)
        }

        if let payCode = card.payCode {
            feed("payCode.payload", payCode.payload)
            feed("payCode.source", payCode.source)
            feed("payCode.ref", payCode.ref)
            feed("payCode.amount", payCode.amount)
            feed("payCode.invoiceAmount", payCode.invoiceAmount)
            feed("payCode.payee", payCode.payee)
        } else {
            feed("payCode", nil)
        }

        let contextPictures = RequestMediaGallery.contextPictures(card: card.ref, lifeLinks: card.lifeLinks).items
        feed("pictures.count", String(contextPictures.count))
        for (i, item) in contextPictures.enumerated() {
            feed("picture[\(i)].id", item.source.stableID)
        }

        let reviewFiles = card.reviewFiles ?? []
        feed("reviewFiles.count", String(reviewFiles.count))
        for (i, file) in reviewFiles.enumerated() {
            feed("reviewFile[\(i)].id", file.id)
            feed("reviewFile[\(i)].sha256", file.sha256)
            feed("reviewFile[\(i)].name", file.name)
            feed("reviewFile[\(i)].mime", file.mime)
            feed("reviewFile[\(i)].size", String(file.size))
            feed("reviewFile[\(i)].label", file.label)
            feed("reviewFile[\(i)].optionId", file.optionId)
            feed("reviewFile[\(i)].changed", file.isChanged ? "1" : "0")
            feed("reviewFile[\(i)].available", file.isAvailable ? "1" : "0")
        }

        let draftFiles = card.draft?.files ?? []
        feed("draftFiles.count", String(draftFiles.count))
        for (i, file) in draftFiles.enumerated() {
            feed("draftFile[\(i)].name", file.name)
            feed("draftFile[\(i)].size", String(file.size))
            feed("draftFile[\(i)].mime", file.mime)
        }

        feed("desktopSurface", card.desktopSurface?.rawValue)
        if let handoff = card.computerHandoff {
            feed("handoff.id", handoff.id)
            feed("handoff.title", handoff.title)
            feed("handoff.state", handoff.state.rawValue)
            feed("handoff.requestedAt", String(Int64((handoff.requestedAt.timeIntervalSince1970 * 1000).rounded())))
            feed(
                "handoff.acknowledgedAt",
                handoff.acknowledgedAt.map { String(Int64(($0.timeIntervalSince1970 * 1000).rounded())) })
            feed("handoff.nextStep", handoff.nextStep)
        } else {
            feed("handoff", nil)
        }

        let planSteps = card.planSteps
        feed("plan.count", String(planSteps.count))
        for (i, step) in planSteps.enumerated() {
            feed("plan[\(i)].by", step.by.rawValue)
            feed("plan[\(i)].text", step.text)
            feed("plan[\(i)].when", step.when)
            feed("plan[\(i)].channel", step.channel)
        }
        feed("gathered", card.gathered?.text)

        if let revision = card.revision {
            feed("revision.at", revision.at)
            feed("revision.state", revision.state.rawValue)
            feed("revision.words", revision.words)
        } else {
            feed("revision", nil)
        }
        if let revised = card.revised {
            feed("revised.at", revised.at)
            feed("revised.words", revised.words)
        } else {
            feed("revised", nil)
        }
        feed("changed", card.changed?.map(\.rawValue).joined(separator: ","))

        let confirms = card.confirm ?? []
        feed("confirm.count", String(confirms.count))
        for (i, nested) in confirms.enumerated() {
            feed("confirm[\(i)].ref", nested.ref)
            feed("confirm[\(i)].cardVersion", nested.cardVersion)
            feed("confirm[\(i)].title", nested.title)
            feed("confirm[\(i)].question", nested.question)
        }

        return hexString(hasher.finalize())
    }

    /// Records quiet dismissal of `ask`'s current appearance. Returns `false` if `ask` has no open `RequestForOwner`.
    @discardableResult
    public mutating func dismiss(_ ask: RequestThreadItem) -> Bool {
        guard let sig = Self.signature(for: ask) else { return false }
        let key = Self.refDigest(ask.ref)
        let order = nextOrder
        nextOrder &+= 1
        entries.removeAll { $0.k == key }
        entries.append(Entry(k: key, s: sig, n: order))
        enforceCap()
        return true
    }

    /// Reverses quiet dismissal for `ref`. Returns `true` if an entry was removed.
    @discardableResult
    public mutating func undo(ref: String) -> Bool {
        let key = Self.refDigest(ref)
        let before = entries.count
        entries.removeAll { $0.k == key }
        return entries.count != before
    }

    /// Whether `ask`'s current actionable version and decision evidence match a previously dismissed appearance.
    public func isDismissed(_ ask: RequestThreadItem) -> Bool {
        guard let sig = Self.signature(for: ask) else { return false }
        let key = Self.refDigest(ask.ref)
        return entries.first { $0.k == key }?.s == sig
    }

    /// Keeps only entries still matching an open, live waiting request with the same signature, bounded by `maxEntries`.
    /// Returns `true` if any entry was removed.
    @discardableResult
    public mutating func prune(liveAsks: [RequestThreadItem]) -> Bool {
        var liveSignatures: [String: String] = [:]
        liveSignatures.reserveCapacity(liveAsks.count)
        for ask in liveAsks {
            guard ask.isAnswerable, let card = ask.requestForOwner, card.replacedBy == nil, !card.isBrokenSetup else {
                continue
            }
            liveSignatures[Self.refDigest(ask.ref)] = Self.signature(for: card)
        }
        let before = entries
        entries.removeAll { liveSignatures[$0.k] != $0.s }
        enforceCap()
        return entries != before
    }

    /// Merges in-memory entries (e.g. dismissed before first unlock) onto a matching-scope persisted snapshot.
    public mutating func mergeMatching(_ saved: Self) {
        guard saved.scope == scope else { return }
        var byKey = Dictionary(saved.entries.map { ($0.k, $0) }) { a, b in a.n >= b.n ? a : b }
        var maxOrder = max(nextOrder, saved.nextOrder)
        for local in entries {
            let order = maxOrder
            maxOrder &+= 1
            byKey[local.k] = Entry(k: local.k, s: local.s, n: order)
        }
        entries = byKey.values.sorted { $0.n < $1.n }
        nextOrder = maxOrder
        enforceCap()
    }

    private mutating func enforceCap() {
        guard entries.count > Self.maxEntries else { return }
        entries.sort { $0.n < $1.n }
        entries.removeFirst(entries.count - Self.maxEntries)
    }

    private static func sha256Hex(_ text: String) -> String {
        hexString(SHA256.hash(data: Data(text.utf8)))
    }

    private static func hexString(_ digest: SHA256Digest) -> String {
        digest.map { String(format: "%02x", $0) }.joined()
    }
}
