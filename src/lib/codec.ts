// Reverses the Worker's gzip + XOR scramble (api src/codec.js).
export async function decode(bytes: ArrayBuffer, stamp: string): Promise<string> {
  let s = 2166136261;
  for (const ch of "mc-v2:" + stamp) s = Math.imul(s ^ ch.charCodeAt(0), 16777619);
  s = s >>> 0 || 1;
  const data = new Uint8Array(bytes.slice(0));
  for (let i = 0; i < data.length; i++) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    data[i] ^= s & 255;
  }
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}
