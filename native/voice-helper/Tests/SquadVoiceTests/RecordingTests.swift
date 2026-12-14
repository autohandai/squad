import AVFoundation
import XCTest
@testable import squad_voice

final class RecordingTests: XCTestCase {
    func testMeterAndFinalizedAudio() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-test-\(UUID().uuidString).caf")
        defer { try? FileManager.default.removeItem(at: url) }
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1))
        let writer = try Recording(url: url, format: format)
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024))
        buffer.frameLength = buffer.frameCapacity
        let samples = try XCTUnwrap(buffer.floatChannelData?[0])
        for level: Float in [0, 0.01, 1] {
            for i in 0..<Int(buffer.frameLength) { samples[i] = level }
            writer.append(buffer)
            let expected: Float = level == 0 ? 0 : level == 1 ? 1 : 20 / 54
            XCTAssertEqual(writer.takeLevel(), expected, accuracy: 0.001)
            XCTAssertEqual(writer.takeLevel(), 0)
        }
        XCTAssertNil(writer.finish())
        writer.append(buffer)
        XCTAssertEqual(writer.takeLevel(), 0, "A late tap is ignored")
        let recorded = try AVAudioFile(forReading: url)
        XCTAssertEqual(recorded.length, 3 * AVAudioFramePosition(buffer.frameLength))
        try recorded.read(into: buffer)
        XCTAssertEqual(samples[0], 0)
        try recorded.read(into: buffer)
        XCTAssertEqual(samples[0], 0.01, accuracy: 0.001)
    }
}
