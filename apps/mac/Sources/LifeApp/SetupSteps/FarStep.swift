import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI

/// Step 7, how far back: what his sources already hold, one range priced in nights and dollars, and his pick as the OK.
struct FarStep: View {
    let setup: Setup

    private func submit() { Task { await setup.submitFar() } }

    private var authorizationNote: String? {
        guard setup.hasEnabledSources, setup.aiIntegration?.howFarBack != nil else { return nil }
        return
            "Read by \(setup.aiIntegration?.name ?? "the AI you chose"), on your account. Your pick is your OK: Life never asks again for this."
    }

    var body: some View {
        SetupPage(setup: setup, answer: setup.farAnswer, footerNote: authorizationNote, act: { submit() }) {
            Part(at: 0) { Question("How far back should Life read?") }
            if !setup.hasEnabledSources {
                Part(at: 1) {
                    Lead("No sources connected yet. Life starts from today, and you can add sources any time.")
                }
            } else {
                Part(at: 1) { Lead("Life reads in the background, newest first. You can use it from tonight.") }
                if let far = setup.aiIntegration?.howFarBack {
                    Part(at: 2) {
                        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                            if !setup.holdingSources.isEmpty {
                                Tile {
                                    ForEach(setup.holdingSources) { integration in
                                        LabeledValue(value: integration.holds ?? "") {
                                            HStack(spacing: Brand.Spacing.s) {
                                                Integration.icon(
                                                    integration.icon, size: Brand.Size.compactIntegrationIcon)
                                                Text(integration.name)
                                            }
                                        }
                                    }
                                }
                            }
                            ranges(far)
                            if setup.canImportWhatsApp {
                                WhatsAppHistoryTile(setup: setup)
                            }
                        }
                    }
                    if let why = setup.saveWhy {
                        Part(at: 3) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
                    }
                } else {
                    if setup.canImportWhatsApp {
                        Part(at: 2) { WhatsAppHistoryTile(setup: setup) }
                    }
                    Part(at: 3) {
                        HStack(spacing: Brand.Spacing.row) {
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
        VStack(spacing: Brand.Spacing.s) {
            ForEach(far.choices) { choice in
                OptionCard(
                    title: choice.label,
                    small: choice.hours < 8 ? "ready tonight" : "about \(Int(choice.hours.rounded())) hours",
                    fig: choice.usd.map { "about $\(Int($0.rounded()))" } ?? "On your plan",
                    pick: choice.pick == true,
                    chosen: setup.farPicked?.from == choice.from
                ) { setup.select(far: choice.from) }
            }
        }
    }

}
