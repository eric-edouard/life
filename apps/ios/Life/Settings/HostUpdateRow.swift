import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

struct HostUpdateRow: View {
    let inSettings: Bool
    @Environment(LifeStore.self) private var life
    @State private var expanded = false

    var body: some View {
        let updates = life.hostUpdates
        if let paired = life.pairedLife, let exchange = life.hostExchange,
            updates.showsInInbox || (inSettings && (updates.notice != nil || updates.status != nil))
        {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(title(updates)).font(.threadBody).fontWeight(.semibold)
                if updates.notice != nil, let status = updates.status {
                    switch status.phase {
                    case .downloading: Text("Last seen downloading").font(.line)
                    case .waiting: Text("Last seen waiting").font(.line)
                    case .installing: Text("Last seen installing").font(.line)
                    case .checking: Text("Last seen checking the update").font(.line)
                    default: EmptyView()
                    }
                }
                if let version = updates.lastVersion {
                    let host = updates.status?.platform == .windows ? "Windows" : "Computer"
                    Text("\(host) · Last confirmed version \(version)").font(.line)
                }
                if let status = updates.status, updates.notice == nil, !updates.sending {
                    if let notes = status.notes, !notes.isEmpty, status.target != nil {
                        let summary = notes.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                        let preview = summary.count > 160 ? String(summary.prefix(160)) + "…" : summary
                        Text(verbatim: expanded ? String(notes.prefix(2000)) : preview).font(.line)
                            .textSelection(.enabled)
                        if summary.count > 160 {
                            ActionPill(title: expanded ? "Show less" : "Show more", isFilled: false) {
                                expanded.toggle()
                            }
                        }
                    }
                    if updates.canChoose {
                        Text("Life will restart briefly on your computer.").font(.line)
                        HStack(spacing: Metrics.Spacing.s) {
                            ActionPill(title: "Update") {
                                choose(.update, status: status, paired: paired, exchange: exchange)
                            }
                            if status.deferred != true {
                                ActionPill(title: UICopy.later, isFilled: false) {
                                    choose(.later, status: status, paired: paired, exchange: exchange)
                                }
                            }
                        }
                        .disabled(life.isOutOfReach)
                    }
                }
            }
            .foregroundStyle(Palette.fg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func choose(
        _ action: HostUpdate.Action, status: HostUpdate, paired: PairedLife, exchange: HostUpdates.Exchange
    ) {
        Task { await life.hostUpdates.choose(action, status: status, for: paired, exchange: exchange) }
    }

    private func title(_ updates: HostUpdates) -> String {
        if updates.sending { return UICopy.sending }
        if let notice = updates.notice {
            if let expected = updates.expected { return "Life \(expected) · \(notice)" }
            return notice
        }
        guard let status = updates.status else { return "Computer updates" }
        let release = status.target.map { "Life \($0)" } ?? "Life"
        switch status.phase {
        case .current: return "Life is up to date"
        case .available where status.offer != nil: return "Update to \(release)?"
        case .available, .desktop: return "Update \(release) on your computer"
        case .downloading: return "Downloading \(release)…"
        case .waiting: return "Waiting for Life to finish its work"
        case .installing: return "Installing \(release)…"
        case .checking: return "Checking \(release)…"
        case .updated:
            return status.target == nil || status.target == status.current
                ? "Life updated" : "Check Life on your computer"
        case .rolledBack: return "Update failed. Life restored the previous version."
        case .failed: return "Update failed. Check Life on your computer."
        case .manual: return "Open Life on your computer to finish recovery."
        }
    }
}
