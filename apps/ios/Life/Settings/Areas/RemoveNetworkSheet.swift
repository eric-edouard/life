import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Removing a bridged messaging network (`ui-proposals.html` screen 2, Gap 116).
struct RemoveNetworkSheet: View {
    private enum Stage: Equatable {
        case ask
        case removing
        case removed(logoutWarning: String?)
        case failed(String)
    }

    let source: String
    let label: String
    let close: () -> Void
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(LifeReachability.self) private var reachability
    @State private var stage: Stage = .ask

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            graphic
                .padding(.top, Metrics.Spacing.s)
            switch stage {
            case .ask:
                Text("Remove \(label)?")
                    .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                Text(
                    "Life stops reading and sending there. Messages it already has stay. To come back, sign in again."
                )
                .font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Metrics.Spacing.s) {
                    Button("Cancel", action: close)
                        .buttonStyle(.pill(.quiet))
                        .frame(maxWidth: .infinity)
                    Button("Remove") {
                        Task { await runRemove() }
                    }
                    .buttonStyle(.pill(.filled))
                    .frame(maxWidth: .infinity)
                    .disabled(reachability.isOutOfReach)
                    .accessibilityIdentifier("settings.network.confirmRemove")
                }
            case .removing:
                Text("Removing \(label)")
                    .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                Spinner()
                    .padding(.vertical, Metrics.Spacing.m)
            case .removed(let warning):
                Text("\(label) is removed")
                    .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                Text(
                    warning == nil
                        ? "Your older messages are still in Life."
                        : "\(label) didn’t confirm the sign out. Check Linked devices in \(label)."
                )
                .font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                Button("Done", action: close).buttonStyle(.pill(.filled))
            case .failed(let message):
                Text("Not fully removed")
                    .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                Text(message)
                    .font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Try again") {
                    Task { await runRemove() }
                }
                .buttonStyle(.pill(.filled))
                .disabled(reachability.isOutOfReach)
            }
        }
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
    }

    private var graphic: some View {
        let isCut: Bool = if case .removed = stage { true } else { false }
        return HStack(spacing: Metrics.Spacing.m) {
            ProductTile(product: KnownProduct(id: source), name: label, size: 62)
            HStack(spacing: isCut ? 22 : 10) {
                Capsule().fill(Palette.muted).frame(width: isCut ? 16 : 22, height: 5)
                Capsule().fill(Palette.muted).frame(width: isCut ? 16 : 22, height: 5)
            }
            .frame(width: 56)
            Glyph(.life, size: 28)
                .foregroundStyle(Palette.fg)
                .frame(width: 62, height: 62)
                .background(Palette.tint, in: .circle)
        }
        .accessibilityHidden(true)
    }

    private func runRemove() async {
        stage = .removing
        do {
            let reply = try await settingsActions.removeMessagingNetwork(source)
            stage = .removed(logoutWarning: reply.logoutWarning)
        } catch {
            let text = error.localizedDescription
            stage = .failed(
                text.isEmpty
                    ? "Life no longer reads \(label), but some files are left on your computer."
                    : text
            )
        }
    }
}
