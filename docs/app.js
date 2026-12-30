const $ = (x) => document.getElementById(x),
  msg = (x) => ($("notice").textContent = x);
const id = crypto.randomUUID(),
  live = "twinreel/live4",
  rooms = new Map(),
  who = $("who");
who.value = localStorage.viewer || "";
let host,
  guest,
  selected,
  f,
  key,
  p,
  topic,
  playing = false,
  version = 0,
  owner = "",
  busy = false,
  drag = false;
const c = mqtt.connect("wss://broker.emqx.io:8084/mqtt", {
  connectTimeout: 9000,
  reconnectPeriod: 2500,
});
let sessionKey;
const utf = new TextEncoder();
async function send(type, path = topic, data = {}) {
  if (!c.connected || !path) return;
  const json = JSON.stringify({
    type,
    id,
    name: type === "list" ? "" : who.value,
    ...data,
  });
  if (path === live) return c.publish(path, json);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    sessionKey,
    utf.encode(json),
  );
  c.publish(path, new Uint8Array([...iv, ...new Uint8Array(bytes)]));
}
function advertise() {
  if (host === id)
    send("room", live, { file: f.name, size: f.size, full: !!guest });
}
function render() {
  const box = $("rooms");
  box.innerHTML = rooms.size
    ? ""
    : "<p>No live rooms yet. Start one on either device.</p>";
  for (const r of rooms.values()) {
    const b = document.createElement("button");
    b.disabled = r.full;
    b.textContent = r.full ? r.name + " · Full" : "Watch with " + r.name + " →";
    b.onclick = () => pick(r);
    box.append(b);
  }
}
c.on("connect", () => {
  $("net").textContent = "● Online";
  c.subscribe(live, () => {
    send("list", live);
    advertise();
  });
  if (topic) c.subscribe(topic);
});
c.on("close", () => ($("net").textContent = "Reconnecting…"));
c.on("error", () => msg("Check your network connection."));
function sync(type, t = p.time(), on = playing) {
  send(type, topic, { version, owner, t, on });
}
c.on("message", async (path, b) => {
  if (b.length > 4096) return;
  let m;
  try {
    if (path === live) m = JSON.parse(b.toString());
    else {
      const bytes = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b.subarray(0, 12) },
        sessionKey,
        b.subarray(12),
      );
      m = JSON.parse(new TextDecoder().decode(bytes));
    }
  } catch {
    return;
  }
  if (!m || typeof m.id !== "string" || id === m.id) return;
  m.seen = Date.now();
  if (path === live) {
    if (m.type === "list") advertise();
    if (
      m.type === "room" &&
      /^[a-f0-9-]{36}$/.test(m.id) &&
      typeof m.name === "string" &&
      typeof m.file === "string" &&
      Number.isSafeInteger(m.size)
    )
      rooms.set(m.id, m);
    if (m.type === "gone") rooms.delete(m.id);
    render();
    return;
  }
  if (
    path !== topic ||
    !p ||
    (host !== id && host !== m.id) ||
    (guest && guest.id !== m.id)
  )
    return;
  if (m.type === "bye") {
    guest = null;
    advertise();
    return;
  }
  if (!Number.isFinite(m.t) || !Number.isSafeInteger(m.version)) return;
  guest = m;
  if (m.type === "hello") {
    advertise();
    sync("welcome");
    return;
  }
  if (
    m.type === "welcome" ||
    m.version > version ||
    (m.version === version &&
      (m.owner > owner ||
        (m.type === "tick" &&
          m.owner === owner &&
          (owner || host) === m.id &&
          !busy &&
          (playing !== m.on || Math.abs(p.time() - m.t) > 1.2))))
  ) {
    version = m.version;
    owner = m.owner;
    apply(m.t, m.on);
  }
});
function pick(r) {
  if (!who.value.trim()) {
    msg("Enter a display name first.");
    who.focus();
    return;
  }
  localStorage.viewer = who.value.trim();
  selected = r;
  if (r) {
    msg("Choose " + r.file);
    if (
      !confirm(
        "Watch with " + r.name + "? Select this exact file:\n\n" + r.file,
      )
    )
      return;
  }
  $("file").value = "";
  $("file").click();
}
$("start").onclick = () => pick(null);
async function open() {
  const s = $("screen");
  if (/\.(mp4|webm|mov|m4v)$/i.test(f.name)) {
    const v = document.createElement("video");
    v.playsInline = true;
    v.disablePictureInPicture = true;
    s.append(v);
    v.src = URL.createObjectURL(f);
    if (
      await new Promise((done) => {
        v.onloadeddata = () => done(v.videoWidth > 0);
        v.onerror = () => done(false);
      })
    ) {
      v.onended = end;
      return {
        time: () => v.currentTime,
        d: v.duration,
        seek: (t) => (v.currentTime = t),
        play: () => v.play(),
        pause: () => v.pause(),
        volume: (x) => (v.volume = x),
      };
    }
    s.replaceChildren();
  }
  const { default: AV } = await import("./avplayer.js");
  const a = new AV({
    container: s,
    wasmBaseUrl: new URL("wasm", location.href).href,
  });
  a.on("ended", end);
  a.on("error", () => msg("Decoder error. Try H.264/AAC MP4 on both devices."));
  await a.load(f);
  await a.play();
  await a.pause();
  return {
    time: () => Number(a.currentTime) / 1000,
    d: Number(a.getDuration()) / 1000,
    seek: (t) => a.seek(BigInt(Math.round(t * 1000))),
    play: () => a.play(),
    pause: () => a.pause(),
    volume: (x) => a.setVolume(x),
  };
}
$("file").onchange = async () => {
  f = $("file").files[0];
  const r = selected;
  if (!f) return;
  if (r && (f.name !== r.file || f.size !== r.size))
    return msg("File mismatch. Select " + r.file + " (" + r.size + " bytes).");
  $("home").hidden = true;
  $("watch").hidden = false;
  $("title").textContent = f.name;
  msg("Opening video locally…");
  try {
    const parts = [String(f.size)];
    for (let i = 0; i <= 8; i++) {
      const start = Math.max(0, Math.floor(((f.size - 131072) * i) / 8));
      parts.push(f.slice(start, start + 131072));
    }
    key = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          await new Blob(parts).arrayBuffer(),
        ),
      ),
      (x) => x.toString(16).padStart(2, "0"),
    ).join("");
    p = await open();
    if (!(p.d > 0)) throw Error("No duration");
    $("bar").max = p.d;
    const saved = Number(localStorage[key]);
    if (!r && saved > 1 && saved < p.d - 2) await p.seek(saved);
    host = r ? r.id : id;
    sessionKey = await crypto.subtle.importKey(
      "raw",
      await crypto.subtle.digest("SHA-256", utf.encode(host + key)),
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    );
    topic = "twinreel/play5/" + host;
    c.subscribe(topic, () => (r ? sync("hello") : advertise()));
    msg("");
  } catch (e) {
    console.error(e);
    msg("Cannot open this file. Try H.264/AAC MP4 on both devices.");
  }
};
let pending;
async function apply(t, on) {
  pending = { t, on };
  if (busy) return;
  busy = true;
  try {
    while (pending) {
      const target = pending;
      pending = null;
      const changed = playing !== target.on;
      playing = target.on;
      if (!playing && changed) await p.pause();
      if (Math.abs(p.time() - target.t) > 0.25) await p.seek(target.t);
      if (playing && changed) await p.play();
    }
  } catch (e) {
    playing = false;
    msg("Press Play to enable playback.");
    console.error(e);
  } finally {
    busy = false;
  }
}
function command(t, on) {
  if (!host) return;
  version++;
  owner = id;
  t = Math.max(0, Math.min(t, p.d));
  sync("control", t, on);
  apply(t, on);
}
function end() {
  playing = false;
  localStorage[key] = 0;
}
$("toggle").onclick = () =>
  p && command(p.time() >= p.d - 0.1 ? 0 : p.time(), !playing);
$("screen").onclick = $("toggle").onclick;
$("back").onclick = () => p && command(p.time() - 10, playing);
$("next").onclick = () => p && command(p.time() + 10, playing);
$("bar").oninput = () => (drag = true);
$("bar").onchange = (e) => {
  drag = false;
  command(+e.target.value, playing);
};
$("vol").oninput = (e) => p?.volume(+e.target.value);
$("full").onclick = () =>
  document.fullscreenElement
    ? document.exitFullscreen()
    : $("stage").requestFullscreen();
document.onkeydown = (e) => {
  if (!p || e.target.tagName === "INPUT") return;
  const action = { Space: "toggle", ArrowLeft: "back", ArrowRight: "next" }[
    e.code
  ];
  if (action) {
    e.preventDefault();
    $(action).click();
  }
};
function leave() {
  if (host) {
    send("bye");
    if (host === id) send("gone", live);
  }
}
$("leave").onclick = () => {
  leave();
  setTimeout(() => location.reload(), 120);
};
window.onpagehide = leave;
const fmt = (t) =>
  new Date(Math.max(0, t) * 1000).toISOString().slice(t >= 3600 ? 11 : 14, 19);
setInterval(() => {
  if (!p) return;
  if (!drag) $("bar").value = p.time();
  $("time").textContent = fmt(+$("bar").value) + " / " + fmt(p.d);
  $("toggle").textContent = playing ? "Pause" : "Play";
  $("status").textContent = guest
    ? "Watching with " + guest.name + " · Shared controls"
    : host === id
      ? "Waiting for a friend · Listed as " + who.value
      : "Waiting for matching copy · Check files and room availability";
}, 250);
setInterval(() => {
  for (const [k, r] of rooms) if (Date.now() - r.seen > 14000) rooms.delete(k);
  if (guest && Date.now() - guest.seen > 13000) guest = null;
  render();
  advertise();
  if (!host || busy) return;
  if (p.time() > 0) localStorage[key] = p.time();
  if (guest) sync("tick");
  else if (host !== id) sync("hello");
}, 2500);
render();
