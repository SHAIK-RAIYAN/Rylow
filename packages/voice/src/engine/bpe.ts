/**
 * sherpa-onnx hotwords need `bpe.vocab` (piece and score per line). The streaming
 * zipformer archive ships only the SentencePiece `bpe.model` (a protobuf), so the
 * vocab is derived from it here instead of pulling a sentencepiece dependency.
 *
 * ModelProto: field 1 = repeated SentencePiece { 1: piece (string), 2: score (float), 3: type }.
 */
export function bpeModelToVocab(model: Uint8Array): string {
  const buf = Buffer.from(model.buffer, model.byteOffset, model.byteLength);
  const lines: string[] = [];
  let pos = 0;

  const varint = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (pos >= buf.length) throw new Error("bpe.model: truncated varint");
      const b = buf[pos++] as number;
      result += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) return result;
      shift += 7;
      if (shift > 49) throw new Error("bpe.model: bad varint");
    }
  };

  const skip = (wire: number) => {
    if (wire === 0) varint();
    else if (wire === 1) pos += 8;
    else if (wire === 2) {
      const len = varint();
      pos += len;
    } else if (wire === 5) pos += 4;
    else throw new Error(`bpe.model: unsupported wire type ${wire}`);
  };

  while (pos < buf.length) {
    const tag = varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 2) {
      const len = varint();
      const end = pos + len;
      let piece = "";
      let score = 0;
      while (pos < end) {
        const t = varint();
        const f = Math.floor(t / 8);
        const w = t & 7;
        if (f === 1 && w === 2) {
          const l = varint();
          piece = buf.toString("utf8", pos, pos + l);
          pos += l;
        } else if (f === 2 && w === 5) {
          score = buf.readFloatLE(pos);
          pos += 4;
        } else skip(w);
      }
      pos = end;
      lines.push(`${piece}\t${Number.isInteger(score) ? score.toFixed(1) : String(score)}`);
    } else skip(wire);
  }
  if (lines.length === 0) throw new Error("bpe.model: no pieces found");
  return `${lines.join("\n")}\n`;
}
