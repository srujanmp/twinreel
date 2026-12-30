const $ = (id) => document.getElementById(id);
const track = $("track"),
  text = $("caption").firstElementChild;
const tracks = new Map();
let delay = 0,
  selected,
  worker;
function note(message) {
  $("subnote").textContent =
    message || "Only changes subtitles on this device.";
}
function clean(s) {
  return s
    .replace(/<[^>]+>|\{\\[^}]*\}/g, "")
    .replace(/\\[Nn]/g, "\n")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .trim();
}
function parse(raw) {
  const cues = [];
  for (const block of raw.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    const lines = block.trim().split("\n");
    const n = lines.findIndex((l) => l.includes("-->"));
    if (n < 0) continue;
    const times = lines[n].match(/(?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3}/g);
    if (!times || times.length !== 2) continue;
    const [start, end] = times.map((t) =>
      t
        .replace(",", ".")
        .split(":")
        .reduce((a, b) => a * 60 + Number(b), 0),
    );
    const body = clean(lines.slice(n + 1).join("\n"));
    if (body && end > start) cues.push({ start, end, body });
  }
  return cues.sort((a, b) => a.start - b.start);
}
function add(id, label, cues) {
  tracks.set(id, { cues, delay: 0 });
  track.add(new Option(label, id));
}
function select() {
  selected = tracks.get(track.value);
  $("subs").classList.toggle("active", !!selected);
  $("adjust").hidden = !selected;
  delay = selected?.delay || 0;
  updateDelay(0);
  text.textContent = "";
  note();
  if (selected && !selected.cues) {
    selected.cues = [];
    selected.reading = true;
    worker.postMessage({ track: track.value });
  }
  if (selected?.reading) note("Reading embedded captions locally…");
}
function updateDelay(amount) {
  if (selected)
    selected.delay = delay = Math.max(-60, Math.min(60, delay + amount));
  $("offset").textContent = (delay > 0 ? "+" : "") + delay.toFixed(1) + "s";
}
track.onchange = select;
$("earlier").onclick = () => updateDelay(-0.5);
$("later").onclick = () => updateDelay(0.5);
$("scale").value = localStorage.captionSize || "1";
$("scale").onchange = () => {
  localStorage.captionSize = $("scale").value;
  $("caption").style.setProperty("--scale", $("scale").value);
};
$("scale").onchange();
$("load").onclick = () => {
  $("subfile").value = "";
  $("subfile").click();
};
$("subfile").onchange = (e) => loadFile(e.target.files[0]);
$("stage").ondragover = (e) => e.preventDefault();
$("stage").ondrop = (e) => {
  e.preventDefault();
  if ($("captions").hidden || $("popup").hidden) $("subs").click();
  loadFile(e.dataTransfer.files[0]);
};
async function loadFile(f) {
  if (!f) return;
  try {
    if (!/\.(srt|vtt)$/i.test(f.name) || f.size > 10 * 1024 * 1024)
      throw Error();
    const cues = parse(await f.text());
    if (!cues.length) throw Error();
    const id = crypto.randomUUID();
    add(id, f.name, cues);
    track.value = id;
    select();
    $("close").click();
  } catch {
    note("Choose a valid UTF-8 SRT or WebVTT file under 10 MB.");
  }
}
export function initSubtitles(file) {
  if (!/\.(mkv|webm)$/i.test(file.name)) return;
  worker = new Worker("./mkv-text.js");
  worker.onmessage = ({ data: m }) => {
    if (m.label) {
      add(m.id, m.label);
      return;
    }
    const entry = tracks.get(m.id);
    if (!entry) return;
    if (m.batch) {
      for (const cue of m.batch) {
        cue.body = clean(cue.body);
        entry.cues.push(cue);
      }
    }
    if (m.done) {
      entry.cues.sort((a, b) => a.start - b.start);
      entry.reading = false;
      if (entry === selected)
        note(
          entry.cues.length
            ? ""
            : "No readable captions found. Try an SRT or VTT file.",
        );
    }
  };
  worker.postMessage({ file });
}
export function drawSubtitle(t) {
  if (!selected) return;
  t -= delay;
  const list = selected.cues;
  let low = 0,
    high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid].start <= t) low = mid + 1;
    else high = mid;
  }
  const visible = [];
  for (let i = low - 1; i >= Math.max(0, low - 12); i--)
    if (list[i].end > t) visible.unshift(list[i].body);
  const value = visible.join("\n");
  if (value !== text.textContent) text.textContent = value;
}
