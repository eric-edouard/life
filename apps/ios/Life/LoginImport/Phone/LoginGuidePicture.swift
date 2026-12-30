import LifeUI
import SwiftUI

/// One picture of the film: the screen he sees in the other app, redrawn, with the thing to tap ringed, and the words
/// under it. Large and few: it is read in a window half its size.
struct LoginGuidePicture: View {
    static let size = CGSize(width: 390, height: 440)
    let step: LoginGuideStep
    let index: Int
    let count: Int

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            screen
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Palette.bg)
                .clipShape(.rect(cornerRadius: Metrics.Radius.pill))
            Text(step.words)
                .font(.profileName).foregroundStyle(Palette.fg)
                .multilineTextAlignment(.center)
                .lineLimit(2, reservesSpace: true).minimumScaleFactor(0.7)
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(0..<count, id: \.self) { place in
                    Capsule().fill(place == index ? Palette.fg : Palette.glass)
                        .frame(
                            width: place == index ? Metrics.Spacing.xl : Metrics.Spacing.s, height: Metrics.Spacing.s)
                }
            }
        }
        .padding(Metrics.Spacing.l)
        .frame(width: Self.size.width, height: Self.size.height)
        .background { Palette.bg.overlay(Palette.tint) }
    }

    @ViewBuilder private var screen: some View {
        switch step.place {
        case .passwordsHome: home(menu: false)
        case .passwordsMenu: home(menu: true)
        case .passwordsSelectAll: list(continues: false)
        case .passwordsContinue: list(continues: true)
        case .destination: destination
        case .confirm: confirm
        case .button(let label, let corner):
            ZStack(alignment: corner) {
                VStack(spacing: Metrics.Spacing.m) { ForEach(0..<3, id: \.self) { _ in blank } }
                    .padding(Metrics.Spacing.l).padding(.vertical, Metrics.tapTarget)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                bar(label).ringed().padding(Metrics.Spacing.l)
            }
        case .row(let label):
            VStack(spacing: Metrics.Spacing.l) {
                blank
                Text(label).font(.header).foregroundStyle(Palette.fg)
                    .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                    .background(Palette.tint, in: .capsule).ringed()
                blank
            }
            .padding(.horizontal, Metrics.Spacing.xl)
        }
    }

    private func home(menu: Bool) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack {
                Spacer()
                if menu { bar("•••") } else { bar("•••").ringed() }
            }
            Text("Passwords").font(.largeTitle).foregroundStyle(Palette.fg)
            Grid(horizontalSpacing: Metrics.Spacing.m, verticalSpacing: Metrics.Spacing.m) {
                GridRow {
                    tile("All"); tile("Passkeys")
                }
                GridRow {
                    tile("Codes"); tile("Wi-Fi")
                }
            }
        }
        .padding(Metrics.Spacing.l)
        .opacity(menu ? Metrics.Opacity.earlier : 1)
        .overlay(alignment: .topTrailing) {
            if menu {
                Text("Export Data to Another App").font(.header).foregroundStyle(Palette.fg)
                    .padding(Metrics.Spacing.l)
                    .background { ground(Metrics.Radius.block) }
                    .ringed(Metrics.Radius.block)
                    .padding(.top, Metrics.tapTarget + Metrics.Spacing.xl).padding(.trailing, Metrics.Spacing.l)
            }
        }
    }

    private func list(continues: Bool) -> some View {
        VStack(spacing: Metrics.Spacing.m) {
            HStack {
                Spacer()
                if continues { bar("Continue").ringed() } else { bar("Continue") }
            }
            ForEach(["shop.example", "travel.example"], id: \.self) { site in
                HStack(spacing: Metrics.Spacing.m) {
                    check(isOn: continues)
                    Text(site).font(.header).foregroundStyle(Palette.fg)
                    Spacer()
                }
                .padding(Metrics.Spacing.m)
                .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            }
            Spacer(minLength: 0)
            HStack {
                Spacer()
                if continues { bar("Deselect All") } else { bar("Select All").ringed() }
            }
        }
        .padding(Metrics.Spacing.l)
    }

    private var destination: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text("Select a Destination").font(.profileName).foregroundStyle(Palette.fg)
            HStack(spacing: Metrics.Spacing.m) {
                check(isOn: true)
                lifeIcon(Metrics.disc)
                Text("Life").font(.header).foregroundStyle(Palette.fg)
                Spacer()
            }
            .padding(Metrics.Spacing.m)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            .ringed(Metrics.Radius.block)
            Spacer(minLength: 0)
            wide("Continue")
        }
        .padding(Metrics.Spacing.l)
    }

    private var confirm: some View {
        VStack(spacing: Metrics.Spacing.l) {
            Spacer(minLength: 0)
            lifeIcon(Metrics.reachButton)
            Text("Export to “Life”?").font(.profileName).foregroundStyle(Palette.fg)
            Spacer(minLength: 0)
            wide("Continue in “Life”").ringed()
        }
        .padding(Metrics.Spacing.l)
    }

    private func bar(_ label: String) -> some View {
        Text(label).font(.header).foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.m).frame(minHeight: Metrics.tapTarget)
            .background { ground(Metrics.tapTarget / 2) }
    }

    private func tile(_ name: String) -> some View {
        Text(name).font(.header).foregroundStyle(Palette.fg)
            .padding(Metrics.Spacing.m)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
    }

    private func wide(_ label: String) -> some View {
        Text(label).font(.header).foregroundStyle(Palette.on)
            .frame(maxWidth: .infinity, minHeight: Metrics.askDisc)
            .background(Palette.ai, in: .capsule)
    }

    private func check(isOn: Bool) -> some View {
        Glyph(.tick, size: 14).foregroundStyle(isOn ? Palette.on : .clear)
            .frame(width: Metrics.Question.mark, height: Metrics.Question.mark)
            .background(isOn ? Palette.ai : Palette.glass, in: .circle)
    }

    private func lifeIcon(_ size: CGFloat) -> some View {
        Glyph(.life, size: size * 0.6).foregroundStyle(Palette.bg)
            .frame(width: size, height: size)
            .background(Palette.fg, in: .rect(cornerRadius: size * 0.26))
    }

    /// Opaque: a menu hides what is under it.
    private func ground(_ radius: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: radius).fill(Palette.bg)
            .overlay { RoundedRectangle(cornerRadius: radius).fill(Palette.glass) }
    }

    private var blank: some View {
        RoundedRectangle(cornerRadius: Metrics.Radius.control).fill(Palette.tint).frame(height: Metrics.tapTarget)
    }
}

extension View {
    /// "Tap here": the one mark of the film.
    fileprivate func ringed(_ radius: CGFloat = Metrics.askDisc / 2) -> some View {
        overlay {
            RoundedRectangle(cornerRadius: radius + Metrics.Spacing.xs)
                .strokeBorder(Palette.ai, lineWidth: Metrics.Spacing.xs)
                .padding(-Metrics.Spacing.s)
        }
    }
}
