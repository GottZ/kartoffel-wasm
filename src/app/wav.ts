// 16-bit PCM WAV, mono: what soundfile.write produces by default for the original's float output.

export function encodeWav(pieces: Float32Array[], sampleRate: number): Blob {
  const count = pieces.reduce((a, p) => a + p.length, 0);
  const buf = new ArrayBuffer(44 + count * 2);
  const v = new DataView(buf);
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + count * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, 'data');
  v.setUint32(40, count * 2, true);
  let at = 44;
  for (const p of pieces) {
    for (let i = 0; i < p.length; i++) {
      const s = Math.max(-1, Math.min(1, p[i]));
      v.setInt16(at, Math.round(s * 32767), true);
      at += 2;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}
