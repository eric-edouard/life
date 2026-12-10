import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Step 7, how far back: what his sources already hold, one range priced in nights and dollars, and his pick as the OK.
struct FarStep: View {
    let setup: Setup

    var body: some View {
        SetupPage(setup: setup, answer: answer, act: { read() }) {
            Part(at: 0) { Question("How far back should Life read?") }
            if !setup.hasEnabledSources {
                Part(at: 1) {
                    Lead("No sources connected yet. Life starts from today, and you can add sources any time.")
                }
            } else {
                Part(at: 1) { Lead("Life reads in the background, newest first. You can use it from tonight.") }
                if let far = setup.aiIntegration?.howFarBack {
                    Part(at: 2) {
                        if !setup.holdingSources.isEmpty {
                            Tile {
                                ForEach(setup.holdingSources) { integration in
                                    LabeledValue(value: integration.holds ?? "") {
                                        HStack(spacing: 8) {
                                            Integration.icon(integration.icon, size: 20)
                                            Text(integration.name)
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Part(at: 3) { ranges(far) }
                    Part(at: 4) {
                        PrivacyLine(
                            "Read by \(setup.aiIntegration?.name ?? "the AI you chose"), on your account. Your pick is your OK: Life never asks again for this."
                        )
                    }
                    if let why = setup.saveWhy {
                        Part(at: 5) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
                    }
                } else {
                    Part(at: 2) {
                        HStack(spacing: 10) {
                            Spinner()
                            Text("Reading what your sources hold…").font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.muted)
                        }
                    }
                }
            }
        }
    }

    /// The three ranges, priced by the helper: Life's pick comes from the server (`choice.pick`).
    private func ranges(_ far: Integration.HowFarBack) -> some View {
        VStack(spacing: 8) {
            ForEach(far.choices) { choice in
                OptionCard(
                    title: choice.label,
                    small: choice.hours < 8 ? "ready tonight" : "about \(Int(choice.hours.rounded())) hours",
                    fig: choice.usd.map { "about $\(Int($0.rounded()))" } ?? "On your Claude plan",
                    pick: choice.pick == true,
                    chosen: setup.farPicked?.from == choice.from
                ) { setup.select(far: choice.from) }
            }
        }
    }

    /// The answer names the range he picked, or Continue when no sources are turned on yet.
    private var answer: String? {
        if !setup.hasEnabledSources { return "Continue" }
        guard let choices = setup.aiIntegration?.howFarBack?.choices, let chosen = setup.farPicked,
            let at = choices.firstIndex(where: { $0.from == chosen.from }),
            setup.catalog.farAnswers.indices.contains(at)
        else { return nil }
        return setup.catalog.farAnswers[at]
    }

    private func read() {
        if !setup.hasEnabledSources {
            setup.advance()
            return
        }
        guard let from = setup.farPicked?.from else { return }
        Task { await setup.read(from: from) }
    }
}
