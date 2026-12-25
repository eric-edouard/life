import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What people see of him in each messaging app: that he read, that he types.
struct ReadReceiptsPage: View {
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        let list = messaging.list
        Group {
            if let networks = list.read.value?.networkReach {
                ReceiptsContent(networks: networks)
            } else {
                PicturePage(title: receiptsTitle, subtitle: receiptsQuestion) {
                    ReadWait(state: list.read)
                } choices: {
                    EmptyView()
                }
            }
        }
        .task { await list.refresh() }
    }
}

private let receiptsTitle = "Read receipts and typing"
private let receiptsQuestion = "What can people see?"

/// One app at a time: the other person's phone in it, the apps to pick from, and that app's two switches.
private struct ReceiptsContent: View {
    let networks: [ListedReach]
    /// The source of the app he picked; the first until he does.
    @State private var picked: String?

    init(networks: [ListedReach], picked: String? = nil) {
        self.networks = networks
        _picked = State(initialValue: picked)
    }

    var body: some View {
        let network = networks.first { $0.source == picked } ?? networks.first
        PicturePage(title: receiptsTitle, subtitle: receiptsQuestion) {
            MessagingOutOfReach().padding(.bottom, Metrics.Spacing.l)
            if let network {
                ReceiptsPicture(networks: networks, network: network, picked: $picked)
            } else {
                Text("Connect a messaging app first.").font(.titleLight).foregroundStyle(Palette.muted)
            }
        } choices: {
            if let network { ReceiptsChoices(networks: networks, network: network) }
        }
    }
}

/// The picture side: their phone, then the apps.
private struct ReceiptsPicture: View {
    let networks: [ListedReach]
    let network: ListedReach
    @Binding var picked: String?
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            let seen = signals(in: network)
            TheirPhone(source: network.source, seen: seen)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(seen.spoken(in: network.label))
                .accessibilityAddTraits(.isImage)
            SettingsNoteLine(text: "Their phone, in \(network.label)")
            ReceiptsApps(networks: networks, network: network, seen: signals) { source in picked = source }
        }
    }

    private func signals(in network: ListedReach) -> SeenSignals {
        SeenSignals(in: network) { messaging.list.isOn($0, in: network) }
    }
}

/// The other person's phone, their message newest: their app's sign once he read it, the dots while he types.
private struct TheirPhone: View {
    let source: String
    let seen: SeenSignals
    @ScaledMetric(relativeTo: .footnote) private var signHeight = Metrics.Spacing.xl

    var body: some View {
        let look = ChatLook.of(source)
        let sign = ReceiptSign.of(source, isRead: seen.read)
        PhoneTopPicture(
            height: Metrics.Settings.theirPhone, top: Metrics.Settings.lockTop + Metrics.Spacing.compact,
            isGrowing: true
        ) {
            VStack(spacing: Metrics.Spacing.tight) {
                incoming(look) { Text("See you at the market?") }
                MessageBubble(tone: .sent, look: look) { Text("Yes! Shall we say ten?") }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.top, Metrics.Spacing.s)
                ZStack(alignment: .trailing) {
                    signed(sign, look).id(sign).appears()
                }
                .frame(maxWidth: .infinity, minHeight: signHeight, alignment: .trailing)
                .padding(.trailing, Metrics.Spacing.xs)
                ZStack {
                    if seen.typing {
                        incoming(look) { TypingDots() }
                            .appears(.scale(scale: 0.4, anchor: .bottomLeading).combined(with: .opacity))
                    }
                }
                .frame(minHeight: Metrics.Spacing.l + ChatLook.insetY * 2)
            }
            .font(.titleLight)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Metrics.Spacing.l)
        }
        .motion(Motion.morph, value: seen)
        .motion(Motion.morph, value: source)
    }

    /// His bubble as their app draws it: the look's shape on grey, since its own white is lost on the drawn screen.
    private func incoming(_ look: ChatLook, @ViewBuilder content: () -> some View) -> some View {
        content()
            .foregroundStyle(look.ink(.theirs))
            .padding(.horizontal, ChatLook.insetX).padding(.vertical, ChatLook.insetY)
            .background(Palette.tint, in: look.bubble(isMine: false))
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func signed(_ sign: ReceiptSign, _ look: ChatLook) -> some View {
        switch sign {
        case .nothing: Color.clear.frame(width: Metrics.Spacing.zero, height: Metrics.Spacing.zero)
        case .ticks(let count, let isLit):
            HStack(spacing: -Metrics.Spacing.xs * 1.5) {
                ForEach(0..<count, id: \.self) { _ in Glyph(.tick, size: Metrics.Chat.badge * 0.75) }
            }
            .foregroundStyle(isLit ? look.mention(.sent) : Palette.muted)
        case .words(let words): Text(words).font(.line).foregroundStyle(Palette.muted)
        }
    }
}

/// His messaging apps, one picked. What people see in each is VoiceOver's alone: for the eye, the picture above says it.
private struct ReceiptsApps: View {
    let networks: [ListedReach]
    let network: ListedReach
    let seen: (ListedReach) -> SeenSignals
    let pick: (String) -> Void

    var body: some View {
        // One line while each keeps its room, else as many to a line as fit.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Metrics.Spacing.zero) {
                ForEach(networks, id: \.source) {
                    app($0).frame(
                        minWidth: Metrics.Settings.receiptColumn, maxWidth: Metrics.Settings.receiptColumnMost)
                }
            }
            LazyVGrid(
                columns: [GridItem(.adaptive(minimum: Metrics.Settings.receiptColumn), spacing: Metrics.Spacing.zero)],
                spacing: Metrics.Spacing.s
            ) {
                ForEach(networks, id: \.source, content: app)
            }
        }
        .frame(maxWidth: .infinity)
        .haptic(.selection, trigger: network.source)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("App")
    }

    private func app(_ app: ListedReach) -> some View {
        let isPicked = app.source == network.source
        return Button {
            pick(app.source)
        } label: {
            ProductTile(product: KnownProduct(id: app.source), name: app.label, size: Metrics.Settings.receiptTile)
                .padding(.vertical, Metrics.Spacing.s)
                .frame(maxWidth: .infinity)
                .background(
                    isPicked ? Palette.tint : .clear, in: .rect(cornerRadius: Metrics.Settings.receiptColumnRadius)
                )
                .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        .motion(Motion.standard, value: isPicked)
        .accessibilityLabel(app.label)
        .accessibilityValue(seen(app).spoken(in: app.label))
        .accessibilityAddTraits(isPicked ? .isSelected : [])
    }
}

/// The choices side: the picked app's two switches, one it can't take now saying so in its place, then any
/// other app's switch Life refused.
private struct ReceiptsChoices: View {
    let networks: [ListedReach]
    let network: ListedReach
    @Environment(LifeReachability.self) private var reachability
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        let list = messaging.list
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            ForEach(ChatSignal.allCases, id: \.self) { signal in
                let title = signal == .readReceipts ? "They see when you’ve read" : "They see when you type"
                if network.takes[signal] {
                    SettingsFactRow(title: title) {
                        // The switch alone, as VoiceOver reads it, names its app.
                        RowSwitch(title: "\(network.label). \(title)", isOn: list.isOn(signal, in: network)) { isOn in
                            change(signal, to: isOn)
                        }
                    }
                    SettingsFailure(text: list.refusal(.signal(network.source, signal)))
                } else {
                    SettingsFactRow(title: title, detail: "Not available right now")
                }
            }
            .disabled(reachability.isOutOfReach)
            ForEach(
                MissedRefusals.lines(in: networks, shown: network.source) { list.refusal(.signal($0, $1)) }, id: \.self
            ) {
                SettingsFailure(text: $0).padding(.vertical, Metrics.Spacing.xs)
            }
            if network.takes[.readReceipts] {
                SettingsAside(text: "Off, opening a chat in Life tells nobody.")
            }
        }
    }

    private func change(_ signal: ChatSignal, to isOn: Bool) {
        Task { await messaging.list.changeSignal(signal, on: isOn, source: network.source) }
    }
}

#if DEBUG
    extension ListedReach {
        /// Every app with a look of its own: WhatsApp read, Telegram typing, LINE both, iMessage takes neither.
        fileprivate static let receiptSamples: [ListedReach] = {
            let rows = [
                ("whatsapp", "WhatsApp", true, false, true), ("imessage", "iMessage", false, false, false),
                ("telegram", "Telegram", false, true, true), ("line", "LINE", true, true, true),
                ("instagram", "Instagram", false, false, true), ("messenger", "Messenger", false, false, true),
                ("linkedin", "LinkedIn", true, false, true),
            ].map { source, label, read, typing, takes in
                """
                {"source":"\(source)","label":"\(label)","unread":0,"state":"ready",
                "signals":{"readReceipts":\(read),"typing":\(typing)},
                "takes":{"readReceipts":\(takes),"typing":\(takes)}}
                """
            }
            return CatalogView.fixture("[\(rows.joined(separator: ","))]")
        }()
    }

    #Preview("Receipts, WhatsApp read") { PrivacyPreview { ReceiptsContent(networks: ListedReach.receiptSamples) } }
    #Preview("Receipts, Telegram typing, dark") {
        PrivacyPreview { ReceiptsContent(networks: ListedReach.receiptSamples, picked: "telegram") }
            .preferredColorScheme(.dark)
    }
    #Preview("Receipts, LINE both") {
        PrivacyPreview { ReceiptsContent(networks: ListedReach.receiptSamples, picked: "line") }
    }
    #Preview("Receipts, iMessage takes neither") {
        PrivacyPreview { ReceiptsContent(networks: ListedReach.receiptSamples, picked: "imessage") }
    }
    #Preview("Receipts, largest text") {
        PrivacyPreview { ReceiptsContent(networks: ListedReach.receiptSamples) }.dynamicTypeSize(.accessibility5)
    }
    #Preview("Receipts, no app") { PrivacyPreview { ReceiptsContent(networks: []) } }
    #Preview("Receipts, unknown") { PrivacyPreview(.unknown) { ReadReceiptsPage() } }
#endif
