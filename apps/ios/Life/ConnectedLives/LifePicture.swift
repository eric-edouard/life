import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Two people and the line between their Lives: his phone stands in it while he checks every answer, the line passes over
/// it once Life answers by itself, and a gap means nothing goes through.
struct LifePicture: View {
    enum Line: Equatable {
        case asks, direct, paused
        case connecting(ConnectLink)
    }

    /// The other person; nil: nobody yet.
    let name: String?
    var person: Party?
    let line: Line
    @Environment(PartyBook.self) private var parties
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            face(name ?? "Someone") {
                if let name {
                    LifeFace(name: name, person: person, size: Metrics.Settings.lifeFace)
                } else {
                    Glyph(.plus, size: 26).foregroundStyle(Palette.muted)
                        .frame(width: Metrics.Settings.lifeFace, height: Metrics.Settings.lifeFace)
                        .background(Palette.tint, in: .circle)
                }
            }
            LifeLine(line: line)
                .frame(maxWidth: .infinity)
                .frame(height: Metrics.Settings.lifeFace)
            face("You") {
                LifeFace(
                    name: settings.value?.profile?.called ?? Party.owner.name, person: parties.byRef[Party.owner.ref],
                    size: Metrics.Settings.lifeFace)
            }
        }
        .frame(maxWidth: Metrics.Settings.lifePicture)
        .frame(maxWidth: .infinity)
        .padding(.vertical, Metrics.Spacing.s)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    private func face(_ name: String, @ViewBuilder picture: () -> some View) -> some View {
        VStack(spacing: Metrics.Spacing.s) {
            picture()
            Text(name).font(.lineStrong).foregroundStyle(Palette.fg).lineLimit(2).minimumScaleFactor(0.7)
        }
        .frame(width: Metrics.Settings.lifeFace)
    }

    private var spoken: String {
        let name = name ?? "someone"
        return switch line {
        case .asks: "Questions from \(name) stop at your phone"
        case .direct: "Questions from \(name) are answered directly"
        case .paused: "Paused"
        case .connecting(.joined): "Connected"
        case .connecting(.apart), .connecting(.trying): "Not connected"
        }
    }
}

/// Someone's face by what Life knows of them, else by the name their own Life gave.
struct LifeFace: View {
    let name: String
    let person: Party?
    let size: CGFloat

    var body: some View {
        if let person { Face(party: person, size: size) } else { Face(name: name, kind: .person, size: size) }
    }
}

private struct LifeLine: View {
    let line: LifePicture.Line
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var width: CGFloat = 0
    /// Each new choice sends one question along the line.
    @State private var trips = 0

    private struct Trip {
        var way: CGFloat = 0
        var opacity = 0.0
    }

    var body: some View {
        ZStack {
            if case .connecting(let link) = line {
                ConnectLine(link: link, height: Metrics.Settings.lifeLine).transition(.opacity)
            } else {
                stops.transition(.opacity)
            }
        }
        .motion(Motion.morph, value: line)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: {
            width = $0
        }
        .onAppear { trips += 1 }
        .onChange(of: line) { trips += 1 }
    }

    private var stops: some View {
        ZStack {
            HStack(spacing: gap) {
                bar; bar
            }
            .overlay(alignment: .leading) { if !reduceMotion, line != .paused { question } }
            if line == .paused {
                Glyph(.pause, size: 24).foregroundStyle(Palette.muted).transition(.opacity)
            } else {
                phone
                    .scaleEffect(line == .direct ? Metrics.Settings.lifePhoneAside : 1)
                    .offset(y: line == .direct ? Metrics.Settings.lifePhoneDrop : 0)
                    .opacity(line == .direct ? Metrics.Opacity.notSent : 1)
                    .transition(.opacity)
            }
        }
    }

    private var gap: CGFloat {
        switch line {
        case .asks: Metrics.Settings.lifePhone.width + Metrics.Spacing.s
        case .paused: Metrics.Settings.lifePhone.width
        // The two halves overlap, so no seam shows between their round ends.
        case .direct, .connecting: -Metrics.Settings.lifeLine
        }
    }

    private var bar: some View {
        RoundedRectangle(cornerRadius: Metrics.Settings.lifeLine / 2)
            .fill(line == .paused ? Palette.tint : Palette.fg)
            .frame(height: Metrics.Settings.lifeLine)
    }

    private var phone: some View {
        RoundedRectangle(cornerRadius: Metrics.Settings.lifePhoneRadius)
            .strokeBorder(Palette.fg, lineWidth: Metrics.Stroke.quoteBar)
            .frame(width: Metrics.Settings.lifePhone.width, height: Metrics.Settings.lifePhone.height)
            .overlay {
                VStack(spacing: Metrics.Spacing.xs) {
                    card(Palette.ai); card(Palette.tint)
                }
                .opacity(line == .direct ? Metrics.Opacity.dim : 1)
            }
    }

    private func card(_ color: Color) -> some View {
        RoundedRectangle(cornerRadius: Metrics.Settings.lifeCardRadius).fill(color)
            .frame(width: Metrics.Settings.lifeCard.width, height: Metrics.Settings.lifeCard.height)
    }

    /// One question on its way: to his phone, or all along the line.
    private var question: some View {
        let far = max(0, line == .direct ? width - Metrics.Settings.lifeDot : (width - gap) / 2)
        return Circle().fill(Palette.ai)
            .frame(width: Metrics.Settings.lifeDot, height: Metrics.Settings.lifeDot)
            .keyframeAnimator(initialValue: Trip(), trigger: trips) { dot, trip in
                dot.offset(x: trip.way * far).opacity(trip.opacity)
            } keyframes: { _ in
                KeyframeTrack(\.way) {
                    LinearKeyframe(0, duration: 0.4)
                    CubicKeyframe(1, duration: 1.1)
                }
                KeyframeTrack(\.opacity) {
                    LinearKeyframe(0, duration: 0.4)
                    LinearKeyframe(1, duration: 0.15)
                    LinearKeyframe(1, duration: 0.7)
                    LinearKeyframe(0, duration: 0.25)
                }
            }
    }
}

#if DEBUG
    #Preview("Asks, direct, paused, connecting") {
        PrivacyPreview {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xxl) {
                    LifePicture(name: "Maya", line: .asks)
                    LifePicture(name: "Maya", line: .direct)
                    LifePicture(name: "Maya", line: .paused)
                    LifePicture(name: nil, line: .connecting(.apart))
                    LifePicture(name: "Maya", line: .connecting(.trying))
                    LifePicture(name: "Maya", line: .connecting(.joined))
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }
    }
#endif
