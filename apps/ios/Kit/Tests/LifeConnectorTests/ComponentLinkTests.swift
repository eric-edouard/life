@testable import LifeWire
import Foundation
import Testing

@Test func aComponentLinkOpensOnlyInADebugBuildAndOnlyWhole() throws {
    let props = #"{"answers":["Yes","No"]}"#.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    let url = try #require(
        URL(string: "life://component/answer%20block%3A%20question?state=unfolded&props=\(props)"))
    let link = try #require(ComponentLink(url: url, isDebugBuild: true))
    #expect(link.list == "answer block" && link.kind == "question")
    #expect(link.state == "unfolded")
    #expect(link.props == Data(#"{"answers":["Yes","No"]}"#.utf8))
    #expect(ComponentLink(url: url, isDebugBuild: false) == nil)
    for bad in [
        "life://component/answer%20block%3A%20question?props=%7Bnot",
        "life://component/question",
        "life://open/answer%20block%3A%20question",
    ] {
        #expect(ComponentLink(url: try #require(URL(string: bad)), isDebugBuild: true) == nil)
    }
}
