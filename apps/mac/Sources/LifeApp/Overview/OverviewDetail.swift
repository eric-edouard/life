import Foundation
import LifeAppWire
import SwiftUI

/// One node opened over the map's far side: how it is, what it holds, and the one thing he can do about it.
struct OverviewDetail: View {
    let node: OverviewState.Node
    /// What is under way on it, in words.
    let busy: String?
    /// The choice being saved.
    let chosen: OverviewState.Action?
    /// Why his last press did not work.
    let problem: String?
    /// What his last import left to say, though it worked.
    let note: String?
    let act: (OverviewState.Press) -> Void
    let choose: (OverviewState.Control.Choice) -> Void
    let openScreen: () -> Void
    let close: () -> Void

    var body: some View {
        // As tall as the window gives it, its privacy at the foot; what needs more scrolls and never grows the window.
        GeometryReader { space in
            ScrollView {
                content.frame(minHeight: space.size.height, alignment: .topLeading)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Brand.paper, in: RoundedRectangle(cornerRadius: Brand.panel, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: Brand.panel, style: .continuous))
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.none) {
            HStack(alignment: .top) {
                OverviewIcon(name: node.icon, size: 44).font(.system(size: 26, weight: .medium))
                    .frame(width: OverviewLayout.panelIcon, height: OverviewLayout.panelIcon, alignment: .leading)
                Spacer()
                Button(action: close) {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Brand.muted)
                        .frame(width: OverviewLayout.closeButton, height: OverviewLayout.closeButton).floatingGlass(
                            in: Circle()
                        )
                        .contentShape(Circle())
                }
                .buttonStyle(.plain).keyboardShortcut(.cancelAction).accessibilityLabel("Close")
            }
            Text(node.name).font(Brand.sans(26, Brand.Weight.semibold)).tracking(-0.4)
                .padding(.top, Brand.Spacing.content)
            HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.s) {
                if busy != nil { Spinner() }
                Text(busy ?? problem ?? note ?? node.status).font(Brand.sans(Brand.TextSize.body))
                    .foregroundStyle(
                        busy == nil && (problem != nil || node.health == .broken) ? Brand.flag : Brand.muted
                    )
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.top, Brand.Spacing.xs)
            if !node.about.isEmpty {
                Text(node.about).font(Brand.sans(Brand.TextSize.body)).lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true).padding(.top, Brand.Spacing.l)
            }
            if !node.accounts.isEmpty {
                VStack(spacing: Brand.Spacing.l) { ForEach(node.accounts) { AccountBar(account: $0) } }
                    .padding(.top, Brand.Spacing.xl)
            }
            if !node.facts.isEmpty {
                VStack(spacing: Brand.Spacing.m) {
                    ForEach(node.facts) { fact in
                        HStack(alignment: fact.isAddress ? .center : .firstTextBaseline) {
                            Text(fact.label).foregroundStyle(Brand.muted)
                            Spacer(minLength: Brand.Spacing.m)
                            if fact.isAddress {
                                CopyChip(text: fact.value)
                            } else {
                                Text(fact.value).monospacedDigit().multilineTextAlignment(.trailing)
                            }
                        }
                        if fact.isAddress {
                            Text(fact.value).textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
                .font(Brand.sans(Brand.TextSize.line))
                .padding(.top, Brand.Spacing.xl)
            }
            // What fixes it comes before what tunes it.
            if let action = node.action, leads(action) { button(action) }
            if !node.controls.isEmpty {
                VStack(spacing: Brand.Spacing.l) {
                    ForEach(node.controls) { control in
                        OverviewControl(
                            control: control, chosen: chosen, act: act, choose: choose,
                            open: control.id == OverviewScreenToday.control ? openScreen : nil)
                    }
                }
                .disabled(busy != nil)
                .padding(.top, Brand.Spacing.xl)
            }
            if let title = node.recentTitle, !node.recent.isEmpty {
                VStack(alignment: .leading, spacing: Brand.Spacing.m) {
                    Text(title).font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                    ForEach(node.recent) { one in
                        HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.m) {
                            Text(one.words).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            Text(one.when).monospacedDigit().foregroundStyle(one.isFailure ? Brand.flag : Brand.muted)
                                .fixedSize()
                        }
                        .font(Brand.sans(Brand.TextSize.line))
                    }
                }
                .padding(.top, Brand.Spacing.xl)
            }
            if let action = node.action, !leads(action) { button(action) }
            Spacer(minLength: Brand.Spacing.l)
            if let privacy = node.privacy {
                Text("Privacy").font(Brand.sans(Brand.FontSize.caption, Brand.Weight.semibold))
                    .foregroundStyle(Brand.muted).padding(.bottom, Brand.Spacing.xs)
                Text(privacy).font(Brand.sans(Brand.FontSize.caption)).foregroundStyle(Brand.faint)
                    .lineSpacing(2).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(Brand.Spacing.xl)
        .frame(maxWidth: .infinity, alignment: .topLeading)
    }

    /// The main button, and any on a broken thing, goes above its controls.
    private func leads(_ action: OverviewState.Press) -> Bool { !action.does.isQuiet || node.health == .broken }

    @ViewBuilder private func button(_ action: OverviewState.Press) -> some View {
        Group {
            if action.does.isQuiet {
                Chip(words: action.words, small: false) { act(action) }
            } else {
                Button(action.words) { act(action) }.buttonStyle(CreamButton()).disabled(busy != nil)
            }
        }
        .padding(.top, Brand.Spacing.xl)
    }
}

/// One AI account: how much is left, as a bar.
private struct AccountBar: View {
    let account: OverviewState.Account

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
            HStack(alignment: .firstTextBaseline) {
                Text(account.name).font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                Spacer()
                Text(account.left).font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
            }
            if let level = account.level {
                GeometryReader { space in
                    Capsule().fill(Brand.fg.opacity(0.12))
                    Capsule().fill(account.isAgents ? Brand.ai : Brand.fg)
                        .frame(width: space.size.width * min(1, max(0, level)))
                }
                .frame(height: OverviewLayout.levelBar)
            }
            HStack(alignment: .firstTextBaseline) {
                Text(account.use)
                Spacer()
                Text(account.words)
            }
            .font(Brand.sans(Brand.FontSize.caption)).foregroundStyle(Brand.muted)
        }
        .accessibilityElement(children: .combine)
    }
}

/// An export dropped in: what is new in it and what reading it uses, before anything is read.
struct OverviewImport: View {
    let name: String
    let state: OverviewImports.State
    let choose: () -> Void
    /// The files dropped here; false when they are not taken.
    let drop: ([URL]) -> Bool
    let start: () -> Void
    let close: () -> Void
    @State private var isOver = false

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.l) {
            HStack(alignment: .top) {
                Text("Import \(name)").font(Brand.sans(26, Brand.Weight.semibold)).tracking(-0.4)
                Spacer()
                Button(action: close) {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Brand.muted)
                        .frame(width: OverviewLayout.closeButton, height: OverviewLayout.closeButton).floatingGlass(
                            in: Circle())
                }
                .buttonStyle(.plain).keyboardShortcut(.cancelAction).accessibilityLabel("Close")
            }
            switch state {
            case .found(let found, _): what(found, isReading: false)
            case .reading(let found): what(found, isReading: true)
            case .choosing(let why): target(why: why, isChecking: false)
            case .checking: target(why: nil, isChecking: true)
            }
            Spacer(minLength: 0)
            Text("Nothing is read until you choose Import.").font(Brand.sans(Brand.FontSize.caption))
                .foregroundStyle(Brand.faint)
        }
        .padding(Brand.Spacing.xl)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Brand.paper, in: RoundedRectangle(cornerRadius: Brand.panel, style: .continuous))
    }

    @ViewBuilder private func what(_ found: ImportPreview.Found, isReading: Bool) -> some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
            Text(found.new.formatted()).font(Brand.sans(32, Brand.Weight.semibold)).tracking(-0.6)
            Text(found.new == 1 ? "new conversation" : "new conversations")
                .font(Brand.sans(Brand.TextSize.body)).foregroundStyle(Brand.muted)
        }
        VStack(spacing: Brand.Spacing.m) {
            fact("Already in Life", found.known.formatted())
            fact("Reading them uses", found.usage)
            fact("File", found.file)
        }
        .font(Brand.sans(Brand.TextSize.line))
        if isReading {
            HStack(spacing: Brand.Spacing.s) {
                Spinner()
                Text("Reading. You can close this.").foregroundStyle(Brand.muted)
            }
            .font(Brand.sans(Brand.TextSize.body)).frame(height: OverviewLayout.importButton)
        } else if found.new > 0 {
            Button("Import", action: start).buttonStyle(CreamButton())
        } else {
            Chip(words: "Choose another file", act: choose)
        }
    }

    @ViewBuilder private func target(why: String?, isChecking: Bool) -> some View {
        Button(action: choose) {
            VStack(spacing: Brand.Spacing.m) {
                if isChecking {
                    Spinner()
                    Text("Looking inside…").font(Brand.sans(Brand.TextSize.title, Brand.Weight.semibold))
                } else {
                    Image(systemName: "arrow.down.doc").font(.system(size: 30, weight: .regular))
                        .accessibilityHidden(true)
                    Text("Drop your export here").font(Brand.sans(Brand.TextSize.title, Brand.Weight.semibold))
                    Text("or click to choose it").font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                }
            }
            .frame(maxWidth: .infinity).frame(height: OverviewLayout.dropArea)
            .background(
                Brand.fg.opacity(isOver ? 0.16 : 0.07),
                in: RoundedRectangle(cornerRadius: Brand.block, style: .continuous)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(isChecking)
        .dropDestination(for: URL.self) { files, _ in
            drop(files)
        } isTargeted: {
            isOver = $0
        }
        if let why {
            Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                .fixedSize(horizontal: false, vertical: true)
        }
        Text("In \(name), open Settings, then Data controls, then Export. The file comes by mail.")
            .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted).lineSpacing(2)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func fact(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(Brand.muted)
            Spacer(minLength: Brand.Spacing.m)
            Text(value).monospacedDigit().lineLimit(OverviewLayout.rowLines).truncationMode(.middle)
        }
    }
}
