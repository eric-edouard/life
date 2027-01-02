import Glance
import SwiftUI
import WatchKit

@main
struct LifeWatchApp: App {
    @WKApplicationDelegateAdaptor private var delegate: WatchDelegate

    var body: some Scene {
        WindowGroup {
            RemoteView()
                .environment(delegate.phone)
        }
    }
}

/// Owns the link from launch, so a background wake for the complication finds it listening.
final class WatchDelegate: NSObject, WKApplicationDelegate {
    let phone = PhoneLink.shared

    func handle(_ backgroundTasks: Set<WKRefreshBackgroundTask>) {
        for task in backgroundTasks {
            guard let connectivity = task as? WKWatchConnectivityRefreshBackgroundTask else {
                task.setTaskCompletedWithSnapshot(false)
                continue
            }
            // Done once WatchConnectivity has handed over what woke us (bounded, so the wake can't run away).
            Task {
                for _ in 0..<20 where phone.hasContentPending {
                    do {
                        try await Task.sleep(for: .milliseconds(500))
                    } catch {
                        break
                    }
                }
                connectivity.setTaskCompletedWithSnapshot(false)
            }
        }
    }
}

/// Life on Apple Watch: Pendant status, battery, and Record/Pause on top, followed by waiting cards (non-sensitive
/// answerable live via iPhone), upcoming calendar event, and active agent work.
struct RemoteView: View {
    @Environment(PhoneLink.self) private var phone
    @State private var path: [WatchCard] = []

    var body: some View {
        // Redrawn when evidence or snapshot freshness ages out, so it never reads fresher than it is.
        let schedule =
            [Date.now]
            + (phone.glance?.changeDates ?? [])
            + (phone.snapshot?.changeDates(after: .now) ?? [])
        WatchRouter(path: $path) {
            TimelineView(.explicit(schedule)) { context in
                Remote(glance: phone.glance, snapshot: phone.snapshot, now: context.date) { card in
                    path.append(card)
                }
            }
        }
        .onOpenURL { url in
            phone.request(RecordingGlance.Request(url: url))
        }
    }
}

private struct Remote: View {
    @Environment(PhoneLink.self) private var phone
    let glance: RecordingGlance?
    let snapshot: WatchSnapshot?
    let now: Date
    let onOpenCard: (WatchCard) -> Void

    var body: some View {
        let hasPendant = glance?.hasPendant == true
        let waitingCount = snapshot?.visibleWaitingCount(now: now)
        let cards = snapshot?.visibleCards(now: now) ?? []
        let nextEvent = snapshot?.visibleEvent(now: now)
        let work = snapshot?.visibleWork(now: now) ?? []

        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if hasPendant, let glance {
                    StatusLine(glance: glance, now: now)
                    RecordingButton(glance: glance, now: now)
                    Outcome(control: phone.control)
                    if let sound = glance.soundLine {
                        Text(sound).font(.footnote).foregroundStyle(.secondary)
                    }
                }

                if let waitingCount {
                    WaitingHeader(count: waitingCount, snapshot: snapshot, now: now)
                    ForEach(cards) { card in
                        Button {
                            onOpenCard(card)
                        } label: {
                            WatchCardRow(card: card)
                        }
                        .buttonStyle(.plain)
                    }
                }

                if let nextEvent {
                    WatchEventCard(event: nextEvent)
                }

                if !work.isEmpty {
                    WatchWorkCard(lines: work)
                }

                if !hasPendant, waitingCount == nil, nextEvent == nil, work.isEmpty {
                    // No count is no news from the iPhone, never an empty list: that one reads "Nothing’s waiting" above.
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text("No status yet")
                            .font(AccessoryType.title)
                            .foregroundStyle(Palette.fg)
                        Text("Open Life on your iPhone")
                            .font(.footnote)
                            .foregroundStyle(Palette.muted)
                    }
                    .padding(.top, Metrics.Spacing.s)
                    .accessibilityElement(children: .combine)
                }
            }
        }
        // Felt, not just seen: the Pendant confirmed a new state, or something failed.
        .sensoryFeedback(.success, trigger: confirmed) { old, new in old != nil && new != nil && old != new }
        .sensoryFeedback(.error, trigger: phone.control) { _, new in
            if case .failed = new { true } else { false }
        }
    }

    /// What the Pendant last confirmed, while current.
    private var confirmed: RecordingGlance.Microphone? {
        if case .confirmed(let microphone, _) = glance?.reading(now: now) { microphone } else { nil }
    }
}

/// How we know, and the battery, in one line.
private struct StatusLine: View {
    let glance: RecordingGlance
    let now: Date

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            StatusDot(state: glance.dot(now: now), size: 10, liveColor: Palette.flag)
            glance.evidence(now: now)
                .font(AccessoryType.small)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
            Spacer(minLength: 4)
            if let battery = glance.batteryLine(now: now) {
                let low = glance.batteryIsLow(now: now)
                Label(battery, systemImage: low ? "battery.25percent" : "battery.75percent")
                    .labelStyle(.titleAndIcon)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(low ? Palette.flag : .secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(glance.sentence(now: now))
    }
}

/// The Pendant's state as the iPhone last knew it, and the tap that flips it. While a request waits it says so and
/// can't be pressed again; with nothing to send to it only says why.
private struct RecordingButton: View {
    @Environment(PhoneLink.self) private var phone
    let glance: RecordingGlance?
    let now: Date

    var body: some View {
        let request = waiting == nil ? glance?.toggle(now: now) : nil
        Button {
            phone.request(request)
        } label: {
            VStack(spacing: Metrics.Spacing.xs / 2) {
                HStack(spacing: Metrics.Spacing.s) {
                    if waiting != nil {
                        Spinner(size: .small)
                    } else if let glance {
                        Image(systemName: glance.symbol(now: now))
                    }
                    Text(title)
                        .font(AccessoryType.title)
                        .lineLimit(2)
                        .minimumScaleFactor(0.6)
                }
                Text(caption(request))
                    .font(.caption2)
                    .opacity(Metrics.Opacity.faded * 2)
            }
            .frame(maxWidth: .infinity, minHeight: Metrics.watchButton)
        }
        .buttonStyle(.glassProminent)
        .tint(
            glance?.microphone == .recording && glance?.connected == true
                ? Palette.flag : Color.white.opacity(Metrics.Opacity.faded * Metrics.Opacity.faded)
        )
        .disabled(request == nil)
    }

    /// Sent and not answered yet, or the iPhone says the Pendant hasn't confirmed.
    private var waiting: RecordingGlance.Request? {
        if case .sending(let request) = phone.control { return request }
        return glance?.pendingRequest(now: now)
    }

    private var title: String {
        if let waiting { return waiting == .pause ? GlanceCopy.pausing : GlanceCopy.resuming }
        return glance?.headline(now: now) ?? "No status yet"
    }

    private func caption(_ request: RecordingGlance.Request?) -> String {
        if waiting != nil { return "Waiting for the Pendant" }
        guard let glance else { return "Open Life on your iPhone" }
        return switch request {
        case .pause: "Tap to pause"
        case .resume: "Tap to record"
        case nil: glance.connected ? "Nothing to change" : GlanceCopy.pendantNotConnected
        }
    }
}

/// What happened to the last pause or resume.
private struct Outcome: View {
    let control: PhoneLink.Control

    var body: some View {
        if case .failed(let reason) = control {
            Text(reason)
                .font(.footnote)
                .foregroundStyle(Palette.flag)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct WaitingHeader: View {
    let count: Int
    let snapshot: WatchSnapshot?
    let now: Date

    var body: some View {
        let base = count == 0 ? "Nothing’s waiting" : "\(count) waiting"
        let stale =
            (snapshot?.isCardsStale(now: now) == true)
            ? (snapshot?.cardsReadAt.map { " · As of \($0.moment)" } ?? "")
            : ""
        Text(base + stale)
            .font(AccessoryType.small)
            .foregroundStyle(Palette.muted)
            .padding(.top, Metrics.Spacing.xs)
            .accessibilityAddTraits(.isHeader)
    }
}

private struct WatchCardRow: View {
    let card: WatchCard

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(card.title)
                .font(.footnote.weight(.medium))
                .foregroundStyle(Palette.fg)
                .lineLimit(2)
            if let subtitle {
                Text(subtitle)
                    .font(.caption2)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.row)
        .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.Radius.control))
    }

    private var subtitle: String? {
        if card.isSensitive { return "Open on phone" }
        if let preview = card.draftPreview { return preview }
        if card.hasDraft { return "Draft ready" }
        return nil
    }
}

private struct WatchEventCard: View {
    let event: WatchEvent

    var body: some View {
        let line = [event.startsAt.moment, event.place].compactMap(\.self).joined(separator: " · ")
        VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            Text("Next up")
                .font(AccessoryType.small)
                .foregroundStyle(Palette.muted)
            Text(event.title)
                .font(.footnote.weight(.medium))
                .foregroundStyle(Palette.fg)
                .lineLimit(2)
            Text(line)
                .font(.caption2)
                .foregroundStyle(Palette.muted)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.row)
        .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.Radius.control))
    }
}

private struct WatchWorkCard: View {
    let lines: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text("Working")
                .font(AccessoryType.small)
                .foregroundStyle(Palette.muted)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line)
                    .font(.footnote)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.row)
        .background(Palette.raised, in: RoundedRectangle(cornerRadius: Metrics.Radius.control))
    }
}

/// Detail screen for one waiting card. Sensitive cards show no draft and no actions (phone-only).
internal struct WatchCardDetailView: View {
    @Environment(PhoneLink.self) private var phone
    @Environment(\.dismiss) private var dismiss
    let card: WatchCard

    @State private var busyLabel: String?
    @State private var feedback: WatchActionReply?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(card.title)
                    .font(.headline)
                    .foregroundStyle(Palette.fg)
                    .accessibilityAddTraits(.isHeader)

                if card.isSensitive {
                    Text("Confirm this on your phone.")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                } else {
                    if let recipient = card.recipient {
                        Text("To \(recipient)")
                            .font(.caption2)
                            .foregroundStyle(Palette.muted)
                    }
                    if let preview = card.draftPreview {
                        Text(preview)
                            .font(.footnote)
                            .foregroundStyle(Palette.fg)
                    } else if card.hasDraft {
                        Text("Draft ready on your phone.")
                            .font(.footnote)
                            .foregroundStyle(Palette.muted)
                    }
                }

                if let deadline = card.deadline {
                    Text("By \(deadline.moment)")
                        .font(.caption2)
                        .foregroundStyle(Palette.muted)
                }

                if let busyLabel {
                    HStack(spacing: Metrics.Spacing.s) {
                        Spinner(size: .small)
                        Text(busyLabel).font(.footnote)
                    }
                    .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                    .background(Palette.tint, in: Capsule())
                } else if !card.isSensitive {
                    if card.canSend {
                        Button {
                            run(.send, label: UICopy.sending)
                        } label: {
                            Text("Send").frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                        }
                        .buttonStyle(.glassProminent)
                    }
                    if card.canReply {
                        TextFieldLink(prompt: Text("Speak or type reply")) {
                            Text("Reply").frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                        } onSubmit: { text in
                            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                            guard !trimmed.isEmpty else { return }
                            run(.reply, label: "Replying…", replyText: trimmed)
                        }
                    }
                    if card.canLater {
                        Button {
                            run(.later, label: "Saving…")
                        } label: {
                            Text(UICopy.later).frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                        }
                    }
                }

                if let feedback, busyLabel == nil {
                    Text(feedback.detail ?? feedback.outcome)
                        .font(.footnote)
                        .foregroundStyle(feedback.ok ? Palette.ok : Palette.flag)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .sensoryFeedback(.success, trigger: feedback?.ok) { _, new in new == true }
        .sensoryFeedback(.error, trigger: feedback?.ok) { _, new in new == false }
    }

    private func run(_ action: WatchCardAction, label: String, replyText: String? = nil) {
        guard busyLabel == nil, !card.isSensitive else { return }
        busyLabel = label
        feedback = nil
        Task {
            let reply = await phone.answer(card, action: action, replyText: replyText)
            busyLabel = nil
            feedback = reply
            if reply.ok {
                do {
                    try await Task.sleep(for: .milliseconds(900))
                } catch {
                    return
                }
                dismiss()
            }
        }
    }
}

#if DEBUG
    private func remote(_ link: PhoneLink) -> some View {
        SheetRouter { RemoteView() }.environment(link)
    }

    private let recording = RecordingGlance(
        connected: true, microphone: .recording, reportedAt: .now, currentUntil: .now + 300, battery: 82)

    private let sampleSnapshot = WatchSnapshot(
        sequence: 1,
        sentAt: .now,
        cardsReadAt: .now,
        waitingCount: 2,
        cards: [
            WatchCard(
                ref: "req-1", title: "Reply to Nora", cardVersion: "v1", hasDraft: true,
                recipient: "Nora on WhatsApp", draftPreview: "On my way, 10 min.",
                canSend: true, canReply: true, canLater: true),
            WatchCard(ref: "req-2", title: "Sign in to bank", isSensitive: true),
        ],
        nextEventReadAt: .now,
        nextEvent: WatchEvent(title: "Dinner with Jonas", startsAt: .now + 3600, place: "Bistro"),
        workReadAt: .now,
        working: ["Checking flight times"]
    )

    #Preview(GlanceCopy.recording) { remote(.preview(recording, snapshot: sampleSnapshot)) }
    #Preview(GlanceCopy.paused) {
        remote(
            .preview(
                RecordingGlance(
                    connected: true, microphone: .paused, reportedAt: .now, currentUntil: .now + 300, battery: 18)))
    }
    #Preview(GlanceCopy.outOfReach) { remote(.preview(RecordingGlance(connected: false))) }
    #Preview("Never heard") { remote(.preview(nil)) }
    #Preview("Pause failed") {
        remote(.preview(recording, control: .failed("The Pendant didn’t answer. Try again on the iPhone.")))
    }
#endif
