import Foundation

/// What another app put in the share sheet or the Services menu, reduced to
/// what one chat message can carry. The same rules as Squad for iPhone
/// (squad-mobile ADR-0036), plus files: a file on this Mac is sent as its
/// path, which a member on this Mac can open.
public struct SharedContent: Equatable, Sendable {
    public let url: URL?
    public let text: String?
    public let files: [URL]

    /// At most this many files go in one message.
    public static let fileLimit = 10

    /// The first web link, the first text and the files. A page shared from
    /// Safari often comes with its title or the link again as text; that text
    /// is kept only when it says something the link doesn't.
    public init(urls: [URL], texts: [String], files: [URL] = []) {
        let web = urls.first { Self.isWeb($0) }
        let cleaned = texts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        let text = cleaned.first { candidate in web.map { candidate != $0.absoluteString } ?? true }
        var seen = Set<String>()
        self.files = (files + urls.filter(\.isFileURL)).filter { $0.isFileURL && seen.insert($0.standardizedFileURL.path).inserted }
            .prefix(Self.fileLimit).map { $0.standardizedFileURL }
        // Text that is only a link (Notes, Messages) is sent as that link.
        if web == nil, let text, let link = Self.link(in: text) {
            url = link; self.text = nil
        } else {
            url = web; self.text = text
        }
    }

    public var isEmpty: Bool { url == nil && text == nil && files.isEmpty }

    static func isWeb(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased() ?? "") && url.host?.isEmpty == false
    }

    private static func link(in text: String) -> URL? {
        guard !text.contains(where: \.isWhitespace), let url = URL(string: text), isWeb(url) else { return nil }
        return url
    }
}

public enum ShareMessage {
    /// The bridge's limit for one message (POST /api/share, the phone host's `message`).
    public static let limit = 20_000

    /// The note, then what was shared: the text, the link, then the files one
    /// per line, each part its own paragraph, as if pasted into the chat.
    public static func text(note: String, content: SharedContent) -> String {
        let files = content.files.map(\.path).joined(separator: "\n")
        let parts = [note.trimmingCharacters(in: .whitespacesAndNewlines), content.text ?? "", content.url?.absoluteString ?? "", files]
        return parts.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// Whether this can be sent as one message.
    public static func fits(_ text: String) -> Bool { !text.isEmpty && text.count <= limit }
}
