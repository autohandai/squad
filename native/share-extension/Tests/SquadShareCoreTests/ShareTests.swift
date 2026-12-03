import Foundation
import Testing
@testable import SquadShareCore

@Suite struct SharedContentTests {
    @Test func safariTitleThatRepeatsTheLinkIsDropped() {
        let link = URL(string: "https://example.com/a")!
        let content = SharedContent(urls: [link], texts: ["https://example.com/a", "  "])
        #expect(content.url == link)
        #expect(content.text == nil)
    }

    @Test func textThatIsOnlyALinkIsSentAsTheLink() {
        let content = SharedContent(urls: [], texts: ["https://example.com/b"])
        #expect(content.url == URL(string: "https://example.com/b"))
        #expect(content.text == nil)
    }

    @Test func filesBecomePathsAndAreCapped() {
        let files = (0..<12).map { URL(fileURLWithPath: "/tmp/f\($0).txt") }
        let content = SharedContent(urls: [files[0]], texts: [], files: files)
        #expect(content.files.count == SharedContent.fileLimit)
        #expect(content.files.first?.path == "/tmp/f0.txt", "a file URL given twice is listed once")
        #expect(content.url == nil)
    }

    @Test func theMessageIsNoteTextLinkThenFiles() {
        let content = SharedContent(urls: [URL(string: "https://example.com/spec")!], texts: ["Spec draft"], files: [URL(fileURLWithPath: "/Users/me/notes.md")])
        #expect(ShareMessage.text(note: " Read before the review ", content: content)
            == "Read before the review\n\nSpec draft\n\nhttps://example.com/spec\n\n/Users/me/notes.md")
        #expect(ShareMessage.text(note: "", content: SharedContent(urls: [], texts: ["hello"])) == "hello")
    }

    @Test func nothingUsableIsEmpty() {
        #expect(SharedContent(urls: [URL(string: "ftp://example.com")!], texts: [" "]).isEmpty)
        #expect(ShareMessage.fits("") == false)
        #expect(ShareMessage.fits(String(repeating: "x", count: ShareMessage.limit)))
        #expect(ShareMessage.fits(String(repeating: "x", count: ShareMessage.limit + 1)) == false)
    }
}

@Suite struct BridgeLocatorTests {
    @Test func theRecordSquadWritesNamesThePort() {
        let record = Data(#"{"pid":1,"host":"127.0.0.1","port":19931,"url":"http://127.0.0.1:19931"}"#.utf8)
        #expect(BridgeLocator.origin(override: nil, record: record) == URL(string: "http://127.0.0.1:19931"))
        let portOnly = Data(#"{"host":"localhost","port":20001}"#.utf8)
        #expect(BridgeLocator.origin(override: nil, record: portOnly) == URL(string: "http://127.0.0.1:20001"))
    }

    @Test func onlyLoopbackIsEverUsed() {
        let remote = Data(#"{"host":"10.0.0.5","port":19821,"url":"http://10.0.0.5:19821"}"#.utf8)
        #expect(BridgeLocator.origin(override: nil, record: remote) == BridgeLocator.defaultOrigin)
        #expect(BridgeLocator.origin(override: "https://evil.example:19821", record: nil) == BridgeLocator.defaultOrigin)
        #expect(BridgeLocator.origin(override: "http://user@127.0.0.1:1", record: nil) == BridgeLocator.defaultOrigin)
        #expect(BridgeLocator.origin(override: nil, record: Data("not json".utf8)) == BridgeLocator.defaultOrigin)
    }

    @Test func aDevelopmentBuildCanNameItsOwnBridge() {
        let record = Data(#"{"port":19821}"#.utf8)
        #expect(BridgeLocator.origin(override: "http://localhost:19961", record: record) == URL(string: "http://127.0.0.1:19961"))
    }
}

@Suite struct ShareTargetTests {
    @Test func facesComeFromTheBridgeOrInline() throws {
        let origin = URL(string: "http://127.0.0.1:19821")!
        let bird = try JSONDecoder().decode(ShareTarget.self, from: Data(#"{"kind":"member","id":"eva","name":"Eva Li","detail":"QA","avatar":"/avatars/birds/kiwi.webp"}"#.utf8))
        #expect(bird.face(origin: origin) == .remote(URL(string: "http://127.0.0.1:19821/avatars/birds/kiwi.webp")!))
        #expect(bird.initials == "EL")
        let picture = ShareTarget(kind: .member, targetID: "x", name: "X", avatar: "data:image/png;base64,AAEC")
        #expect(picture.face(origin: origin) == .inline(Data([0, 1, 2])))
        #expect(ShareTarget(kind: .member, targetID: "y", name: "Y", avatar: "https://elsewhere/x.png").face(origin: origin) == nil)
        let group = try JSONDecoder().decode(ShareTarget.self, from: Data(#"{"kind":"group","id":"g","name":"Launch","detail":"2 members","activityAt":null}"#.utf8))
        #expect(group.id == "group:g" && group.remote == false)
    }
}

// MARK: The client against a scripted bridge

final class ScriptedBridge: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [String: [(Int, String)]] = [:]
    private(set) var requests: [URLRequest] = []
    var refuseConnections = false

    func answer(_ path: String, _ status: Int = 200, _ body: String) {
        lock.withLock { answers[path, default: []].append((status, body)) }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        try lock.withLock {
            requests.append(request)
            if refuseConnections { throw URLError(.cannotConnectToHost) }
            let path = request.url!.path
            var queue = answers[path] ?? []
            let (status, body) = queue.count > 1 ? queue.removeFirst() : (queue.first ?? (404, #"{"success":false,"error":"no route"}"#))
            answers[path] = queue
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
    }

    var sent: [[String: String]] {
        lock.withLock { requests.filter { $0.url?.path == "/api/share" }.compactMap { $0.httpBody.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } } }
    }
}

let readyContext = #"{"success":true,"data":{"state":"ready","generation":"gen-1","canWrite":true}}"#
let twoTargets = #"{"success":true,"data":{"computerName":"Mac","targets":[{"kind":"member","id":"eva","name":"Eva","detail":"QA"},{"kind":"group","id":"g1","name":"Launch crew","detail":"2 members"}]}}"#

@MainActor @Suite struct ShareComposerTests {
    func composer(_ bridge: ScriptedBridge, ids: [UUID] = [UUID(), UUID(), UUID()]) -> ShareComposer {
        let box = IDs(ids)
        return ShareComposer(client: ShareClient(origin: BridgeLocator.defaultOrigin, transport: bridge), makeID: { box.next() })
    }

    @Test func listsAndSendsWithTheContextGeneration() async {
        let bridge = ScriptedBridge()
        bridge.answer("/api/ownership/context", 200, readyContext)
        bridge.answer("/api/share/targets", 200, twoTargets)
        bridge.answer("/api/share", 200, #"{"success":true,"data":{"messageId":"q1","status":"queued"}}"#)
        let model = composer(bridge)
        await model.load()
        #expect(model.targets.map(\.name) == ["Eva", "Launch crew"])
        #expect(model.selection == nil, "two chats: the person chooses")
        model.content = SharedContent(urls: [URL(string: "https://example.com")!], texts: [])
        model.note = "Look"
        #expect(model.canSend == false)
        model.selection = "member:eva"
        #expect(await model.send())
        #expect(model.phase == .sent)
        #expect(bridge.sent.first?["text"] == "Look\n\nhttps://example.com")
        #expect(bridge.sent.first?["kind"] == "member" && bridge.sent.first?["id"] == "eva")
        let share = bridge.requests.first { $0.url?.path == "/api/share" }
        #expect(share?.value(forHTTPHeaderField: "x-squad-context") == "gen-1")
        #expect(share?.value(forHTTPHeaderField: "authorization") == nil, "no account token")
    }

    @Test func aRetryOfTheSameMessageReusesItsRequestID() async {
        let bridge = ScriptedBridge()
        bridge.answer("/api/ownership/context", 200, readyContext)
        bridge.answer("/api/share/targets", 200, twoTargets)
        bridge.answer("/api/share", 422, #"{"success":false,"error":"Choose this member’s workspace in Squad on your computer first."}"#)
        bridge.answer("/api/share", 200, #"{"success":true,"data":{"messageId":"q1"}}"#)
        let model = composer(bridge)
        await model.load()
        model.content = SharedContent(urls: [], texts: ["hello"])
        model.selection = "member:eva"
        #expect(await model.send() == false)
        #expect(model.phase == .failed(.refused("Choose this member’s workspace in Squad on your computer first.")))
        #expect(model.canSend, "Try again stays available")
        #expect(await model.send())
        let ids = bridge.sent.map { $0["requestId"] }
        #expect(ids.count == 2 && ids[0] == ids[1])
    }

    @Test func otherTextIsANewMessage() async {
        let bridge = ScriptedBridge()
        bridge.answer("/api/ownership/context", 200, readyContext)
        bridge.answer("/api/share/targets", 200, twoTargets)
        bridge.answer("/api/share", 500, #"{"success":false,"error":"busy"}"#)
        let model = composer(bridge)
        await model.load()
        model.content = SharedContent(urls: [], texts: ["hello"])
        model.selection = "group:g1"
        await model.send()
        model.note = "edited"
        await model.send()
        let ids = bridge.sent.map { $0["requestId"] }
        #expect(ids.count == 2 && ids[0] != ids[1])
        #expect(bridge.sent.first?["kind"] == "group")
    }

    @Test func squadClosedOrSignedOutSaysSo() async {
        let closed = ScriptedBridge(); closed.refuseConnections = true
        let model = composer(closed)
        await model.load()
        #expect(model.unavailable == .notRunning)
        #expect(model.unavailable?.message == "Squad isn't open on this Mac. Open Squad, then try again.")
        #expect(model.unavailable?.opensSquad == true)

        let signedOut = ScriptedBridge()
        signedOut.answer("/api/ownership/context", 200, #"{"success":true,"data":{"state":"signed_out","generation":"g"}}"#)
        let other = composer(signedOut)
        await other.load()
        #expect(other.unavailable == .signedOut)
        #expect(signedOut.requests.contains { $0.url?.path == "/api/share/targets" } == false, "nothing is asked before sign-in")

        let brokerSignIn = ScriptedBridge()
        brokerSignIn.answer("/api/ownership/context", 200, readyContext)
        brokerSignIn.answer("/api/share/targets", 401, #"{"success":false,"error":"Sign in and select an authorized Squad."}"#)
        let third = composer(brokerSignIn)
        await third.load()
        #expect(third.unavailable == .signedOut)
    }

    @Test func oneChatIsChosenAndRemoteMembersCannotBeSentTo() async {
        let bridge = ScriptedBridge()
        bridge.answer("/api/ownership/context", 200, readyContext)
        bridge.answer("/api/share/targets", 200, #"{"success":true,"data":{"targets":[{"kind":"member","id":"far","name":"Far","remote":true},{"kind":"member","id":"eva","name":"Eva"}]}}"#)
        let model = composer(bridge)
        await model.load()
        #expect(model.selection == "member:eva")
        model.content = SharedContent(urls: [], texts: ["hi"])
        model.selection = "member:far"
        #expect(model.canSend == false)
    }

    @Test func tooLongCannotBeSent() async {
        let bridge = ScriptedBridge()
        bridge.answer("/api/ownership/context", 200, readyContext)
        bridge.answer("/api/share/targets", 200, twoTargets)
        let model = composer(bridge)
        await model.load()
        model.selection = "member:eva"
        model.content = SharedContent(urls: [], texts: [String(repeating: "x", count: ShareMessage.limit)])
        #expect(model.canSend)
        model.note = "x"
        #expect(model.tooLong && model.canSend == false)
    }
}

final class IDs: @unchecked Sendable {
    private let lock = NSLock()
    private var ids: [UUID]
    init(_ ids: [UUID]) { self.ids = ids }
    func next() -> UUID { lock.withLock { ids.isEmpty ? UUID() : ids.removeFirst() } }
}
