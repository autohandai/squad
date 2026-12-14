import Accelerate
import AVFoundation
import Foundation

// Write audio and measure its RMS in the same tap. The UI gets only a
// normalised level, sampled off the audio thread. Releasing the writer
// finalises the CAF header before the recogniser opens it.
final class Recording: @unchecked Sendable {
    private let lock = NSLock()
    private var file: AVAudioFile?
    private var peak: Float = 0
    private var failure: Error?

    init(url: URL, format: AVAudioFormat) throws {
        file = try AVAudioFile(forWriting: url, settings: format.settings)
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard let file, failure == nil, buffer.frameLength > 0 else { return }
        do { try file.write(from: buffer) } catch { failure = error }
        if let samples = buffer.floatChannelData?[0] {
            var rms: Float = 0
            vDSP_rmsqv(samples, vDSP_Stride(buffer.stride), &rms, vDSP_Length(buffer.frameLength))
            // Map -60 to -6 dBFS to the height of a bar.
            peak = max(peak, min(1, (20 * log10(max(rms, 0.001)) + 60) / 54))
        }
    }

    func takeLevel() -> Float {
        lock.lock()
        defer { lock.unlock() }
        let value = peak
        peak = 0
        return value
    }

    func finish() -> Error? {
        lock.lock()
        defer { lock.unlock() }
        file = nil
        return failure
    }
}
