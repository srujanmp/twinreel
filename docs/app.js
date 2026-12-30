import { initSubtitles, drawSubtitle } from "./subtitles.js";
const $ = (id) => document.getElementById(id),
  stage = $("stage");
function icon(name) {
  return (
    '<svg class="icon" aria-hidden="true"><use href="icons.svg#' +
    name +
    '"></use></svg>'
  );
}
document
  .querySelectorAll("[data-icon]")
  .forEach((i) => (i.outerHTML = icon(i.dataset.icon)));
let messageTimer;
function msg(x) {
  clearTimeout(messageTimer);
  $("notice").textContent = x;
  if (x) messageTimer = setTimeout(() => msg(""), 6000);
}
function dialog(which) {
  for (const panel of $("modal").querySelectorAll(":scope > div"))
    panel.hidden = panel.id !== which;
  $("modal").showModal();
}
$("help").onclick = () => dialog("guide");
$("shortcuts").onclick = () => dialog("keys");
$("dismiss").onclick = () => $("modal").close();
$("modal").onclick = (e) => {
  if (e.target === $("modal")) $("modal").close();
};
$("refresh").onclick = () => {
  send("list", live);
  $("refresh").classList.add("spinning");
  setTimeout(() => $("refresh").classList.remove("spinning"), 700);
};
let speed = 1;
const rates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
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
  $("count").textContent = rooms.size;
  $("empty").hidden = !!rooms.size;
  for (const b of [...box.children]) if (!rooms.has(b.id.slice(2))) b.remove();
  for (const r of rooms.values()) {
    let b = $("r-" + r.id);
    if (!b) {
      b = document.createElement("button");
      b.id = "r-" + r.id;
      b.innerHTML =
        '<span class="avatar"></span><span><strong></strong><small></small></span>' +
        icon("arrow-right");
      box.append(b);
    }
    b.disabled = r.full;
    b.querySelector(".avatar").textContent =
      Array.from(r.name)[0]?.toUpperCase() || "?";
    b.querySelector("strong").textContent = r.full
      ? r.name + " · Full"
      : "Watch with " + r.name;
    b.querySelector("small").textContent = r.file;
    b.onclick = () => pick(r);
  }
}
c.on("connect", () => {
  $("net").textContent = "Connected";
  $("net").classList.add("online");
  c.subscribe(live, () => {
    send("list", live);
    advertise();
  });
  if (topic) c.subscribe(topic);
});
c.on("close", () => {
  $("net").classList.remove("online");
  $("net").textContent = "Reconnecting…";
});
c.on("error", () => msg("Check your network connection."));
function sync(type, t = p.time(), on = playing) {
  send(type, topic, { version, owner, t, on, speed });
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
    updateStatus();
    advertise();
    return;
  }
  if (!Number.isFinite(m.t) || !Number.isSafeInteger(m.version)) return;
  if (
    m.t < 0 ||
    m.t > p.d + 1 ||
    typeof m.on !== "boolean" ||
    typeof m.owner !== "string"
  )
    return;
  guest = m;
  updateStatus();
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
          (speed !== (m.speed ?? 1) ||
            playing !== m.on ||
            Math.abs(p.time() - m.t) > 1.2))))
  ) {
    version = m.version;
    owner = m.owner;
    setSpeed(m.speed ?? 1);
    apply(m.t, m.on);
  }
});
function pick(r) {
  if (!who.value.trim()) {
    msg("Enter a display name first.");
    who.focus();
    return;
  }
  who.value = who.value.trim();
  localStorage.viewer = who.value;
  selected = r;
  if (r) {
    $("friend").textContent = "Watch with " + r.name;
    $("required").textContent = r.file;
    dialog("join");
  } else choose();
}
function choose() {
  $("modal").close();
  $("file").value = "";
  $("file").click();
}
$("choose").onclick = choose;
$("create").onsubmit = (e) => {
  e.preventDefault();
  pick(null);
};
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
        rate: (x) => (v.playbackRate = x),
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
  await a.play({ subtitle: false });
  await a.pause();
  return {
    time: () => Number(a.currentTime) / 1000,
    d: Number(a.getDuration()) / 1000,
    seek: (t) => a.seek(BigInt(Math.round(t * 1000))),
    play: () => a.play({ subtitle: false }),
    pause: () => a.pause(),
    volume: (x) => a.setVolume(x),
    rate: (x) => a.setPlaybackRate(x),
    av: a,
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
  msg("");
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
    initSubtitles(f);
    setupAudio();
    setVolume(Number(localStorage.volume ?? 1));
    $("loading").hidden = true;
    updateStatus();
    paint();
    wake();
  } catch (e) {
    console.error(e);
    $("loading").textContent = "Couldn’t open this file. Try an H.264/AAC MP4.";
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
      paint();
      wake();
      if (!playing && changed) await p.pause();
      if (Math.abs(p.time() - target.t) > 0.25) await p.seek(target.t);
      if (playing && changed) await p.play();
      save();
    }
  } catch (e) {
    playing = false;
    msg("Press Play to enable playback.");
    console.error(e);
  } finally {
    busy = false;
    paint();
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
  paint();
  wake();
}

function label(id, name, text) {
  const b = $(id);
  if (b.dataset.key === name) return;
  b.dataset.key = name;
  b.innerHTML = icon(name);
  b.title = text;
  b.setAttribute("aria-label", text.split(" (")[0]);
}
function setSpeed(x) {
  if (!rates.includes(x)) return;
  if (speed !== x) p.rate(x);
  speed = x;
  $("speed").textContent = x + "×";
  for (const b of $("options").children)
    b.classList.toggle("chosen", +b.value === x);
}
for (const rate of rates) {
  let b = document.createElement("button");
  b.value = rate;
  b.textContent = rate + "×";
  b.onclick = () => {
    setSpeed(rate);
    command(p.time(), playing);
    closePanel();
  };
  $("options").append(b);
}
setSpeed(1);
function setupAudio() {
  if (!p.av) return;
  const streams = p.av.getStreams().filter((s) => s.mediaType === "Audio");
  if (streams.length < 2) return;
  $("sound").hidden = false;
  for (const s of streams) {
    const b = document.createElement("button");
    b.textContent =
      [s.metadata?.title, s.metadata?.language].filter(Boolean).join(" · ") ||
      "Track " + s.index;
    b.classList.toggle("chosen", s.id === p.av.getSelectedAudioStreamId());
    b.onclick = async () => {
      try {
        await p.av.selectAudio(s.id);
        for (const item of $("audio").children)
          item.classList.toggle("chosen", item === b);
        closePanel();
      } catch {
        flash("Can’t switch audio tracks");
      }
    };
    $("audio").append(b);
  }
}
let hideTimer, flashTimer;
function flash(text) {
  $("flash").textContent = text;
  $("flash").hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => ($("flash").hidden = true), 850);
}
function wake() {
  stage.classList.remove("idle");
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (
      playing &&
      $("popup").hidden &&
      !drag &&
      !stage.querySelector(":focus-visible") &&
      !(matchMedia("(hover:hover)").matches && $("deck").matches(":hover"))
    )
      stage.classList.add("idle");
  }, 2450);
}
stage.onpointermove = wake;
stage.onpointerleave = wake;
stage.onfocusin = wake;
function closePanel() {
  $("popup").hidden = true;
  for (const b of stage.querySelectorAll("[data-panel]"))
    b.setAttribute("aria-expanded", "false");
  wake();
}
$("close").onclick = closePanel;
for (const b of stage.querySelectorAll("[data-panel]")) {
  b.onclick = () => {
    const panel = b.dataset.panel;
    if (!$(panel).hidden && !$("popup").hidden) return closePanel();
    closePanel();
    $("popup").hidden = false;
    b.setAttribute("aria-expanded", "true");
    $("panelTitle").textContent = b.getAttribute("aria-label");
    for (const key of ["rates", "captions", "audio"])
      $(key).hidden = key !== panel;
    $("popup").scrollTop = 0;
  };
}
document.addEventListener("pointerdown", (e) => {
  if (!$("popup").hidden && !e.target.closest("#popup,[data-panel],#screen"))
    closePanel();
});
$("toggle").onclick = () =>
  p && command(p.time() >= p.d - 0.1 ? 0 : p.time(), !playing);
$("big").onclick = $("toggle").onclick;
let tap;
$("screen").onclick = (e) => {
  if (!$("popup").hidden) return closePanel();
  if (stage.classList.contains("idle") && e.pointerType === "touch")
    return wake();
  clearTimeout(tap);
  if (e.detail < 2) tap = setTimeout(() => $("toggle").click(), 220);
};
$("screen").ondblclick = () => {
  clearTimeout(tap);
  $("full").click();
};
function skip(dt) {
  if (p) {
    command(p.time() + dt, playing);
    flash((dt > 0 ? "+" : "") + dt + "s");
  }
}
$("back").onclick = () => skip(-10);
$("next").onclick = () => skip(10);
const bar = $("bar"),
  vol = $("vol");
const fmt = (t) =>
  new Date(Math.max(0, t) * 1000).toISOString().slice(t >= 3600 ? 11 : 14, 19);
function fill(el) {
  el.style.setProperty("--pct", (el.value / el.max) * 100 + "%");
}
function preview(ratio) {
  const tip = $("tip");
  tip.hidden = false;
  tip.textContent = fmt(ratio * bar.max);
  tip.style.left = "clamp(36px," + ratio * 100 + "%,100% - 36px)";
}
bar.onpointermove = (e) => {
  if (!drag) preview(Math.min(1, Math.max(0, e.offsetX / bar.clientWidth)));
};
bar.onpointerleave = () => {
  if (!drag) $("tip").hidden = true;
};
bar.oninput = () => {
  drag = true;
  fill(bar);
  preview(bar.value / bar.max);
};
bar.onchange = () => {
  drag = false;
  command(+bar.value, playing);
  $("tip").hidden = true;
  wake();
};
bar.onpointercancel = () => {
  drag = false;
  $("tip").hidden = true;
};
let audible = 1;
function setVolume(x) {
  vol.value = Math.min(1, Math.max(0, x));
  x = +vol.value;
  localStorage.volume = x;
  if (x) audible = x;
  p?.volume(x);
  fill(vol);
  label(
    "mute",
    x === 0 ? "volume-x" : x < 0.5 ? "volume-1" : "volume-2",
    x ? "Mute (M)" : "Unmute (M)",
  );
}
vol.oninput = () => setVolume(+vol.value);
$("mute").onclick = () => setVolume(+vol.value ? 0 : audible);
$("theater").onclick = () => {
  const active = document.body.classList.toggle("cinema");
  $("theater").classList.toggle("active", active);
  $("theater").title = active ? "Exit theater mode (T)" : "Theater mode (T)";
};
$("full").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await stage.requestFullscreen();
  } catch {
    if (!$("theater").hidden) $("theater").click();
  }
};
document.onfullscreenchange = () => {
  label(
    "full",
    document.fullscreenElement ? "minimize" : "maximize",
    document.fullscreenElement ? "Exit fullscreen (F)" : "Fullscreen (F)",
  );
  wake();
};
for (const [action, key] of Object.entries({
  "Play / pause": "Space",
  "Skip 10 seconds": "← / →",
  Volume: "↑ / ↓",
  Mute: "M",
  "Subtitles menu": "C",
  "Theater mode": "T",
  Fullscreen: "F",
  "Jump to percentage": "0 – 9",
  Shortcuts: "?",
})) {
  const dt = document.createElement("dt"),
    dd = document.createElement("dd");
  dt.textContent = action;
  dd.textContent = key;
  $("keys").querySelector("dl").append(dt, dd);
}
document.onkeydown = (e) => {
  if (!host || $("modal").open || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.code === "Escape") {
    if (!$("popup").hidden) closePanel();
    else if (document.body.classList.contains("cinema")) $("theater").click();
    return;
  }
  if (
    e.target.tagName === "SELECT" ||
    (e.target.type === "range" && e.code.startsWith("Arrow"))
  )
    return;
  const action = {
    Space: "toggle",
    KeyK: "toggle",
    ArrowLeft: "back",
    ArrowRight: "next",
    KeyM: "mute",
    KeyC: "subs",
    KeyT: "theater",
    KeyF: "full",
  }[e.code];
  if (action) $(action).click();
  else if (e.key === "?") dialog("keys");
  else if (e.code === "ArrowUp" || e.code === "ArrowDown") {
    setVolume(+vol.value + (e.code === "ArrowUp" ? 0.05 : -0.05));
    flash(Math.round(100 * vol.value) + "%");
  } else if (/^Digit/.test(e.code))
    command((p.d * Number(e.code.at(-1))) / 10, playing);
  else return;
  e.preventDefault();
  wake();
};
function save() {
  if (host && p) localStorage[key] = p.time() > p.d - 0.5 ? 0 : p.time();
}
function leave() {
  if (host) {
    save();
    send("bye");
    if (host === id) send("gone", live);
  }
}
$("leave").onclick = () => {
  leave();
  setTimeout(() => location.reload(), 120);
};
window.onpagehide = leave;
function updateStatus() {
  $("status").textContent = guest
    ? "Watching with " + guest.name + " · Shared controls"
    : host === id
      ? "Waiting for a friend · Listed as " + who.value
      : "Waiting for matching copy · Check files and room availability";
}
function paint() {
  if (!host) return;
  if (!drag) {
    bar.value = p.time();
    fill(bar);
  }
  const t = fmt(+bar.value) + " / " + fmt(p.d);
  if ($("time").textContent !== t) {
    $("time").textContent = t;
    bar.setAttribute("aria-valuetext", t);
  }
  label(
    "toggle",
    playing ? "pause" : "play",
    playing ? "Pause (Space)" : "Play (Space)",
  );
  stage.classList.toggle("paused", !playing);
  drawSubtitle(+bar.value);
}
setInterval(paint, 100);
setInterval(() => {
  for (const [k, r] of rooms) if (Date.now() - r.seen > 14000) rooms.delete(k);
  if (guest && Date.now() - guest.seen > 13000) {
    guest = null;
    updateStatus();
  }
  render();
  advertise();
  if (!host || busy) return;
  save();
  if (guest) sync("tick");
  else if (host !== id) sync("hello");
}, 2500);
render();
