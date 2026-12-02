import Incidents
import LifeConnector
import SwiftUI

/// His own answer in the thread: what he tapped, in a bubble at the right edge, its words on the design's tint.
struct HisAnswer: View {
    let words: String
    /// The design's 300: his words wrap there, never across the whole thread.
    private static let maxWidth: CGFloat = 300

    var body: some View {
        Text(words).font(.bodyStrong)
            .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.s)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.sheet))
            // Limited after the fill: the bubble hugs his words, up to the design's width.
            .frame(maxWidth: Self.maxWidth, alignment: .trailing)
            .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// The pendant pairing in the thread: its disc, its name and how it is going, live.
struct PendantPairingBox: View {
    let name: String
    let pairing: PendantPairing
    /// The pendant's battery, once it gave one.
    let battery: Int?
    private static let disc: CGFloat = 56

    private var isPaired: Bool { pairing == .paired }

    var body: some View {
        HStack(spacing: Metrics.Spacing.l) {
            // The disc lights when the pendant answers, and breathes while it is held.
            ZStack {
                Circle().fill(Palette.glass)
                StateDot(color: Palette.fg, isLit: isPaired)
            }
            .frame(width: Self.disc, height: Self.disc)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(name).font(.rowTitle)
                line
            }
            Spacer(minLength: 0)
        }
        .padding(Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }

    @ViewBuilder private var line: some View {
        switch pairing {
        case .looking, .pairing:
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small)
                Text(pairing == .looking ? "Looking…" : "Found it, pairing…")
            }
            .font(.line).foregroundStyle(Palette.muted)
        case .paired:
            HStack(spacing: Metrics.Spacing.xs) {
                Text("Paired").foregroundStyle(Palette.ok)
                if let battery { Text("· battery \(battery)%") }
            }
            .font(.line).foregroundStyle(Palette.muted)
        case .failed(let reason):
            Text(reason).font(.line).foregroundStyle(Palette.flag)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

extension PhoneAccess {
    /// Its mark: the setup list's 40 pt face and Settings' row icon.
    var symbol: String {
        switch self {
        case .notifications: "bell"
        case .pendant: "circle.circle"
        case .location: "mappin"
        case .microphone: "mic"
        case .health: "heart"
        }
    }
}

/// One row of "Set up your phone" (the design's `a-dec`): the 40 pt face, the title with its Why?, the status line, and
/// one control on the right. Why? unfolds `detail` under the row (`a-unf`).
struct SetupRow<Control: View, Detail: View>: View {
    let access: PhoneAccess
    let line: String
    let status: PhoneAccess.Status
    let isOpen: Bool
    let toggle: () -> Void
    @ViewBuilder var control: Control
    @ViewBuilder var detail: Detail

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Metrics.Spacing.m) {
                ItemDisc(face: .symbol(access.symbol))
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        Text(access.title).font(.rowTitle)
                        Button(action: toggle) {
                            HStack(spacing: 2) {
                                Text("Why?")
                                Glyph(.fold, size: 12).rotationEffect(.degrees(isOpen ? 0 : 180))
                            }
                            .font(.heading).foregroundStyle(Palette.muted).frame(minHeight: 32).contentShape(.rect)
                        }
                        .buttonStyle(.plain).accessibilityLabel("Why \(access.title)?")
                        .accessibilityIdentifier(AID.onboarding("why-\(access.rawValue)"))
                    }
                    lineText.font(.line).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                control
            }
            .padding(.vertical, Metrics.Spacing.s)
            if isOpen {
                VStack(alignment: .leading, spacing: 10) { detail }
                    .padding(.leading, Metrics.disc + Metrics.Spacing.m).padding(.top, Metrics.Spacing.xs / 2).padding(
                        .bottom, Metrics.Spacing.m
                    )
                    .appears(Motion.arrives)
            }
        }
        .accessibilityIdentifier(AID.onboarding("row-\(access.rawValue)"))
    }

    /// Allowed reads green with its tick, skipped green, off red, the rest muted.
    private var lineText: Text {
        switch status {
        case .allowed, .asked: Text("✓ \(line)").foregroundStyle(Palette.ok)
        case .skipped: Text(line).foregroundStyle(Palette.ok)
        case .off: Text(line).foregroundStyle(Palette.flag)
        default: Text(line).foregroundStyle(Palette.muted)
        }
    }
}

/// Lifecycle state of an interactive action pill:
/// - `idle`: standard label pill (primary filled or quiet tint)
/// - `loading`: color shifts into Life working blue, width contracts slightly, spinner appears
/// - `approved`: only after user approval — scales down horizontally into a green checkmark circle with a soft halo
enum ActionPillState: Equatable {
    case idle
    case loading
    case approved
}

/// Tactile press feedback for pills and compact icon buttons: subtle spring compression under the thumb.
struct SpringPressStyle: ButtonStyle {
    var pressedScale: CGFloat = 0.94

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? pressedScale : 1)
            .opacity(configuration.isPressed ? 0.86 : 1)
            .animation(Motion.pillPress, value: configuration.isPressed)
    }
}

/// Subtle one-shot expanding halo around a freshly approved green checkmark circle.
private struct ApprovalHalo: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false

    var body: some View {
        Circle()
            .stroke(Palette.ok, lineWidth: expanded ? 0.5 : 2)
            .scaleEffect(expanded ? 1.55 : 0.96)
            .opacity(expanded ? 0 : 0.5)
            .allowsHitTesting(false)
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(Motion.approvalHalo) {
                    expanded = true
                }
            }
    }
}

/// Quiet dismiss (`×`) button with a 28 pt visible disc and a full 44 pt tap target aligned flush to card edges.
struct SetupDismissButton: View {
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Glyph(.close, size: 12)
                .foregroundStyle(Palette.muted)
                .frame(width: 28, height: 28)
                .background(Palette.tint, in: .circle)
                .padding(Metrics.Spacing.s)
                .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.9))
        .padding(-Metrics.Spacing.s)
        .accessibilityLabel(label)
    }
}

/// Morphing action pill (`Allow`, `Pair`, `Settings`, `Connect`):
/// transitions smoothly on tap into a colored loading capsule with spinner, then after real approval scales down
/// horizontally into a crisp green checkmark circle.
struct SetupPill: View {
    enum Size {
        case compact  // 32 pt tall (inline setup rows)
        case regular  // 44 pt tall (card actions like Connect Telegram)

        var height: CGFloat { self == .compact ? 32 : 44 }
        var idleMinWidth: CGFloat { self == .compact ? 72 : 112 }
        var loadingWidth: CGFloat { self == .compact ? 48 : 60 }
        var horizontalPadding: CGFloat { self == .compact ? 14 : 18 }
        var checkSize: CGFloat { self == .compact ? 14 : 17 }
        var extraTouchPadding: CGFloat { self == .compact ? 6 : 0 }
    }

    let title: String
    var isFilled = true
    var isBusy = false
    var state: ActionPillState? = nil
    var size: Size = .compact
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var effectiveState: ActionPillState {
        state ?? (isBusy ? .loading : .idle)
    }

    private var fillColor: Color {
        switch effectiveState {
        case .idle: isFilled ? Palette.fg : Palette.tint
        case .loading: Palette.ai.opacity(0.22)
        case .approved: Palette.ok
        }
    }

    private var morphAnimation: Animation {
        switch effectiveState {
        case .approved: Motion.pillApproved
        case .loading: Motion.pillLoading
        case .idle: Motion.pillIdle
        }
    }

    var body: some View {
        Button(action: action) {
            ZStack {
                switch effectiveState {
                case .idle:
                    Text(title)
                        .font(size == .compact ? .heading : .bodyStrong)
                        .foregroundStyle(isFilled ? Palette.on : Palette.fg)
                        .lineLimit(1)
                        .fixedSize()
                        .padding(.horizontal, size.horizontalPadding)
                        .transition(
                            reduceMotion
                                ? .opacity
                                : .opacity.combined(with: .scale(scale: 0.85))
                        )
                case .loading:
                    Spinner(size: size == .compact ? .small : .regular)
                        .foregroundStyle(Palette.ai)
                        .transition(
                            reduceMotion
                                ? .opacity
                                : .opacity.combined(with: .scale(scale: 0.55))
                        )
                case .approved:
                    Glyph(.tick, size: size.checkSize)
                        .foregroundStyle(Palette.on)
                        .transition(
                            reduceMotion
                                ? .opacity
                                : .opacity.combined(with: .scale(scale: 0.35))
                        )
                }
            }
            .frame(
                minWidth: effectiveState == .approved
                    ? size.height
                    : effectiveState == .loading ? size.loadingWidth : size.idleMinWidth,
                maxWidth: effectiveState == .approved
                    ? size.height
                    : effectiveState == .loading ? size.loadingWidth : nil,
                minHeight: size.height,
                maxHeight: size.height
            )
            .background(fillColor, in: .capsule)
            .overlay {
                if effectiveState == .approved {
                    ApprovalHalo()
                }
            }
            .padding(.vertical, size.extraTouchPadding)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle())
        .padding(.vertical, -size.extraTouchPadding)
        .allowsHitTesting(effectiveState == .idle)
        .fixedSize()
        .animation(reduceMotion ? Motion.standard : morphAnimation, value: effectiveState)
        .motion(Motion.standard, value: isFilled)
        .motion(Motion.standard, value: title)
        .sensoryFeedback(.impact(weight: .light), trigger: effectiveState) { _, new in new == .loading }
        .sensoryFeedback(.success, trigger: effectiveState) { _, new in new == .approved }
    }
}

/// Numbered steps on a tile (the design's `.steps`): what to tap, in order. Each step is Markdown (its **bold**).
struct NumberedSteps: View {
    let steps: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(steps.enumerated()), id: \.offset) { i, step in
                HStack(spacing: 10) {
                    Text("\(i + 1)").font(.metaStrong).frame(width: 22, height: 22).background(
                        Palette.tint, in: .circle)
                    Text(LocalizedStringKey(step)).font(.line).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.m + 2).padding(.vertical, Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}

/// One choice among a few, as option cards (App v4's `.opt`): a radio, the title, Life's pick on the first, its line.
struct ChoiceCards: View {
    let options: [(title: String, line: String)]
    let chosen: Int
    let choose: (Int) -> Void

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            ForEach(Array(options.enumerated()), id: \.offset) { i, option in
                let isChosen = i == chosen
                Button {
                    choose(i)
                } label: {
                    HStack(alignment: .top, spacing: 14) {
                        Circle().fill(isChosen ? Palette.fg : Palette.tint).frame(width: 20, height: 20)
                            .overlay { if isChosen { Circle().fill(Palette.on).frame(width: 8, height: 8) } }
                            .padding(.top, Metrics.Spacing.xs / 2)
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text(option.title).font(.rowTitle)
                                if i == 0 { Text("Life’s pick").font(.metaStrong).foregroundStyle(Palette.ai) }
                            }
                            Text(option.line).font(.line).foregroundStyle(Palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.m + 2)
                    .background(isChosen ? Palette.wash : Color.clear, in: .rect(cornerRadius: Metrics.Radius.block))
                    .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
                    .contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityAddTraits(isChosen ? .isSelected : [])
            }
        }
    }
}

/// What a row gives him, made up (the design's small examples): a notification, a heard line, a conversation's place, a
/// dictated line, a night and a run.
struct SetupExample: View {
    let access: PhoneAccess

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            switch access {
            case .notifications:
                HStack(alignment: .top, spacing: 10) {
                    Glyph(.life, size: 17).frame(width: 30, height: 30).background(
                        Palette.on, in: .rect(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 2) {
                        HStack {
                            Text("Life").font(.lineStrong)
                            Spacer(minLength: 0)
                            Text("now").font(.meta).foregroundStyle(Palette.muted)
                        }
                        Text("Maya asked if Friday still works. Your reply is ready.").font(.line)
                    }
                }
                .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.m - 2)
                .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            case .pendant:
                Text("“Testing, this is Sam, in the kitchen.”").font(.bodyStrong)
                Text("Heard by your pendant, written on your Mac.").font(.line).foregroundStyle(Palette.muted)
            case .location:
                VStack(alignment: .leading, spacing: 2) {
                    Text("Coffee with Maya").font(.rowTitle)
                    Text("Tuesday · 10:20 to 10:55").font(.line).foregroundStyle(Palette.muted)
                }
                PlaceBlock(name: "Café Lumen", address: "Rua das Flores, Lisbon")
            case .microphone:
                Text("You hold the mic and say").font(.line).foregroundStyle(Palette.muted)
                Text("“Remind me to call the plumber tomorrow at nine.”").font(.bodyStrong)
            case .health:
                ForEach([("Last night", "Slept 7 h 10"), ("Saturday", "Ran 5.2 km · 31 min")], id: \.0) { day, what in
                    HStack {
                        Text(day).foregroundStyle(Palette.muted)
                        Spacer()
                        Text(what).fontWeight(.semibold)
                    }
                    .font(.line)
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.m + 2).padding(.vertical, Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}

/// Centered completion view shown inside the inline "Set up your phone" card once all remaining rows are approved.
struct AllSetInlineCard: View {
    let onDismiss: () -> Void

    var body: some View {
        ZStack(alignment: .topTrailing) {
            VStack(spacing: Metrics.Spacing.m) {
                Glyph(.tick, size: 22)
                    .foregroundStyle(Palette.on)
                    .frame(width: 48, height: 48)
                    .background(Palette.ok, in: .circle)
                VStack(spacing: Metrics.Spacing.xs) {
                    Text("You’re all set")
                        .font(.rowTitle)
                        .foregroundStyle(Palette.fg)
                    Text("Change anytime in Settings")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.m)

            SetupDismissButton(label: "Dismiss", action: onDismiss)
        }
    }
}

/// Airy inline setup row (locked Variant A): bare icon, title + full-wrap subtitle, and right-aligned morphing pill.
struct AirySetupRow<Control: View>: View {
    let access: PhoneAccess
    let subtitle: String
    let isFlagged: Bool
    let isApproved: Bool
    let onToggle: () -> Void
    @ViewBuilder var control: Control

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            Button(action: onToggle) {
                HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                    iconView
                        .foregroundStyle(isFlagged ? Palette.flag : Palette.fg)
                        .frame(width: 24, height: 24, alignment: .center)
                        .padding(.top, Metrics.Spacing.xs / 4)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(access.title)
                            .font(.bodyStrong)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(subtitle)
                            .font(.line)
                            .foregroundStyle(isFlagged ? Palette.flag : Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .id(subtitle)
                            .transition(.opacity)
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: Metrics.tapTarget, alignment: .topLeading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(access.title). Tap for details or to skip.")
            .accessibilityIdentifier(AID.onboarding("why-\(access.rawValue)"))

            control
                .padding(.top, Metrics.Spacing.xs / 2)
        }
        .motion(Motion.standard, value: isApproved)
        .motion(Motion.standard, value: isFlagged)
    }

    private var iconView: some View {
        let mark: Glyph.Mark =
            switch access {
            case .notifications: .bell
            case .pendant: .wave
            case .location: .pin
            case .microphone: .mic
            case .health: .heart
            }
        return Glyph(mark, size: 19)
    }
}

/// Quiet rounded skip pill inside an expanded inline setup row ("Not now" / "I don't have a pendant").
struct SkipAccessPill: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.heading)
                .foregroundStyle(Palette.muted)
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(minHeight: 34)
                .background(Palette.tint, in: .capsule)
        }
        .buttonStyle(SpringPressStyle())
    }
}
