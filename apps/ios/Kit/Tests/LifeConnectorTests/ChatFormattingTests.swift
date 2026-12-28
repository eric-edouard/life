import Foundation
import LifeWire
import Testing

@Suite("ChatFormatting")
struct ChatFormattingTests {
    private struct FixtureFile: Decodable {
        struct Span: Decodable {
            let text: String
            let styles: [String]
            let href: String?
        }
        struct Case: Decodable {
            let id: String
            let syntax: String
            let features: [String]
            let input: String
            let plain: String
            let spans: [Span]
        }
        let cases: [Case]
    }

    private struct CollectedSpan: Equatable {
        let text: String
        let style: String
        let href: String?
    }

    private static func collectSpans(
        _ blocks: [ChatFormatting.BlockNode], supported: Set<String>
    ) -> [CollectedSpan] {
        var out: [CollectedSpan] = []
        func walk(_ nodes: [ChatFormatting.InlineNode]) {
            for node in nodes {
                switch node {
                case .text:
                    break
                case .inlineCode(let s):
                    if supported.contains("inline_code") {
                        out.append(.init(text: s, style: "inline_code", href: nil))
                    }
                case .bold(let c):
                    if supported.contains("bold") {
                        out.append(.init(text: ChatFormatting.plainOfInlines(c), style: "bold", href: nil))
                    }
                    walk(c)
                case .italic(let c):
                    if supported.contains("italic") {
                        out.append(.init(text: ChatFormatting.plainOfInlines(c), style: "italic", href: nil))
                    }
                    walk(c)
                case .strikethrough(let c):
                    if supported.contains("strikethrough") {
                        out.append(.init(text: ChatFormatting.plainOfInlines(c), style: "strikethrough", href: nil))
                    }
                    walk(c)
                case .underline(let c):
                    if supported.contains("underline") {
                        out.append(.init(text: ChatFormatting.plainOfInlines(c), style: "underline", href: nil))
                    }
                    walk(c)
                case .spoiler(let c):
                    if supported.contains("spoiler") {
                        out.append(.init(text: ChatFormatting.plainOfInlines(c), style: "spoiler", href: nil))
                    }
                    walk(c)
                case .image:
                    break
                case .link(let c, let href, let safe, let misleading):
                    if supported.contains("inline_link"), safe, !misleading {
                        out.append(.init(text: ChatFormatting.plainOfInlines(c), style: "link", href: href))
                    }
                    walk(c)
                }
            }
        }
        for block in blocks {
            switch block {
            case .paragraph(let lines), .blockquote(let lines):
                lines.forEach(walk)
            case .heading(_, let c):
                if supported.contains("headers") || supported.contains("bold") {
                    out.append(.init(text: ChatFormatting.plainOfInlines(c), style: "bold", href: nil))
                }
                walk(c)
            case .list(_, _, let items):
                items.forEach { walk($0.children) }
            case .codeBlock, .table:
                break
            }
        }
        return out
    }

    @Test func sharedFixtureCasesMatchSpecAndSpans() throws {
        let testFile = URL(fileURLWithPath: #filePath)
        // apps/ios/Kit/Tests/LifeConnectorTests/ChatFormattingTests.swift -> repo root
        let repoRoot =
            testFile
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fixtureURL = repoRoot.appendingPathComponent("fixtures/messaging-formatting-cases.json")
        let data = try Data(contentsOf: fixtureURL)
        let fixture = try JSONDecoder().decode(FixtureFile.self, from: data)
        #expect(!fixture.cases.isEmpty)
        for item in fixture.cases {
            let syntax = ChatFormatting.Syntax(rawValue: item.syntax) ?? .markdown
            #expect(
                ChatFormatting.plainText(item.input, syntax: syntax) == item.plain,
                "Plain mismatch: \(item.id)"
            )
            let supported = Set(item.features)
            let blocks = ChatFormatting.parseBlocks(item.input, syntax: syntax)
            let actual = Self.collectSpans(blocks, supported: supported)
            let expected = item.spans.flatMap { span in
                span.styles.map { CollectedSpan(text: span.text, style: $0, href: span.href) }
            }
            #expect(actual == expected, "Span mismatch: \(item.id)")
            if !expected.isEmpty {
                #expect(ChatFormatting.mayContainFormatting(item.input), "Fast path missed formatting: \(item.id)")
            }
        }
    }

    @Test func misleadingTwoLabelDomainsApprovalDestinationsAndFastPath() {
        #expect(ChatFormatting.isMisleadingLinkLabel("example.com", href: "https://other.org/a"))
        #expect(
            ChatFormatting.isMisleadingLinkLabel("https://bank.example.com", href: "https://evil.example.org/login"))
        #expect(!ChatFormatting.isMisleadingLinkLabel("example.com", href: "https://example.com/docs"))
        #expect(!ChatFormatting.isSafeOutboundURL("javascript:alert(1)"))
        #expect(!ChatFormatting.isSafeOutboundURL("https://matrix.to/#/@wa_ana:life.local"))

        // Approval drafts reveal the full destination URL even when the label mentions the host
        #expect(
            ChatFormatting.approvalDestinationSuffix(label: "docs", href: "https://example.com/secret?x=1")
                == " (https://example.com/secret?x=1)"
        )
        #expect(
            ChatFormatting.approvalDestinationSuffix(label: "example.com", href: "https://example.com/phish")
                == " (https://example.com/phish)"
        )
        #expect(
            ChatFormatting.approvalDestinationSuffix(
                label: "https://example.com/exact", href: "https://example.com/exact"
            ) == nil
        )

        // Plain sentences bypass AST parsing cleanly
        #expect(!ChatFormatting.mayContainFormatting("See you at 7pm tonight!"))
        #expect(ChatFormatting.mayContainFormatting("*bold*"))
    }

    @Test func chatTakesAndDraftDecodeOptionalFormatting() throws {
        let takesJSON = """
            {"file":true,"mentions":true,"reaction":true,"reply":true,"typing":false,"readReceipts":false,"edit":false,"unsend":false,"formatting":["bold","italic","unordered_list"]}
            """
        let takes = try JSONDecoder().decode(ChatTakes.self, from: Data(takesJSON.utf8))
        #expect(takes.formatting == ["bold", "italic", "unordered_list"])

        let plainTakesJSON = """
            {"file":true,"mentions":false,"reaction":false,"reply":false,"typing":false,"readReceipts":false,"edit":false,"unsend":false}
            """
        let plainTakes = try JSONDecoder().decode(ChatTakes.self, from: Data(plainTakesJSON.utf8))
        #expect(plainTakes.formatting == nil)
    }
}
