import { useEffect, useRef, useState } from "react";
import { Mic, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DESKTOP_DICTATION_HINT, composeDictation, createDictation, dictationSupport, recognitionClass } from "@/lib/voice-input";
import { appendSpoken, cancelVoice, prepareVoice, startVoice, stopVoice, voiceLevels, voiceStatus } from "@/lib/autohand-voice";

// Use only the meter for the active recording. Browser recognition has no
// level feed of its own, so sample its microphone locally while it listens.
function RecordingMeter({ owner, onLost }) {
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState([]);
  useEffect(() => {
    const started = performance.now();
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 250);
    let disposed = false, poll, audio, stream;
    async function sample() {
      try {
        const data = await voiceLevels(owner);
        if (!disposed) setLevels(data.levels);
      } catch (error) {
        if (error.status === 409 && !disposed) { onLost(error.message); return; }
        if (error.status === 404) return; // Older bridges have no meter.
      }
      if (!disposed) poll = setTimeout(sample, 125);
    }
    async function browserMeter() {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) return;
      audio = new AudioContext();
      await audio.resume();
      if (disposed) return;
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (disposed) { stream.getTracks().forEach(track => track.stop()); return; }
      const analyser = audio.createAnalyser();
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      function read() {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
        const level = Math.min(1, (20 * Math.log10(Math.max(rms, 0.001)) + 60) / 54);
        setLevels(previous => [...previous.slice(-99), level]);
        poll = setTimeout(read, 50);
      }
      read();
    }
    if (owner) void sample();
    else void browserMeter().catch(() => {}); // Dictation can work without an analyser.
    return () => {
      disposed = true;
      clearInterval(timer);
      clearTimeout(poll);
      stream?.getTracks().forEach(track => track.stop());
      void audio?.close().catch(() => {});
    };
  }, [owner, onLost]);
  return <>
    <span aria-hidden="true" data-testid="voice-waveform" className="flex h-7 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_10%)]">
      <span className="min-w-0 flex-1 border-t border-dashed border-muted-foreground/50" />
      {levels.map((level, index) => <span key={index} className="w-[2px] shrink-0 rounded-full bg-foreground" style={{ height: 3 + Math.round(level * 23) }} />)}
    </span>
    <time className="text-xs tabular-nums text-muted-foreground">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</time>
  </>;
}

// A recording belongs to one draft. Leaving it or cancelling invalidates
// late download, start and transcription results before any draft write.
export function VoiceInputButton({ value = "", onValueChange, onActiveChange, disabled = false, lang, copy = {}, noticeClassName }) {
  const [device, setDevice] = useState(null);
  const [phase, setPhase] = useState("idle");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState("");
  const recording = useRef(null);
  const latest = useRef(null);
  latest.current = { value, onValueChange, onActiveChange };
  useEffect(() => {
    let live = true;
    voiceStatus().then(status => { if (live) setDevice(status); });
    return () => {
      live = false;
      const session = recording.current;
      recording.current = null;
      if (session?.starting || session?.started) void cancelVoice(session.owner).catch(() => {});
      session?.browser?.abort();
      if (session) latest.current.onActiveChange?.(false);
    };
  }, []);
  useEffect(() => {
    if (phase === "idle") return;
    const leave = () => cancel();
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [phase]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 9000);
    return () => clearTimeout(timer);
  }, [notice]);

  const engine = device?.available ? "autohand" : dictationSupport();
  if (engine === "none" && !recording.current) return null;
  function finish(session, message = "") {
    if (!session || recording.current !== session) return;
    recording.current = null;
    latest.current.onActiveChange?.(false);
    setNotice(message);
    setProgress("");
    setPhase("idle");
  }
  function cancel() {
    const session = recording.current;
    if (!session) return;
    finish(session);
    if (session.starting || session.started) void cancelVoice(session.owner).catch(error => {
      if (!recording.current && error.status !== 409) setNotice(error.message);
    });
    if (session.browser) {
      session.browser.abort();
      latest.current.onValueChange?.(session.base);
    }
  }

  async function start() {
    if (recording.current || !device || disabled) return;
    if (engine === "desktop") { setNotice(DESKTOP_DICTATION_HINT); return; }
    const session = { base: value, owner: engine === "autohand" ? crypto.getRandomValues(new Uint32Array(4)).join("-") : null };
    const current = () => recording.current === session;
    session.onLost = message => finish(session, message);
    recording.current = session;
    setNotice("");
    setPhase("starting");
    onActiveChange?.(true);
    try {
      if (engine === "browser") {
        session.browser = createDictation({
          Recognition: recognitionClass(), lang: lang || navigator.language || "en-US",
          onState(next) {
            if (!current()) return;
            if (next === "idle") finish(session, session.error);
            else setPhase(next);
          },
          onText(final, interim) {
            if (current()) latest.current.onValueChange?.(composeDictation(session.base, final, interim));
          },
          onProblem(message) { session.error = message; },
        });
        await session.browser.start();
        return;
      }
      if (!device.modelReady) {
        let status = await prepareVoice();
        const deadline = Date.now() + 15 * 60_000;
        while (current() && !status.modelReady) {
          if (status.prepareError || !status.available || Date.now() > deadline) {
            throw new Error(status.prepareError || status.reason || "Could not prepare Autohand Voice. Try again.");
          }
          setProgress(`Downloading voice model · ${Math.round((status.preparing?.fraction || 0) * 100)}%`);
          await new Promise(resolve => setTimeout(resolve, 1000));
          if (!current()) return;
          status = await voiceStatus({ fresh: true });
        }
        if (!current()) return;
        setProgress("");
        setDevice(status);
      }
      session.starting = true;
      await startVoice(session.owner);
      session.starting = false;
      if (!current()) { await cancelVoice(session.owner); return; }
      session.started = true;
      setPhase("listening");
    } catch (error) {
      if (current() && error.code === "model_missing") setDevice({ ...device, modelReady: false });
      finish(session, error.message);
    }
  }
  async function stop() {
    const session = recording.current;
    if (!session || phase !== "listening") return;
    setPhase("transcribing");
    if (session.browser) { session.browser.stop(); return; }
    session.started = false;
    try {
      const { text } = await stopVoice(session.owner);
      if (recording.current !== session) return;
      if (text?.trim()) latest.current.onValueChange?.(appendSpoken(latest.current.value, text));
      finish(session, text?.trim() ? "" : copy.heardNothing || "Nothing was heard. Try again.");
    } catch (error) { finish(session, error.message); }
  }

  const listening = phase === "listening";
  const startLabel = copy.dictate || "Dictate";
  const stopLabel = copy.stopDictation || "Stop dictation";
  if (phase === "idle") return <>
    {notice ? <span role="status" className={cn("min-w-0 break-words text-xs text-muted-foreground", noticeClassName)}>{notice}</span> : null}
    <Button type="button" variant="ghost" size="icon-sm" disabled={disabled || !device} aria-label={startLabel} title={startLabel}
      className="rounded-full" onClick={start} data-dictation-state={engine === "desktop" ? "desktop" : phase}
      data-dictation-engine={engine === "autohand" ? "parakeet" : engine}>
      <Mic className="size-4" />
    </Button>
  </>;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-foreground" data-recording={phase}
      onKeyDown={event => { if (event.key === "Escape") cancel(); }}>
      <span role="status" className={listening ? "sr-only" : "flex-1 text-xs text-muted-foreground"}>
        {listening ? copy.listening || "Listening…" : phase === "starting" ? progress || copy.startingDictation || "Starting…" : copy.transcribing || "Transcribing…"}
      </span>
      {listening && recording.current && <RecordingMeter owner={recording.current.owner} onLost={recording.current.onLost} />}
      <Button type="button" variant="secondary" size="icon-sm" className="rounded-full" aria-label="Cancel dictation" title="Cancel dictation" onClick={cancel}>
        <X className="size-4" />
      </Button>
      {listening && <Button type="button" size="icon-sm" className="rounded-full" aria-label={stopLabel} title={stopLabel} onClick={stop} data-dictation-state={phase}>
        <Square className="size-3 fill-current" />
      </Button>}
    </div>
  );
}
