import LifeNavigation
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Observes broken setup state on `lifeStack` even when no top `safeAreaBar` is mounted, so the 2-second `.fixed`
/// confirmation still runs without keeping a zero-height top bar that cancels the native `.soft` scroll edge blur.
struct SetupLineObserver: ViewModifier {
    private static let fixedNoticeDuration: Duration = .seconds(2)

    @Binding var shown: SetupLine?
    @Environment(ThreadRequests.self) private var cards
    @Environment(LifeReachability.self) private var reachability

    private struct Now: Equatable {
        let line: SetupLine?
        let isKnown: Bool
        let pairing: Int
        let refs: Set<String>
        let turnedOff: Set<String>
    }

    private var now: Now {
        Now(
            line: reachability.isOutOfReach ? nil : SetupLine(cards.read.value),
            isKnown: !reachability.isOutOfReach && cards.read.value != nil, pairing: cards.pairing,
            refs: SetupLine.refs(cards.read.value), turnedOff: cards.read.value?.setupTurnedOff ?? [])
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: now, initial: true) { old, new in
                let last =
                    old.pairing == new.pairing && new.isKnown
                    ? shown?.afterFix(of: old.refs, turnedOff: new.turnedOff) : nil
                Motion.animate(Motion.standard) {
                    shown = new.line ?? last
                }
                if new.line == nil, last != nil { Haptics.play(.success) }
            }
            .task(id: shown) { await dropFixed() }
    }

    /// A fixed line says so for two seconds, then goes; a newer line cancels the wait.
    private func dropFixed() async {
        guard let shown, case .fixed = shown else { return }
        do {
            try await Task.sleep(for: Self.fixedNoticeDuration)
        } catch {
            return
        }
        Motion.animate(Motion.standard) { self.shown = nil }
    }
}

/// Broken setup, said in one line beside the Pendant and Settings until it works again; a tap opens the fix (the owner,
/// 23 Dec 2026). Life out of reach says so itself (`ConnectionToast`), and nothing else is known then.
struct SetupLineView: View {
    let shown: SetupLine
    @State private var zoomScope = UUID()
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let source = zoomID(zoomScope, "setupLine")
        Button {
            open(shown, zoom: .from(source))
        } label: {
            SetupLineLabel(line: shown)
        }
        .buttonStyle(.plain)
        .disabled(isFixed(shown))
        .accessibilityHint(isFixed(shown) ? "" : "Opens the fix")
        .pageZoomSource(source)
        .accessibilityIdentifier(AID.setupLine)
        .transition(.blurReplace)
    }

    private func isFixed(_ line: SetupLine) -> Bool { if case .fixed = line { true } else { false } }

    private func open(_ line: SetupLine, zoom: ZoomOrigin) {
        switch line {
        case .problem(let request): door.openFix(of: request, zoom: zoom)
        case .several: door.open(.settings(nil), zoom: zoom)
        case .fixed: break
        }
    }
}

private struct SetupLineLabel: View {
    let line: SetupLine

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            if case .fixed = line {
                Glyph(.tick, size: 18).foregroundStyle(Palette.ok)
                title
            } else {
                Glyph(.alert, size: 18).foregroundStyle(Palette.flag)
                title
            }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.tapTarget)
        .contentShape(.rect(cornerRadius: Metrics.tapTarget / 2))
        .glassEffect(.bar.interactive(), in: .rect(cornerRadius: Metrics.tapTarget / 2))
    }

    private var title: some View {
        Text(line.title).font(.lineStrong).foregroundStyle(Palette.fg).lineLimit(2).multilineTextAlignment(.leading)
    }
}

extension OutsideThreadDoor {
    /// The fix itself, over the page shown.
    func openFix(of request: RequestForOwner, zoom: ZoomOrigin) {
        guard let fix = SetupFix(request) else { return }
        switch fix {
        case .page(let path): openSettings(path, zoom: zoom)
        case .backup: open(.computerBackup, zoom: zoom)
        case .card: openAsk(.ref(request.ref), zoom: zoom)
        }
    }
}

#Preview("Setup line") {
    VStack(spacing: Metrics.Spacing.m) {
        SetupLineLabel(line: .several(2))
        SetupLineLabel(line: .fixed("WhatsApp is back"))
    }
    .padding(Metrics.Spacing.l)
    .background(Palette.bg)
}
