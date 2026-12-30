import LifeReadState
import Testing

@Test func privacyActivityNeedsANewAnswerAfterLeavingTheScene() {
    var read = PrivacyActivityRead()
    let first = read.begin()
    read.finish(first, client: "a", current: "a", succeeded: true)
    #expect(read.refreshedClient == "a")
    read.invalidate()
    #expect(read.refreshedClient == nil)

    let resumed = read.begin()
    read.finish(first, client: "a", current: "a", succeeded: true)
    #expect(read.refreshedClient == nil)
    read.finish(resumed, client: "a", current: "a", succeeded: false)
    #expect(read.refreshedClient == nil)
    read.reconnect()
    #expect(read.attempt != resumed)
    let recovering = read.begin()
    read.reconnect()
    #expect(read.attempt == recovering)
    read.finish(recovering, client: "a", current: "b", succeeded: true)
    #expect(read.refreshedClient == nil)
    read.invalidate()
    let retry = read.begin()
    read.finish(retry, client: "b", current: "b", succeeded: true)
    read.reconnect()
    #expect(read.refreshedClient == "b")
}
