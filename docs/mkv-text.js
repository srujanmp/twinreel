// Read Matroska text tracks on demand. Keep only a small window of the local file in memory.
let file,
  bytes,
  base,
  segment,
  scale = 0.001;
const reader = new FileReaderSync(),
  decoder = new TextDecoder(),
  tracks = new Map();
function byte(pos) {
  if (pos >= file.size) throw Error("Unexpected end");
  if (pos < base || pos >= base + bytes.length) {
    base = pos;
    bytes = new Uint8Array(
      reader.readAsArrayBuffer(file.slice(base, base + 4 * 1024 * 1024)),
    );
  }
  return bytes[pos - base];
}
function vint(pos, tag = false) {
  const first = byte(pos);
  if (!first) throw Error("Invalid element");
  const width = Math.clz32(first) - 23;
  let value = tag ? first : first & (255 >> width);
  for (let i = 1; i < width; i++) value = value * 256 + byte(pos + i);
  return { value, width };
}
function* children({ start, end }) {
  for (let pos = start; pos < end;) {
    const tag = vint(pos, true);
    const size = vint(pos + tag.width);
    const start = pos + tag.width + size.width;
    pos = Math.min(
      end,
      size.value >= 2 ** (7 * size.width) - 1 ? end : start + size.value,
    );
    yield { id: tag.value, start, end: pos };
  }
}
function uint({ start, end }) {
  let n = 0;
  for (let i = start; i < end; i++) n = n * 256 + byte(i);
  return n;
}
function string({ start, end }) {
  if (end - start > 65536) return "";
  const data = new Uint8Array(end - start);
  for (let i = start; i < end; i++) data[i - start] = byte(i);
  return decoder.decode(data);
}
function discover() {
  for (const el of children({ start: 0, end: file.size }))
    if (el.id === 0x18538067) {
      segment = el;
      break;
    }
  if (!segment) return;
  for (const el of children(segment)) {
    if (el.id === 0x1549a966)
      for (const field of children(el))
        if (field.id === 0x2ad7b1) scale = uint(field) / 1e9;
    if (el.id === 0x1f43b675) break;
    if (el.id !== 0x1654ae6b) continue;
    for (const entry of children(el)) {
      if (entry.id !== 0xae) continue;
      let id,
        codec,
        lang = "",
        name = "";
      for (const field of children(entry)) {
        if (field.id === 0xd7) id = String(uint(field));
        if (field.id === 0x86) codec = string(field);
        if (field.id === 0x22b59c) lang = string(field);
        if (field.id === 0x536e) name = string(field);
      }
      if (
        !["S_TEXT/UTF8", "S_TEXT/ASS", "S_TEXT/SSA", "S_TEXT/WEBVTT"].includes(
          codec,
        )
      )
        continue;
      tracks.set(id, codec);
      postMessage({
        id,
        label: [name || "Embedded " + tracks.size, lang]
          .filter(Boolean)
          .join(" · "),
      });
    }
  }
}
function scan(id) {
  const codec = tracks.get(id);
  let batch = [],
    total = 0;
  for (const cluster of children(segment)) {
    if (cluster.id !== 0x1f43b675) continue;
    let stamp = 0;
    for (const item of children(cluster)) {
      if (item.id === 0xe7) stamp = uint(item);
      if (item.id !== 0xa0 && item.id !== 0xa3) continue;
      let block, duration;
      if (item.id === 0xa3) block = item;
      else
        for (const sub of children(item)) {
          if (sub.id === 0xa1) block = sub;
          if (sub.id === 0x9b) duration = uint(sub);
        }
      if (!block) continue;
      const track = vint(block.start);
      if (String(track.value) !== id) continue;
      const at = block.start + track.width;
      const relative = (((byte(at) << 8) | byte(at + 1)) << 16) >> 16;
      const start = (stamp + relative) * scale;
      let body = string({ start: at + 3, end: block.end });
      if (codec.endsWith("ASS") || codec.endsWith("SSA"))
        body = body.split(",").slice(8).join(",");
      total += body.length;
      if (total > 12000000) throw Error("Subtitle track too large");
      batch.push({
        start,
        end: start + (duration ? duration * scale : 4),
        body,
      });
    }
    if (batch.length) {
      postMessage({ id, batch });
      batch = [];
    }
  }
}
onmessage = ({ data }) => {
  if (data.file) {
    file = data.file;
    base = -1;
    bytes = new Uint8Array();
    try {
      discover();
    } catch {}
  } else if (tracks.has(data.track)) {
    try {
      scan(data.track);
    } catch {
    } finally {
      postMessage({ id: data.track, done: true });
    }
  }
};
