// WhatsApp voice notes are Ogg Opus files. iPhones before iOS 18.4 can't play those (in any browser),
// so there the file is decoded in the page (WebAssembly, in a worker) into a WAV every browser plays.

let native: boolean | undefined;

/** Whether this browser plays Ogg Opus by itself. */
export function playsOggOpus(): boolean {
  if (native === undefined) {
    try {
      native = document.createElement("audio").canPlayType('audio/ogg; codecs="opus"') !== "";
    } catch {
      native = false;
    }
  }
  return native;
}

export function isOggMime(mime?: string): boolean {
  const m = (mime ?? "").split(";")[0].trim().toLowerCase();
  return m === "audio/ogg" || m === "application/ogg" || m === "audio/opus";
}

const has = (b: Uint8Array, at: number, text: string) => [...text].every((ch, i) => b[at + i] === ch.charCodeAt(0));

/** How long an Ogg Opus file plays, read from its pages without decoding. Undefined when it is not one. */
export function oggOpusSeconds(b: Uint8Array): number | undefined {
  // the first page: a 27-byte header, its segment sizes, then the "OpusHead" packet
  if (b.length < 28 || !has(b, 0, "OggS")) return undefined;
  const head = 27 + b[26];
  if (b.length < head + 19 || !has(b, head, "OpusHead")) return undefined;
  const preSkip = b[head + 10] | (b[head + 11] << 8);
  // the last page carries the count of samples up to its end, always at 48 kHz
  for (let i = b.length - 27; i > head; i--) {
    if (b[i + 4] !== 0 || !has(b, i, "OggS")) continue;
    const view = new DataView(b.buffer, b.byteOffset + i + 6, 8);
    const high = view.getUint32(4, true);
    if (high === 0xffffffff) return 0; // no packet ends on this page: the length is not written
    return Math.max(0, (view.getUint32(0, true) + high * 2 ** 32 - preSkip) / 48000);
  }
  return 0;
}

/** Decodes an Ogg Opus file into a 16-bit WAV. Voices lose nothing at 24 kHz and take half the memory. */
export async function oggOpusToWav(file: Uint8Array, sampleRate: 24000 | 48000): Promise<Blob> {
  const { OggOpusDecoderWebWorker } = await import("ogg-opus-decoder");
  // the decoder takes a sample rate; its type declarations leave the option out
  const decoder = new OggOpusDecoderWebWorker({ sampleRate } as ConstructorParameters<typeof OggOpusDecoderWebWorker>[0]);
  try {
    await decoder.ready;
    const { channelData, samplesDecoded } = await decoder.decodeFile(file);
    if (!samplesDecoded) throw new Error("no sound in the file");
    return wav(channelData, samplesDecoded, sampleRate);
  } finally {
    void decoder.free().catch(() => {});
  }
}

function wav(channels: Float32Array[], samples: number, rate: number): Blob {
  const n = channels.length;
  const pcm = new Int16Array(samples * n);
  channels.forEach((from, c) => {
    for (let i = 0; i < samples; i++) {
      const x = Math.max(-1, Math.min(1, from[i]));
      pcm[i * n + c] = x < 0 ? x * 0x8000 : x * 0x7fff;
    }
  });
  const head = new DataView(new ArrayBuffer(44));
  const put = (at: number, text: string) => [...text].forEach((ch, i) => head.setUint8(at + i, ch.charCodeAt(0)));
  put(0, "RIFF");
  head.setUint32(4, 36 + pcm.byteLength, true);
  put(8, "WAVEfmt ");
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, n, true);
  head.setUint32(24, rate, true);
  head.setUint32(28, rate * n * 2, true);
  head.setUint16(32, n * 2, true);
  head.setUint16(34, 16, true);
  put(36, "data");
  head.setUint32(40, pcm.byteLength, true);
  return new Blob([head, pcm], { type: "audio/wav" });
}
