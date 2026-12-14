# ADR-0341 Tie the waveform and draft to the active recording

Accepted 2026-12-14. Extends ADR-0260.

## Context

The composer’s listening label gave no indication of microphone input.
There was a single recording shared by the desktop, browser and Quick
Chat. A late response could arrive after cancellation. The recording tap
ignored write errors and its audio file could still be held when recognition
opened it. We did not reproduce a live microphone failure on the user’s Mac.

## Decision

Measure RMS in the same AVAudioEngine tap that writes the recording. Emit
normalized peak levels off the audio thread and close the writer before
transcription. The helper retains the audio locally. The bridge buffers the
latest 100 levels, sampled every 50 ms, and the active composer reads them
about every 125 ms. A per-recording random key ties reads, stop and cancel
to that composer. Cancel an abandoned keyed recording after 30 seconds
without a meter read. Keep older unkeyed clients working.

Show elapsed time, actual levels and distinct Cancel and Stop actions.
Protect typed text, ignore late results and leave sending to the person.
Where the browser handles recognition, use a local audio analyser if
available and stop its tracks when leaving the recording state.

## Evidence and consequences

`swift test -c release --package-path native/voice-helper` feeds silence,
quiet and loud buffers into the writer and checks levels, frame count and
readback while the writer object still exists. The release helper
transcribed a generated spoken sentence with the local Parakeet model.
`check:dictation` covers bounded samples, wrong owners and lost windows.
`check:voice` exercises a late result after cancellation. The browser
test uses a stand-in helper to check the waveform, timer, cancellation and
append to a draft.

Polling costs local requests only while recording. A suspended window can
lose an unfinished recording. The key separates simultaneous composers
within the existing ownership context and does not replace account checks.
Browser permission restrictions can leave the timer working without bars.
These tests leave the microphone and system consent dialogs untouched.
