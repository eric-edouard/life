import Foundation
import Testing

@testable import LifeConnector

@Test func aComponentLinkOpensOnlyInADebugBuildAndOnlyWhole() throws {
    let props = #"{"columns":["Bags"],"rows":[["3"]]}"#.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    let url = try #require(
        URL(string: "lifelog://component/answer%20block%3A%20table?state=unfolded&layout=pager&props=\(props)"))
    let link = try #require(ComponentLink(url: url, isDebugBuild: true))
    #expect(link.list == "answer block" && link.kind == "table")
    #expect(link.state == "unfolded" && link.layout == .pager)
    #expect(link.props == Data(#"{"columns":["Bags"],"rows":[["3"]]}"#.utf8))
    #expect(ComponentLink(url: url, isDebugBuild: false) == nil)
    for bad in [
        "lifelog://component/answer%20block%3A%20table?props=%7Bnot",
        "lifelog://component/answer%20block%3A%20table?layout=grid",
        "lifelog://component/table",
        "lifelog://open/answer%20block%3A%20table",
    ] {
        #expect(ComponentLink(url: try #require(URL(string: bad)), isDebugBuild: true) == nil)
    }
}
