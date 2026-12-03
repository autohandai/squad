import AppKit
import SquadShareCore
import SwiftUI
import UniformTypeIdentifiers

/// The share extension's principal class (`NSExtensionPrincipalClass`):
/// reads what was shared, finds the bridge and hosts the compose view
/// (ADR-0323). It stores nothing and holds no account token.
@objc(ShareViewController)
final class ShareViewController: NSViewController {
    private var composer: ShareComposer?

    override var nibName: NSNib.Name? { nil }

    override func loadView() {
        let composer = ShareComposer(client: ShareClient(origin: Self.bridgeOrigin()))
        self.composer = composer
        let root = ShareComposeView(model: composer, faces: FaceLoader(origin: composer.client.origin),
                                    finish: { [weak self] sent in self?.finish(sent: sent) },
                                    openSquad: { Self.openSquad() })
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(x: 0, y: 0, width: 420, height: 480)
        view = host
        preferredContentSize = NSSize(width: 420, height: 480)
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        Task { @MainActor in
            composer.content = await SharedItems.read(items)
            await composer.load()
            await Self.autoSend(composer)
        }
    }

    /// Development builds only (scripts/share-extension-dev.mjs --auto-send):
    /// choose a chat, type a note and press Send after a pause, so the whole
    /// path can be proven without someone at the keyboard. Ignored unless the
    /// build also names its own bridge, which a release build never does.
    private static func autoSend(_ composer: ShareComposer) async {
        guard Bundle.main.object(forInfoDictionaryKey: "SquadBridgeURL") is String,
              let auto = Bundle.main.object(forInfoDictionaryKey: "SquadAutoSend") as? [String: String],
              let target = auto["target"] else { return }
        try? await Task.sleep(for: .seconds(2))
        composer.selection = target
        composer.note = auto["note"] ?? ""
        try? await Task.sleep(for: .seconds(2))
        await composer.send()
    }

    private func finish(sent: Bool) {
        if sent { extensionContext?.completeRequest(returningItems: nil) }
        else { extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError)) }
    }

    /// The record Squad writes on start, read from the person's real home:
    /// in the sandbox `NSHomeDirectory()` is the extension's container.
    static func bridgeOrigin() -> URL {
        let override = Bundle.main.object(forInfoDictionaryKey: "SquadBridgeURL") as? String
        var home = NSHomeDirectory()
        if let entry = getpwuid(getuid()), let dir = entry.pointee.pw_dir { home = String(cString: dir) }
        let record = FileManager.default.contents(atPath: (home as NSString).appendingPathComponent(BridgeLocator.recordPath))
        return BridgeLocator.origin(override: override, record: record)
    }

    /// Opens the app this extension came in: …/Autohand Squad.app/Contents/PlugIns/Squad Share.appex.
    static func openSquad() {
        let app = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        guard app.pathExtension == "app" else { return }
        NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration()) { _, _ in }
    }
}

/// What the share sheet or Services handed over, as plain values.
@MainActor
enum SharedItems {
    static func read(_ items: [NSExtensionItem]) async -> SharedContent {
        var urls: [URL] = [], texts: [String] = [], files: [URL] = []
        for item in items {
            if let text = item.attributedContentText?.string, !text.isEmpty { texts.append(text) }
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                    if let url = await url(provider, UTType.fileURL.identifier) { files.append(url) }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if let url = await url(provider, UTType.url.identifier) { url.isFileURL ? files.append(url) : urls.append(url) }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    if let text = await text(provider) { texts.append(text) }
                }
            }
        }
        return SharedContent(urls: urls, texts: texts, files: files)
    }

    private static func url(_ provider: NSItemProvider, _ type: String) async -> URL? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: type, options: nil) { @Sendable item, _ in
                let value: URL? = switch item {
                case let url as URL: url
                case let url as NSURL: url as URL
                case let data as Data: URL(dataRepresentation: data, relativeTo: nil)
                case let string as String: URL(string: string)
                default: nil
                }
                continuation.resume(returning: value)
            }
        }
    }

    private static func text(_ provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { @Sendable item, _ in
                let value: String? = switch item {
                case let string as String: string
                case let string as NSAttributedString: string.string
                case let data as Data: String(data: data, encoding: .utf8)
                default: nil
                }
                continuation.resume(returning: value)
            }
        }
    }
}
