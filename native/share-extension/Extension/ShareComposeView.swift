import AppKit
import SquadShareCore
import SwiftUI

/// Send to Squad: what is shared, a note, who receives it, and Cancel /
/// Send at the bottom trailing edge as a macOS sheet has them. A problem is
/// one sentence with the icon carrying the colour (ADR-0323).
struct ShareComposeView: View {
    @ObservedObject var model: ShareComposer
    @StateObject var faces: FaceLoader
    let finish: (Bool) -> Void
    let openSquad: () -> Void
    @FocusState private var noteFocused: Bool
    @State private var waitingForSquad = false

    init(model: ShareComposer, faces: FaceLoader, finish: @escaping (Bool) -> Void, openSquad: @escaping () -> Void) {
        self.model = model; _faces = StateObject(wrappedValue: faces); self.finish = finish; self.openSquad = openSquad
    }

    var body: some View {
        VStack(spacing: 0) {
            Text("Send to Squad").font(.headline).padding(.top, 14).padding(.bottom, 6)
            if let failure = model.unavailable {
                unavailable(failure)
            } else if model.phase == .loading && model.targets.isEmpty {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                form
            }
            Divider()
            buttons.padding(12)
        }
        .frame(width: 420, height: 480)
        .onChange(of: model.phase) { phase in
            if phase == .sent { Task { try? await Task.sleep(for: .milliseconds(500)); finish(true) } }
        }
        .task(id: model.targets) { faces.load(model.targets) }
    }

    private var form: some View {
        Form {
            if case .failed(let failure) = model.phase {
                Section { problem(failure.message, icon: "exclamationmark.triangle.fill") }
            }
            Section("Sharing") { preview }
            Section {
                TextField("Note", text: $model.note, prompt: Text("Add a note"), axis: .vertical)
                    .labelsHidden()
                    .lineLimit(1...5)
                    .focused($noteFocused)
                    .accessibilityIdentifier("share-note")
                if model.tooLong { Text("This is too long for one message.").font(.footnote).foregroundStyle(.secondary) }
            }
            Section("To") {
                ForEach(model.targets) { target in row(target) }
            }
        }
        .formStyle(.grouped)
        .disabled(model.phase == .sending || model.phase == .sent)
    }

    @ViewBuilder private var preview: some View {
        if let content = model.content, !content.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                if let text = content.text { Text(text).lineLimit(3) }
                if let url = content.url {
                    Label { Text(url.absoluteString).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle) }
                        icon: { Image(systemName: "link").foregroundStyle(.secondary) }
                }
                ForEach(content.files, id: \.self) { file in
                    Label { Text(file.lastPathComponent).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle) }
                        icon: { Image(systemName: "doc").foregroundStyle(.secondary) }
                        .help(file.path)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("share-preview")
        } else if model.content == nil {
            ProgressView().controlSize(.small)
        } else {
            Text("Squad can send a link, some text or files. This item can't be sent.").foregroundStyle(.secondary)
        }
    }

    private func row(_ target: ShareTarget) -> some View {
        Button { model.selection = target.id } label: {
            HStack(spacing: 10) {
                ShareFace(target: target, image: faces.images[target.id])
                VStack(alignment: .leading, spacing: 1) {
                    Text(target.name)
                    let detail = target.remote ? "Runs on another computer" : target.detail
                    if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
                }
                Spacer(minLength: 8)
                if model.selection == target.id {
                    Image(systemName: "checkmark").foregroundStyle(Color.accentColor).fontWeight(.semibold)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(target.remote)
        .accessibilityAddTraits(model.selection == target.id ? [.isSelected] : [])
        .accessibilityIdentifier("share-target-\(target.name)")
    }

    private func unavailable(_ failure: ShareFailure) -> some View {
        VStack(spacing: 12) {
            Spacer()
            problem(failure.message, icon: failure == .notRunning ? "desktopcomputer.trianglebadge.exclamationmark" : "exclamationmark.triangle.fill")
            if failure.opensSquad {
                Button(waitingForSquad ? "Waiting for Squad…" : "Open Squad") { open() }
                    .disabled(waitingForSquad)
                    .accessibilityIdentifier("share-open-squad")
            } else {
                Button("Try again") { Task { await model.load() } }
            }
            Spacer()
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var buttons: some View {
        HStack {
            Spacer()
            Button("Cancel") { finish(false) }
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier("share-cancel")
            switch model.phase {
            case .sending:
                ProgressView().controlSize(.small).frame(width: 64).accessibilityLabel("Sending")
            case .sent:
                Label("Sent", systemImage: "checkmark").frame(minWidth: 64).accessibilityIdentifier("share-sent")
            default:
                Button(sendTitle) { noteFocused = false; Task { await model.send() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!model.canSend)
                    .accessibilityIdentifier("share-send")
            }
        }
    }

    private var sendTitle: String {
        if case .failed = model.phase, !model.targets.isEmpty { return "Try again" }
        return "Send"
    }

    /// Opens Squad and lists the chats once it answers (about 30 s at most).
    private func open() {
        openSquad()
        waitingForSquad = true
        Task {
            for _ in 0..<20 {
                try? await Task.sleep(for: .milliseconds(1500))
                await model.load()
                if model.unavailable == nil { break }
            }
            waitingForSquad = false
        }
    }

    private func problem(_ text: String, icon: String) -> some View {
        Label { Text(text) } icon: { Image(systemName: icon).foregroundStyle(.orange) }
            .accessibilityIdentifier("share-problem")
    }
}

/// A member's bird or picture from Squad; a group is a quiet symbol; a
/// member without a usable picture gets the neutral profile icon, never an
/// initial (DESIGN.md).
private struct ShareFace: View {
    let target: ShareTarget
    let image: NSImage?

    var body: some View {
        Group {
            if let image {
                Image(nsImage: image).resizable().scaledToFill()
            } else {
                Image(systemName: target.kind == .group ? "person.2.fill" : "person.crop.circle.fill")
                    .resizable().scaledToFit().padding(target.kind == .group ? 7 : 0)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(width: 30, height: 30)
        .background(Color(nsColor: .quaternaryLabelColor).opacity(0.4))
        .clipShape(Circle())
        .accessibilityHidden(true)
    }
}

/// Faces read once per sheet from the bridge (birds) or inline (pictures).
@MainActor
final class FaceLoader: ObservableObject {
    @Published private(set) var images: [String: NSImage] = [:]
    private let origin: URL
    private var started = Set<String>()

    init(origin: URL) { self.origin = origin }

    func load(_ targets: [ShareTarget]) {
        for target in targets where started.insert(target.id).inserted {
            switch target.face(origin: origin) {
            case .inline(let data): images[target.id] = NSImage(data: data)
            case .remote(let url):
                Task {
                    guard let (data, _) = try? await URLSession.shared.data(from: url), let image = NSImage(data: data) else { return }
                    images[target.id] = image
                }
            case nil: break
            }
        }
    }
}
