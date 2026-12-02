import LifeConnector
import SwiftUI

/// Which stage of full-screen onboarding is currently active on the cinematic stage.
enum OnboardingVisualKind: Hashable {
    case pair
    case access(PhoneAccess)
    case allSet
}

// MARK: - Ambient Top Glow (One Calm Monochrome/Mist Tone Across All Steps)

/// Single quiet top radial mist across all onboarding steps (Light & Dark adaptive).
/// Never shifts through rainbow colors per step so the stage stays serene and cohesive.
struct OnboardingAmbientGlow: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        RadialGradient(
            colors: [
                Palette.ai.opacity(scheme == .dark ? 0.14 : 0.09),
                Palette.ai.opacity(scheme == .dark ? 0.04 : 0.02),
                .clear,
            ],
            center: .top,
            startRadius: 12,
            endRadius: 340
        )
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}

// MARK: - Sequential Motion-Design Choreography Modifier

/// Animates each onboarding element cleanly on and off a single continuous stage with zero overlapping ghosting:
/// - Exiting (`isPresented == false`): glides gently out and fades to invisible completely in `0.20s` before the swap.
/// - Entering (`isPresented == true`): glides smoothly into place with crisp `55ms` stagger per `order`, critically damped.
/// - Reduce Motion: pure opacity crossfade, zero offset or blur.
private struct CinematicStageElement: ViewModifier {
    let isPresented: Bool
    let order: Int
    /// `+1` advancing forward, `-1` stepping back.
    let direction: Int

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var verticalOffset: CGFloat {
        guard !reduceMotion, !isPresented else { return 0 }
        return direction >= 0 ? 12 : -12
    }

    private var activeAnimation: Animation {
        if reduceMotion { return Motion.standard }
        return isPresented
            ? Motion.onboardingEnter.delay(Double(order) * 0.055)
            : Motion.onboardingExit
    }

    func body(content: Content) -> some View {
        content
            .opacity(isPresented ? 1 : 0)
            .offset(y: verticalOffset)
            .blur(radius: reduceMotion || isPresented ? 0 : 3)
            .animation(activeAnimation, value: isPresented)
    }
}

extension View {
    func stageElement(isPresented: Bool, order: Int, direction: Int = 1) -> some View {
        modifier(CinematicStageElement(isPresented: isPresented, order: order, direction: direction))
    }
}

// MARK: - Minimalist Bare Hero Marks (Consistent With App Iconography)

/// Clean, static minimalist glyph with zero decorative background discs, borders, or pulsing rings.
/// Microphone reuses the exact `Glyph(.mic)` mark from the app's input bar.
struct OnboardingHeroMark: View {
    let kind: OnboardingVisualKind
    var pendantShapeIndex: Int = 0
    var size: CGFloat = 34

    var body: some View {
        glyph
            .foregroundStyle(Palette.fg)
            .frame(height: size + 12)
            .accessibilityHidden(true)
    }

    @ViewBuilder private var glyph: some View {
        switch kind {
        case .pair:
            Glyph(.mac, size: size + 2)
        case .access(.notifications):
            Glyph(.bell, size: size + 2)
        case .access(.pendant):
            // Clean silhouette echo: circle for Omi (0), rounded square for Limitless (1).
            ZStack {
                if pendantShapeIndex == 1 {
                    RoundedRectangle(cornerRadius: Metrics.Radius.control)
                        .stroke(Palette.fg, lineWidth: 1.8)
                        .frame(width: size, height: size)
                } else {
                    Circle()
                        .stroke(Palette.fg, lineWidth: 1.8)
                        .frame(width: size + 2, height: size + 2)
                }
                Circle()
                    .fill(Palette.fg)
                    .frame(width: 7, height: 7)
            }
            .motion(Motion.standard, value: pendantShapeIndex)
        case .access(.location):
            Glyph(.pin, size: size + 2)
        case .access(.microphone):
            // Exact microphone glyph used in the input bar (`DictationField`).
            Glyph(.mic, size: size + 2)
        case .access(.health):
            Glyph(.heart, size: size + 2)
        case .allSet:
            EmptyView()
        }
    }
}

// MARK: - Minimalist Animated Checkmark ("You're All Set" Finale)

/// Pure vector checkmark path drawn from tail to tip with zero container, ring, or disc.
private nonisolated struct DrawnCheckmarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + rect.width * 0.14, y: rect.minY + rect.height * 0.54))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.40, y: rect.minY + rect.height * 0.79))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.86, y: rect.minY + rect.height * 0.24))
        return path
    }
}

/// Radically simple finale mark: one bare sage-green checkmark stroke that draws itself cleanly on the open canvas.
/// Zero background disc, zero rings, zero gradients; pure fade under Reduce Motion.
struct AllSetCelebrationMark: View {
    let isPresented: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var drawProgress: CGFloat = 0
    @State private var hapticCount = 0

    var body: some View {
        DrawnCheckmarkShape()
            .trim(from: 0, to: drawProgress)
            .stroke(
                Palette.ok,
                style: StrokeStyle(lineWidth: 3.5, lineCap: .round, lineJoin: .round)
            )
            .frame(width: 52, height: 52)
            .opacity(drawProgress > 0 ? 1 : 0)
            .sensoryFeedback(.success, trigger: hapticCount)
            .onAppear {
                animateIfReady()
            }
            .onChange(of: isPresented) { _, presented in
                if presented {
                    animateIfReady()
                } else {
                    drawProgress = 0
                }
            }
            .accessibilityHidden(true)
    }

    private func animateIfReady() {
        guard isPresented, drawProgress == 0 else { return }
        if reduceMotion {
            withAnimation(Motion.standard) {
                drawProgress = 1
            }
        } else {
            withAnimation(Motion.allSetBloom) {
                drawProgress = 1
            }
        }
        hapticCount += 1
    }
}

// MARK: - Full-Width Morphing Primary Button & Generously Proportioned Secondary Controls

/// Full-width primary onboarding button: stays full-width across states (idle -> working -> calm sage confirmed)
/// with critically damped transitions and tactile haptics. Zero borders.
struct OnboardingActionButton: View {
    let title: String
    var loadingTitle: String = "Working…"
    var approvedTitle: String = "Allowed"
    var state: ActionPillState = .idle
    var allowTapWhenApproved: Bool = false
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var fillColor: Color {
        switch state {
        case .idle: Palette.fg
        case .loading: Palette.ai.opacity(0.20)
        case .approved: Palette.ok
        }
    }

    private var foregroundColor: Color {
        switch state {
        case .idle: Palette.on
        case .loading: Palette.ai
        case .approved: Palette.on
        }
    }

    private var buttonHeight: CGFloat { Metrics.tapTarget + Metrics.Spacing.s }

    var body: some View {
        Button(action: action) {
            ZStack {
                switch state {
                case .idle:
                    Text(title)
                        .font(.bodyStrong)
                        .foregroundStyle(foregroundColor)
                        .lineLimit(1)
                        .padding(.horizontal, Metrics.Spacing.xl)
                        .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.95)))
                case .loading:
                    HStack(spacing: Metrics.Spacing.s) {
                        Spinner(size: .small)
                        Text(loadingTitle)
                            .font(.bodyStrong)
                            .lineLimit(1)
                    }
                    .foregroundStyle(foregroundColor)
                    .padding(.horizontal, Metrics.Spacing.xl)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.94)))
                case .approved:
                    HStack(spacing: Metrics.Spacing.s) {
                        Glyph(.tick, size: 15)
                        Text(approvedTitle)
                            .font(.bodyStrong)
                            .lineLimit(1)
                    }
                    .foregroundStyle(foregroundColor)
                    .padding(.horizontal, Metrics.Spacing.xl)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.92)))
                }
            }
            .frame(maxWidth: .infinity)
            .frame(height: buttonHeight)
            .background(fillColor, in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .allowsHitTesting(state == .idle || (allowTapWhenApproved && state == .approved))
        .animation(
            reduceMotion ? Motion.standard : (state == .approved ? Motion.onboardingApproved : Motion.onboardingButton),
            value: state
        )
        .sensoryFeedback(.impact(weight: .light), trigger: state) { _, new in new == .loading }
        .sensoryFeedback(.success, trigger: state) { _, new in new == .approved }
    }
}

/// Quiet secondary action beneath the primary button, always with generous horizontal padding and zero border.
struct OnboardingQuietButton: View {
    enum Look { case text, pill }

    let title: String
    var look: Look = .text
    var isDisabled: Bool = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.bodyStrong)
                .foregroundStyle(look == .pill ? Palette.fg : Palette.muted)
                .lineLimit(1)
                .padding(.horizontal, Metrics.Spacing.xl)
                .frame(maxWidth: look == .text ? .infinity : nil)
                .frame(height: look == .pill ? Metrics.tapTarget + Metrics.Spacing.s : Metrics.tapTarget)
                .background {
                    Capsule().fill(look == .pill ? Palette.tint : Color.clear)
                }
                .contentShape(.capsule)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        .disabled(isDisabled)
        .opacity(isDisabled ? 0.35 : 1)
    }
}

/// Native `PasteButton` styled as a generously proportioned pill (zero paste alert).
struct OnboardingPasteButton: View {
    @Binding var refusal: String?
    var onAccepted: () -> Void = {}
    @Environment(\.openURL) private var openURL

    var body: some View {
        PasteButton(payloadType: String.self) { pasted in
            guard let text = pasted.first?.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
            if let url = URL(string: text), PairOffer(link: url) != nil {
                refusal = nil
                onAccepted()
                openURL(url)
            } else {
                refusal = "That isn’t a pairing link."
            }
        }
        .labelStyle(.titleAndIcon)
        .controlSize(.large)
        .buttonBorderShape(.capsule)
        .tint(Palette.card)
        .foregroundStyle(Palette.fg)
    }
}

// MARK: - Top Bar Progress Dots

/// Minimal segmented dot progress anchored cleanly in the persistent top bar.
struct OnboardingProgressIndicator: View {
    let currentIndex: Int
    let totalCount: Int

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            ForEach(0..<totalCount, id: \.self) { index in
                Capsule()
                    .fill(index <= currentIndex ? Palette.fg : Palette.tint)
                    .frame(width: index == currentIndex ? 18 : 6, height: 5)
            }
        }
        .motion(Motion.onboardingStep, value: currentIndex)
    }
}

// MARK: - Pair Screen Inline QR Viewfinder (Borderless, Centered, Generous Breathing Room)

/// Camera permission state simplified for the inline QR viewfinder primitive.
enum InlineScannerState: Equatable {
    case notAsked
    case live
    case denied
}

/// Delicate four-corner reticle brackets drawn inside the rounded-square QR reader (zero outer box border).
private nonisolated struct ReticleCorners: Shape {
    var armLength: CGFloat = 24
    var cornerRadius: CGFloat = 14

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let r = min(cornerRadius, armLength)
        let a = armLength

        path.move(to: CGPoint(x: rect.minX, y: rect.minY + a))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
        path.addQuadCurve(to: CGPoint(x: rect.minX + r, y: rect.minY), control: CGPoint(x: rect.minX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.minX + a, y: rect.minY))

        path.move(to: CGPoint(x: rect.maxX - a, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
        path.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.minY + r), control: CGPoint(x: rect.maxX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + a))

        path.move(to: CGPoint(x: rect.maxX, y: rect.maxY - a))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - r))
        path.addQuadCurve(to: CGPoint(x: rect.maxX - r, y: rect.maxY), control: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX - a, y: rect.maxY))

        path.move(to: CGPoint(x: rect.minX + a, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX + r, y: rect.maxY))
        path.addQuadCurve(to: CGPoint(x: rect.minX, y: rect.maxY - r), control: CGPoint(x: rect.minX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY - a))

        return path
    }
}

/// Crisp two-line Mac menu bar instruction featuring Life's actual vector `L` logo inline
/// and an intentional line break so words never dangle awkwardly across lines.
struct PairMenuBarInstruction: View {
    var body: some View {
        VStack(spacing: Metrics.Spacing.xs / 2) {
            HStack(spacing: Metrics.Spacing.xs + 1) {
                Text("Click")
                ZStack {
                    RoundedRectangle(cornerRadius: 6)
                        .fill(Palette.tint)
                        .frame(width: 24, height: 22)
                    LifeLMark()
                        .fill(Palette.fg)
                        .frame(width: 9.5, height: 12)
                }
                .accessibilityLabel("Life")
                Text("in your Mac’s menu bar,")
            }
            Text("then Pair iPhone.")
        }
        .font(.onboardingLead)
        .foregroundStyle(Palette.muted)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// Compact inline rounded-square QR reader directly on the Pair screen (borderless, centered, airy spacing).
struct OnboardingPairStage<LivePreview: View>: View {
    let scannerState: InlineScannerState
    let errorMessage: String?
    @ViewBuilder var livePreview: LivePreview

    private let viewfinderSize: CGFloat = 224

    var body: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            viewfinderBox
            statusLine
        }
        .frame(maxWidth: .infinity)
    }

    private var viewfinderBox: some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.Radius.sheet)
        return ZStack {
            switch scannerState {
            case .live:
                livePreview
                    .clipShape(shape)
                ReticleCorners(armLength: 24, cornerRadius: 12)
                    .stroke(Color.white.opacity(0.86), style: StrokeStyle(lineWidth: 2.0, lineCap: .round))
                    .padding(Metrics.Spacing.l)
                    .allowsHitTesting(false)

            case .notAsked:
                shape.fill(Palette.card)
                ReticleCorners(armLength: 24, cornerRadius: 12)
                    .stroke(Palette.muted.opacity(0.30), style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
                    .padding(Metrics.Spacing.l)
                Glyph(.camera, size: 34)
                    .foregroundStyle(Palette.muted)

            case .denied:
                shape.fill(Palette.card)
                VStack(spacing: Metrics.Spacing.s) {
                    Glyph(.camera, size: 28)
                        .foregroundStyle(Palette.flag)
                    Text("Camera is off")
                        .font(.lineStrong)
                        .foregroundStyle(Palette.fg)
                }
                .padding(Metrics.Spacing.l)
            }
        }
        .frame(width: viewfinderSize, height: viewfinderSize)
        .motion(Motion.onboardingStep, value: scannerState)
    }

    @ViewBuilder private var statusLine: some View {
        if let errorMessage {
            Text(errorMessage)
                .font(.lineStrong)
                .foregroundStyle(Palette.flag)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .transition(.opacity)
        } else {
            let caption: String =
                switch scannerState {
                case .live: "Point at the QR code on your Mac.\nDirect, encrypted link."
                case .notAsked: "Allow camera to scan the QR code.\nDirect, encrypted link."
                case .denied: "Turn on Camera in Settings,\nor use Other options below."
                }
            Text(caption)
                .font(.line)
                .foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// Spoon-fed alternative pairing options sheet: iPhone Camera app (no permission needed) + Paste link.
struct PairOtherOptionsSheet: View {
    var onPreviewFlow: (() -> Void)? = nil
    let onClose: () -> Void

    @State private var pasteRefusal: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            HStack {
                Text("Other ways to pair")
                    .font(.header)
                    .foregroundStyle(Palette.fg)
                Spacer(minLength: 0)
                SetupDismissButton(label: "Close", action: onClose)
            }

            VStack(spacing: Metrics.Spacing.m) {
                OnboardingNoteCard(
                    icon: .camera,
                    title: "Scan with iPhone Camera",
                    message:
                        "Point your iPhone Camera at the QR code on your Mac and tap the yellow banner. No camera access needed here."
                )

                OnboardingNoteCard(
                    icon: .doc,
                    title: "Paste pairing link",
                    message: "Copied the pairing link on your Mac? Universal Clipboard shares it to this iPhone."
                ) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        OnboardingPasteButton(refusal: $pasteRefusal, onAccepted: onClose)
                        if let pasteRefusal {
                            Text(pasteRefusal)
                                .font(.line)
                                .foregroundStyle(Palette.flag)
                        }
                    }
                }
            }

            if let onPreviewFlow {
                Button {
                    onClose()
                    onPreviewFlow()
                } label: {
                    Text("Preview remaining steps")
                        .font(.heading)
                        .foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity)
                        .frame(height: Metrics.tapTarget)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }

            Spacer(minLength: 0)
        }
        .padding(.horizontal, Metrics.gutter)
        .padding(.top, Metrics.Spacing.xl)
        .padding(.bottom, Metrics.Spacing.l)
    }
}

// MARK: - Compact, Borderless, High-Signal Use-Case Previews

/// Ultra-compact, borderless preview tailored to each permission (Pendant intentionally shows no example).
struct OnboardingCompactPreview: View {
    let access: PhoneAccess

    var body: some View {
        switch access {
        case .notifications:
            // Realistic standalone iOS notification banner directly on `Palette.card` (zero nested boxes or headers).
            HStack(alignment: .center, spacing: Metrics.Spacing.m) {
                ZStack {
                    RoundedRectangle(cornerRadius: Metrics.Radius.control * 0.75)
                        .fill(Palette.fg)
                        .frame(width: 34, height: 34)
                    LifeLMark()
                        .fill(Palette.on)
                        .frame(width: 13, height: 16.5)
                }
                VStack(alignment: .leading, spacing: 2) {
                    HStack {
                        Text("Life").font(.lineStrong).foregroundStyle(Palette.fg)
                        Spacer(minLength: 0)
                        Text("now").font(.meta).foregroundStyle(Palette.muted)
                    }
                    Text("Maya asked if Friday still works. Your reply is ready.")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.m + 2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.sheet))

        case .pendant:
            EmptyView()

        case .location:
            // Compact single-row place tag preview.
            HStack(spacing: Metrics.Spacing.m) {
                Glyph(.pin, size: 17)
                    .foregroundStyle(Palette.fg)
                    .frame(width: 34, height: 34)
                    .background(Palette.tint, in: .circle)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Café Lumen")
                        .font(.bodyStrong)
                        .foregroundStyle(Palette.fg)
                    Text("Coffee with Maya · Tue 10:20")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.sheet))

        case .microphone:
            // Miniature echo of Life's own dictation input pill with the exact `Glyph(.mic)` mark.
            HStack(spacing: Metrics.Spacing.m) {
                Text("“Remind me to call the plumber at nine.”")
                    .font(.line)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Glyph(.mic, size: 17)
                    .foregroundStyle(Palette.fg)
                    .frame(width: 34, height: 34)
                    .background(Palette.tint, in: .circle)
            }
            .padding(.leading, Metrics.Spacing.l)
            .padding(.trailing, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: .capsule)

        case .health:
            // Two compact side-by-side borderless stat cards.
            HStack(spacing: Metrics.Spacing.m) {
                compactHealthTile(icon: .moon, value: "7 h 10", label: "Sleep")
                compactHealthTile(icon: .pulse, value: "5.2 km", label: "Run")
            }
        }
    }

    private func compactHealthTile(icon: Glyph.Mark, value: String, label: String) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(icon, size: 14)
                    .foregroundStyle(Palette.muted)
                Text(label)
                    .font(.metaStrong)
                    .foregroundStyle(Palette.muted)
            }
            Text(value)
                .font(.header)
                .foregroundStyle(Palette.fg)
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.m + 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}

// MARK: - Selectable Device / Option Rows (ZERO BORDERS!)

/// Borderless selectable option row using tonal surface elevation alone (no `.stroke` borders).
struct OnboardingOptionCard: View {
    let title: String
    let subtitle: String
    let isSelected: Bool
    let badge: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.m) {
                ZStack {
                    Circle()
                        .fill(isSelected ? Palette.fg : Palette.tint)
                        .frame(width: 22, height: 22)
                    if isSelected {
                        Circle()
                            .fill(Palette.on)
                            .frame(width: 8, height: 8)
                    }
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        Text(title)
                            .font(.bodyStrong)
                            .foregroundStyle(Palette.fg)
                        if let badge {
                            Text(badge)
                                .font(.metaStrong)
                                .foregroundStyle(Palette.ai)
                        }
                    }
                    Text(subtitle)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.m + 2)
            .background(isSelected ? Palette.wash : Color.clear, in: .rect(cornerRadius: Metrics.Radius.block))
            .background(isSelected ? Palette.card : Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .motion(Motion.standard, value: isSelected)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

// MARK: - Full-Screen QR Viewfinder Chrome (Full-Bleed Safe Area Mask)

/// Minimal viewfinder reticle and floating status pill over full-screen camera preview.
struct QRScannerChrome: View {
    let hint: String
    let errorMessage: String?
    let onClose: () -> Void

    private static let reticleSize: CGFloat = 248

    var body: some View {
        ZStack {
            Color.black.opacity(0.38)
                .ignoresSafeArea()
                .mask {
                    ZStack {
                        Rectangle().fill(.white).ignoresSafeArea()
                        RoundedRectangle(cornerRadius: Metrics.Radius.pill)
                            .frame(width: Self.reticleSize, height: Self.reticleSize)
                            .blendMode(.destinationOut)
                    }
                    .compositingGroup()
                }
                .allowsHitTesting(false)

            ReticleCorners(armLength: 28, cornerRadius: 16)
                .stroke(Color.white.opacity(0.85), style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .frame(width: Self.reticleSize, height: Self.reticleSize)
                .allowsHitTesting(false)

            VStack {
                HStack {
                    Spacer()
                    Button(action: onClose) {
                        Glyph(.close, size: 16)
                            .foregroundStyle(Color.white)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .contentShape(.circle)
                    }
                    .buttonStyle(.glass)
                    .buttonBorderShape(.circle)
                    .accessibilityLabel("Close scanner")
                }
                .padding(.horizontal, Metrics.gutter)
                .padding(.top, Metrics.Spacing.s)

                Spacer()

                VStack(spacing: Metrics.Spacing.s) {
                    if let errorMessage {
                        Text(errorMessage)
                            .font(.lineStrong)
                            .foregroundStyle(Palette.flag)
                            .padding(.horizontal, Metrics.Spacing.xl)
                            .padding(.vertical, Metrics.Spacing.s)
                            .glassEffect(.regular, in: .capsule)
                            .transition(.opacity)
                    }
                    Text(hint)
                        .font(.bodyStrong)
                        .foregroundStyle(Color.white)
                        .padding(.horizontal, Metrics.Spacing.xl)
                        .padding(.vertical, Metrics.Spacing.m)
                        .glassEffect(.regular, in: .capsule)
                }
                .padding(.bottom, Metrics.Spacing.xxl)
                .motion(Motion.standard, value: errorMessage)
            }
        }
    }
}

/// Quiet borderless card showing an inline note or action (e.g., confirmation or fallback option).
struct OnboardingNoteCard<Footer: View>: View {
    let icon: Glyph.Mark
    let title: String
    let message: String
    var isWarning: Bool = false
    @ViewBuilder var footer: Footer

    init(
        icon: Glyph.Mark,
        title: String,
        message: String,
        isWarning: Bool = false,
        @ViewBuilder footer: () -> Footer = { EmptyView() }
    ) {
        self.icon = icon
        self.title = title
        self.message = message
        self.isWarning = isWarning
        self.footer = footer()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                Glyph(icon, size: 18)
                    .foregroundStyle(isWarning ? Palette.flag : Palette.muted)
                    .padding(.top, Metrics.Spacing.xs / 2)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(title)
                        .font(.bodyStrong)
                        .foregroundStyle(Palette.fg)
                    Text(message)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            footer
        }
        .padding(Metrics.Spacing.l)
        .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}
