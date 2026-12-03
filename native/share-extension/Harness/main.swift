import AppKit

// Squad Share harness (ADR-0323): a local proof tool, never shipped. It is
// the containing app of a development build of Squad Share.appex and shares
// what it is given through NSSharingService, exactly as Safari's or Finder's
// Share menu does:
//
//   "Squad Share Dev.app/Contents/MacOS/Squad Share Dev" --list
//   "Squad Share Dev.app/Contents/MacOS/Squad Share Dev" --url https://example.com --text "Title"
//   "Squad Share Dev.app/Contents/MacOS/Squad Share Dev" --file /path/to/file
//
// It prints the share services macOS offers for the items, performs the one
// titled "Squad", and exits 0 when the extension completes the share, 1 when
// it was cancelled or failed.

@MainActor
final class Harness: NSObject, NSApplicationDelegate, NSSharingServiceDelegate {
    var window: NSWindow!
    let items: [Any]
    let listOnly: Bool
    var windowless = false

    init(arguments: [String]) {
        var items: [Any] = [], index = 1, listOnly = false
        while index < arguments.count {
            let flag = arguments[index], value = index + 1 < arguments.count ? arguments[index + 1] : ""
            switch flag {
            case "--url": if let url = URL(string: value) { items.append(url as NSURL) }; index += 2
            case "--text": items.append(value as NSString); index += 2
            case "--file": items.append(URL(fileURLWithPath: value) as NSURL); index += 2
            case "--list": listOnly = true; index += 1
            case "--windowless": index += 1
            default: index += 1
            }
        }
        self.items = items; self.listOnly = listOnly
        windowless = arguments.contains("--windowless")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 420), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Share harness"
        let label = NSTextField(labelWithString: items.map { "\($0)" }.joined(separator: "\n"))
        label.frame = NSRect(x: 20, y: 20, width: 520, height: 380)
        window.contentView?.addSubview(label)
        window.center()
        // --windowless: share the way a Services handler does, with no window of its own.
        if !windowless { window.makeKeyAndOrderFront(nil) }
        NSApp.activate(ignoringOtherApps: true)

        let services = NSSharingService.sharingServices(forItems: items)
        print("services: \(services.map(\.title).joined(separator: ", "))")
        guard !listOnly else { exit(services.contains { $0.title == "Squad" } ? 0 : 1) }
        guard let squad = services.first(where: { $0.title == "Squad" }) else {
            print("Squad is not offered for these items."); exit(1)
        }
        squad.delegate = self
        squad.perform(withItems: items)
    }

    nonisolated func sharingService(_ sharingService: NSSharingService, didShareItems items: [Any]) {
        print("shared"); fflush(stdout); exit(0)
    }

    nonisolated func sharingService(_ sharingService: NSSharingService, didFailToShareItems items: [Any], error: any Error) {
        print("not shared: \(error.localizedDescription)"); fflush(stdout); exit(1)
    }

    nonisolated func sharingService(_ sharingService: NSSharingService, sourceWindowForShareItems items: [Any], sharingContentScope: UnsafeMutablePointer<NSSharingService.SharingContentScope>) -> NSWindow? {
        MainActor.assumeIsolated { windowless ? nil : window }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let harness = Harness(arguments: CommandLine.arguments)
app.delegate = harness
app.run()
