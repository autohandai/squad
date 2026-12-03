import Combine
import Foundation

/// The compose sheet's state: who can be chosen, what was shared, the note
/// and the send. Nothing is kept between shares and nothing is queued: a
/// share that can't reach Squad says so and stays open to try again, as the
/// iPhone extension does (squad-mobile ADR-0036).
@MainActor
public final class ShareComposer: ObservableObject {
    public enum Phase: Equatable, Sendable { case loading, composing, sending, sent, failed(ShareFailure) }

    @Published public private(set) var phase: Phase = .loading
    @Published public private(set) var targets: [ShareTarget] = []
    @Published public var content: SharedContent?
    @Published public var note = ""
    @Published public var selection: ShareTarget.ID? {
        didSet { if case .failed(let failure) = phase, !failure.opensSquad { phase = .composing } }
    }

    public let client: ShareClient
    /// One request id per message: a retry of the same text to the same chat
    /// reuses it, so a send that reached Squad before its answer was lost is
    /// not posted twice; other text or another chat is a new message.
    private var receipt: (key: String, id: UUID)?
    private let makeID: @Sendable () -> UUID

    public init(client: ShareClient, makeID: @escaping @Sendable () -> UUID = UUID.init) {
        self.client = client; self.makeID = makeID
    }

    public var selected: ShareTarget? { targets.first { $0.id == selection } }
    public var message: String { content.map { ShareMessage.text(note: note, content: $0) } ?? "" }
    public var tooLong: Bool { message.count > ShareMessage.limit }
    public var canSend: Bool {
        guard let selected, !selected.remote, content?.isEmpty == false, ShareMessage.fits(message) else { return false }
        switch phase { case .composing, .failed: return true; default: return false }
    }
    /// Whether nothing can be listed: Squad closed, signed out, or refused.
    public var unavailable: ShareFailure? {
        if case .failed(let failure) = phase, targets.isEmpty { return failure }
        return nil
    }

    /// Lists the chats. Called when the sheet opens and after Squad was opened.
    public func load() async {
        phase = .loading
        do {
            let listed = try await client.targets()
            targets = listed
            if let selection, !listed.contains(where: { $0.id == selection }) { self.selection = nil }
            if selection == nil, listed.filter({ !$0.remote }).count == 1 { selection = listed.first { !$0.remote }?.id }
            phase = listed.isEmpty ? .failed(.refused("Add a member in Squad first, then share again.")) : .composing
        } catch {
            phase = .failed(error)
        }
    }

    /// Sends once; returns whether it was delivered.
    @discardableResult
    public func send() async -> Bool {
        guard canSend, let target = selected else { return false }
        let text = message
        let key = "\(target.id)\n\(text)"
        if receipt?.key != key { receipt = (key, makeID()) }
        phase = .sending
        do {
            _ = try await client.send(text, to: target, requestID: receipt!.id)
            phase = .sent
            return true
        } catch {
            phase = .failed(error)
            return false
        }
    }
}
