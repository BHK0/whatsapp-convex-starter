import { useEffect, useRef, useState } from "react";
import { Mic, Square, Trash2 } from "lucide-react";
import Recorder from "opus-recorder";
import encoderPath from "opus-recorder/dist/encoderWorker.min.js?url";
import { useToast } from "./toast";
import { Spinner } from "./ui";

// Read samples from the existing microphone node. This is a side branch of
// the audio graph, with no output, second stream, or changes to the encoder.
function VoiceLevel({ recorder }: { recorder: Recorder }) {
  const bars = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const source = (recorder as Recorder & { sourceNode?: AudioNode }).sourceNode;
    const container = bars.current;
    if (!source || !container || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let meter: AnalyserNode;
    try {
      meter = source.context.createAnalyser();
      meter.fftSize = 512;
      source.connect(meter);
    } catch {
      // Older audio implementations may not allow a second connection.
      return;
    }
    const samples = new Uint8Array(meter.fftSize);
    const levels = new Array<number>(container.childElementCount).fill(0);
    const timer = window.setInterval(() => {
      meter.getByteTimeDomainData(samples);
      let power = 0;
      for (const value of samples) power += ((value - 128) / 128) ** 2;
      const rms = Math.sqrt(power / samples.length);
      levels.shift();
      levels.push(Math.min(1, Math.sqrt(rms * 5)));
      levels.forEach((level, i) => {
        (container.children[i] as HTMLElement).style.height = Math.round(3 + 21 * level) + "px";
      });
    }, 90);
    return () => {
      window.clearInterval(timer);
      try { source.disconnect(meter); } catch { /* The recorder already closed the source. */ }
    };
  }, [recorder]);
  return (
    <span ref={bars} aria-hidden className="hidden h-6 max-w-24 flex-1 items-center justify-center gap-[3px] text-wa-chip-ink min-[360px]:flex">
      {Array.from({ length: 12 }, (_, i) => <span key={i} className="h-[3px] w-[3px] rounded-full bg-current transition-[height] duration-100" />)}
    </span>
  );
}

// MediaRecorder gives Chrome a WebM container and Safari often returns MP4.
// Encode the microphone stream directly as mono Ogg Opus on every browser.
export function useVoiceRecorder(onReady: (file: File) => void, enabled: boolean) {
  const [state, setState] = useState<"idle" | "starting" | "recording" | "stopping">("idle");
  const [seconds, setSeconds] = useState(0);
  const current = useRef<Recorder | null>(null);
  const toast = useToast();

  function cancel() {
    const rec = current.current;
    current.current = null;
    if (rec) void rec.close().catch(() => {});
    setState("idle");
  }
  useEffect(() => {
    if (!enabled) cancel();
    return () => {
      const rec = current.current;
      current.current = null;
      if (rec) void rec.close().catch(() => {});
    };
  }, [enabled]);

  async function start() {
    if (!enabled || current.current) return;
    if (!Recorder.isRecordingSupported()) return toast.error(new Error("تسجيل الصوت غير متاح في هذا المتصفح"));
    setSeconds(0);
    setState("starting");
    let rec: Recorder | undefined;
    try {
      rec = new Recorder({
        encoderPath, encoderApplication: 2048, encoderBitRate: 24000, numberOfChannels: 1,
        mediaTrackConstraints: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      current.current = rec;
      rec.ondataavailable = (data) => {
        if (current.current !== rec) return;
        cancel();
        if (data.byteLength < 150) return toast.error(new Error("التسجيل قصير جدًا؛ حاول مرة أخرى"));
        onReady(new File([data], "voice.ogg", { type: "audio/ogg; codecs=opus" }));
      };
      await rec.start();
      // The user may close the chat before granting microphone permission.
      if (current.current !== rec) return await rec.close();
      setState("recording");
    } catch {
      if (rec && rec !== current.current) {
        await rec.close().catch(() => {});
        return;
      }
      cancel();
      toast.error(new Error("تعذّر التسجيل. اسمح بالوصول إلى الميكروفون ثم حاول مرة أخرى."));
    }
  }

  function stop() {
    const rec = current.current;
    if (!rec || state !== "recording") return;
    setState("stopping");
    void rec.stop().catch(() => {
      if (rec !== current.current) return;
      cancel();
      toast.error(new Error("تعذّر حفظ التسجيل الصوتي"));
    });
  }
  useEffect(() => {
    if (state !== "recording") return;
    const at = Date.now();
    const interval = window.setInterval(() => setSeconds(Math.floor((Date.now() - at) / 1000)), 1000);
    return () => window.clearInterval(interval);
  }, [state]);
  useEffect(() => {
    if (seconds >= 600 && state === "recording") stop();
  }, [seconds, state]);

  const bar = state !== "idle" && (
    <div className="mx-2 mb-2 flex min-h-12 items-center gap-2 rounded-full bg-wa-composer pe-1 lg:mx-4">
      <button type="button" onClick={cancel} className="grid size-11 place-items-center rounded-full text-wa-danger" aria-label="إلغاء التسجيل">
        <Trash2 className="size-5" />
      </button>
      {state === "recording" ? (
        <>
          {current.current && <VoiceLevel recorder={current.current} />}
          <span className="relative grid size-7 shrink-0 place-items-center text-wa-ink" role="status" aria-label="جارٍ التسجيل">
            <span className="absolute inset-1 animate-ping rounded-full bg-wa/30 motion-reduce:animate-none" />
            <Mic className="relative size-[21px] fill-current" />
          </span>
          <span className="flex-auto text-center text-base font-semibold text-wa-ink tabular-nums" dir="ltr">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
          <button type="button" onClick={stop} className="flex min-h-11 items-center gap-2 rounded-full bg-wa px-3 text-[15px] font-semibold text-on-wa">
            <Square className="size-3.5 fill-current" />
            إيقاف ومراجعة
          </button>
        </>
      ) : (
        <span className="flex items-center gap-2 text-sm text-wa-2" role="status">
          <Spinner /> {state === "starting" ? "بانتظار الميكروفون…" : "جارٍ تجهيز التسجيل…"}
        </span>
      )}
    </div>
  );
  return { start, bar };
}
