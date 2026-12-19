import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download, FileText, MapPin, Mic, Pause, Play, RefreshCw } from "lucide-react";
import { Spinner } from "./ui";
import { MessageText } from "./WaBubble";
import { cx } from "../lib/format";
import { isOggMime, oggOpusSeconds, oggOpusToWav, playsOggOpus } from "../lib/oggOpus";
import type { Message } from "../lib/types";

const TYPE_LABEL: Record<string, string> = {
  image: "صورة",
  video: "فيديو",
  audio: "مقطع صوتي",
  voice: "رسالة صوتية",
  document: "مستند",
  sticker: "ملصق",
};

export function sizeText(bytes?: number): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} ك.ب`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} م.ب`;
}

/** WhatsApp's default picture: a grey circle with a white figure. */
export function WaAvatar({ className }: { className?: string }) {
  return (
    <span className={cx("inline-block shrink-0 overflow-hidden rounded-full bg-wa-avatar text-wa-avatar-fg", className ?? "size-12")} aria-hidden>
      <svg viewBox="0 0 48 48" className="size-full">
        <circle cx="24" cy="18.5" r="8.5" fill="currentColor" />
        <path d="M6.5 45c1.2-9.5 8.4-14.5 17.5-14.5S40.3 35.5 41.5 45z" fill="currentColor" />
      </svg>
    </span>
  );
}

/** A picture or video WhatsApp shows edge to edge in the bubble. */
export function isVisual(media: Message["media"]): boolean {
  return !!media && media.state === "done" && !!media.url && (media.type === "image" || media.type === "video");
}

/**
 * The file, place or contact card of a message, as WhatsApp shows it. `meta` draws the time (and ticks):
 * tucked into the caption's last line, in a row under a card, or over the corner of a picture.
 */
export function MessageMedia({
  m,
  onRetry,
  meta,
}: {
  m: Message;
  onRetry?: () => void;
  meta: (where: "float" | "row" | "overlay") => ReactNode;
}) {
  const media = m.media;
  // a template with a place on top: its body rides under the place, like a caption
  const caption = media?.caption ?? (m.kind === "template" && m.location ? m.body : undefined);
  const visual = isVisual(media);
  const overlay = visual && media!.type === "image" && !caption;
  return (
    <span className="block">
      {media &&
        (visual ? (
          <span className="relative block overflow-hidden rounded-md">
            {media.type === "image" ? (
              <a href={media.url} target="_blank" rel="noreferrer" className="block" aria-label="فتح الصورة">
                <img src={media.url} alt={caption ?? "صورة"} loading="lazy" className="block max-h-[340px] min-h-24 w-full bg-black/5 object-cover" />
              </a>
            ) : (
              <video src={media.url} controls preload="metadata" playsInline className="block max-h-[340px] w-full bg-black" />
            )}
            {overlay && (
              <>
                <span className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/45 to-transparent" aria-hidden />
                {meta("overlay")}
              </>
            )}
          </span>
        ) : (
          <MediaCard media={media} onRetry={onRetry} />
        ))}
      {m.location && (
        <a
          href={`https://www.google.com/maps?q=${m.location.latitude},${m.location.longitude}`}
          target="_blank"
          rel="noreferrer"
          className="block w-[260px] max-w-full overflow-hidden rounded-md bg-wa-tint text-start"
        >
          {/* no map tiles here: a drawn stand-in, like the thumbnail WhatsApp shows */}
          <span
            className="relative block h-[104px]"
            style={{
              background:
                "linear-gradient(118deg, transparent 44%, #fff 44%, #fff 50%, transparent 50%), linear-gradient(24deg, transparent 62%, #fff 62%, #fff 66%, transparent 66%), linear-gradient(90deg, #cfe8c9 0, #cfe8c9 22%, transparent 22%), #e8e4dc",
            }}
            aria-hidden
          >
            <MapPin className="absolute top-1/2 left-1/2 size-9 -translate-x-1/2 -translate-y-[70%] fill-[#ea4335] text-white" strokeWidth={1.5} />
          </span>
          <span className="block px-2.5 py-2">
            <span className="block text-[15px] leading-5 font-medium">{m.location.name ?? "موقع"}</span>
            {m.location.address && <span className="mt-0.5 block text-[13px] leading-5 text-wa-2">{m.location.address}</span>}
            <span className="mt-0.5 block text-[13px] leading-5 font-medium text-wa-link">فتح في الخرائط</span>
          </span>
        </a>
      )}
      {m.contacts?.map((c, i) => (
        <span key={i} className="mt-1 block w-[260px] max-w-full first:mt-0">
          <span className="flex items-center gap-2.5 px-1.5 py-1.5">
            <WaAvatar className="size-10" />
            <span className="min-w-0 flex-1 truncate text-[15.5px] font-medium">{c.name || "جهة اتصال"}</span>
          </span>
          {c.phones.map((p) => (
            <a
              key={p}
              href={`tel:${p.replace(/[^\d+]/g, "")}`}
              className="flex min-h-10 items-center justify-center border-t border-wa-rule text-[15px] font-medium text-wa-link"
            >
              <span className="num">{p}</span>
            </a>
          ))}
        </span>
      ))}
      {caption && (
        <span dir="auto" className="block px-1.5 pt-1 pb-0.5 text-[16px] leading-[22px] [overflow-wrap:anywhere] lg:text-[15px] lg:leading-[21px]">
          <MessageText body={caption} after={m.footer ? undefined : meta("float")} />
        </span>
      )}
      {m.footer && (
        <span dir="auto" className="block px-1.5 pb-0.5 text-[13px] leading-[18px] text-wa-2 [overflow-wrap:anywhere]">
          {m.footer}
          {meta("float")}
        </span>
      )}
      {!caption && !m.footer && !overlay && <span className="flex justify-end px-1 pt-1">{meta("row")}</span>}
    </span>
  );
}

/** A file that is not a picture on show: a voice note, a document, or one still loading or lost. */
function MediaCard({ media, onRetry }: { media: NonNullable<Message["media"]>; onRetry?: () => void }) {
  const label = TYPE_LABEL[media.type] ?? "مرفق";
  if (media.state === "pending") {
    return (
      <span className="flex min-h-[72px] w-[240px] max-w-full items-center justify-center gap-2 rounded-md bg-wa-tint px-3 text-[14px] text-wa-2">
        <Spinner className="size-4 text-wa-2" />
        جارٍ تحميل {label}…
      </span>
    );
  }
  if (media.state !== "done" || !media.url) {
    return (
      <span className="flex min-h-[72px] w-[260px] max-w-full flex-col items-center justify-center gap-1 rounded-md bg-wa-tint px-3 py-2.5 text-center text-[14px] leading-6 text-wa-2">
        <span>
          {label}: {media.state === "too_large" ? `أكبر من أن يُعرض هنا${media.size ? ` (${sizeText(media.size)})` : ""}. افتحه من واتساب.` : "تعذّر تحميله."}
        </span>
        {media.canRetry && onRetry && (
          <button type="button" onClick={onRetry} className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-wa-panel px-3.5 font-medium text-wa-deep shadow-sm">
            <RefreshCw className="size-4" aria-hidden />
            إعادة المحاولة
          </button>
        )}
      </span>
    );
  }
  if (media.type === "sticker") {
    return <img src={media.url} alt={label} loading="lazy" className="size-36 object-contain" />;
  }
  if (media.type === "audio" || media.type === "voice") {
    return <AudioPlayer key={media.url} src={media.url} mime={media.mime} voice={media.type === "voice"} label={label} />;
  }
  const ext = /\.([a-z0-9]{1,5})$/i.exec(media.filename ?? "")?.[1]?.toUpperCase();
  return (
    <a
      href={media.url}
      target="_blank"
      rel="noreferrer"
      download={media.filename}
      className="flex w-[280px] max-w-full items-center gap-2.5 rounded-md bg-wa-tint px-2.5 py-3 text-start"
    >
      <FileText className="size-8 shrink-0 text-wa-3" strokeWidth={1.4} aria-hidden />
      <span className="min-w-0 flex-1">
        <span dir="auto" className="block truncate text-[15px] leading-5">
          {media.filename ?? label}
        </span>
        <span className="mt-0.5 block text-[12px] leading-4 text-wa-2">{[ext ?? label, sizeText(media.size)].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full border border-wa-rule-strong text-wa-2">
        <Download className="size-[18px]" aria-hidden />
      </span>
    </a>
  );
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** A voice note or sound file the WhatsApp way: play, a bar to seek on, the length. */
export function AudioPlayer({ src, mime, voice, label }: { src: string; mime?: string; voice: boolean; label: string }) {
  const el = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [total, setTotal] = useState(0);
  // native: the browser plays the file itself. decode: it can't (a voice note is Ogg Opus, which older
  // iPhones don't play), so the first press of play decodes it here. broken: neither works.
  const [how, setHow] = useState<"native" | "decode" | "broken">(() => (isOggMime(mime) && !playsOggOpus() ? "decode" : "native"));
  const [sound, setSound] = useState<string>(); // the decoded sound (an object URL), once made
  const [busy, setBusy] = useState(false);
  const file = useRef<Promise<Uint8Array> | null>(null);
  const working = useRef(false);
  const wanted = useRef(false); // a press of play is still waiting for its sound
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  /** The file itself, fetched once (again after a failure). */
  const bytes = () =>
    (file.current ??= fetch(src)
      .then((r) => r.arrayBuffer())
      .then((b) => new Uint8Array(b))
      .catch((e: unknown) => {
        file.current = null;
        throw e;
      }));

  /** Decodes the file; the sound then starts by itself (the effect below). */
  const decode = async () => {
    if (working.current || sound) return;
    working.current = true;
    setBusy(true);
    try {
      const data = await bytes().catch(() => null);
      if (!data) return; // offline: the next press tries again
      const blob = await oggOpusToWav(data, voice ? 24000 : 48000).catch(() => null);
      if (!alive.current) return;
      if (!blob) return setHow("broken");
      file.current = null;
      setSound(URL.createObjectURL(blob));
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
  };

  // What shows before any decoding: whether it is Ogg Opus at all, and its length.
  useEffect(() => {
    if (how !== "decode") return;
    let off = false;
    void bytes().then(
      (data) => {
        if (off) return;
        const seconds = oggOpusSeconds(data);
        if (seconds === undefined) return setHow("broken");
        setTotal((t) => t || seconds);
        if (wanted.current) void decode();
      },
      () => {},
    );
    return () => void (off = true);
  }, [how]);

  useEffect(() => {
    if (!sound) return;
    wanted.current = false;
    // refused when no press came first (some iPhones): the sound is ready and the next press plays it
    void el.current?.play().catch(() => {});
    return () => URL.revokeObjectURL(sound);
  }, [sound]);

  const toggle = () => {
    const a = el.current;
    if (!a || busy) return;
    if (how === "decode" && !sound) {
      // an iPhone lets a sound start later by itself only on a player a press has touched: this is that touch
      a.load();
      void decode();
    } else if (a.paused) {
      wanted.current = true;
      // a file the browser can't play is reported to onError, which keeps the press waiting
      void a.play().then(
        () => void (wanted.current = false),
        (e: unknown) => {
          if ((e as { name?: string } | null)?.name !== "NotSupportedError") wanted.current = false;
        },
      );
    } else a.pause();
  };
  const broken = how === "broken";
  return (
    <span className="flex w-[280px] max-w-full items-center gap-2 px-1 pt-1">
      <audio
        ref={el}
        src={how === "native" ? src : sound}
        preload="metadata"
        className="hidden"
        onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setTotal(e.currentTarget.duration)}
        onDurationChange={(e) => Number.isFinite(e.currentTarget.duration) && setTotal(e.currentTarget.duration)}
        onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setAt(0);
        }}
        // a file the browser can't play may still be Ogg Opus we can decode (the effect above finds out)
        onError={() => setHow((h) => (h === "native" && (!mime || isOggMime(mime)) ? "decode" : "broken"))}
      />
      {voice && (
        <span className="relative shrink-0">
          <WaAvatar className="size-11" />
          <Mic className="absolute -bottom-0.5 -left-1 size-[18px] fill-wa text-wa" strokeWidth={1.6} aria-hidden />
        </span>
      )}
      {broken ? (
        <span className="min-w-0 flex-1 text-[13.5px] leading-5 text-wa-2">
          {label}: لا يمكن تشغيله في هذا المتصفح.{" "}
          <a href={src} target="_blank" rel="noreferrer" className="font-medium text-wa-link">
            فتح الملف
          </a>
        </span>
      ) : (
        // playback reads left to right, as media controls do everywhere
        <span dir="ltr" className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={toggle}
            className="flex size-10 shrink-0 items-center justify-center rounded-full text-wa-2 hover:bg-wa-tint"
            aria-label={playing ? `إيقاف ${label}` : `تشغيل ${label}`}
          >
            {busy ? (
              <Spinner className="size-5 text-wa-2" />
            ) : playing ? (
              <Pause className="size-6 fill-current" strokeWidth={0} />
            ) : (
              <Play className="size-6 fill-current" strokeWidth={0} />
            )}
          </button>
          <span className="min-w-0 flex-1">
            <input
              type="range"
              className="wa-range block w-full"
              min={0}
              max={total || 1}
              step={0.01}
              disabled={how === "decode" && !sound}
              value={Math.min(at, total || 1)}
              onChange={(e) => {
                const v = Number(e.target.value);
                setAt(v);
                if (el.current) el.current.currentTime = v;
              }}
              style={{ ["--p" as string]: total ? (at / total) * 100 : 0 }}
              aria-label={`موضع التشغيل في ${label}`}
            />
            <span className="block text-[11px] leading-[14px] text-wa-2 tabular-nums">{clock(playing || at > 0 ? at : total)}</span>
          </span>
        </span>
      )}
    </span>
  );
}
