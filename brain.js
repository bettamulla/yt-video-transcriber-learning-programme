/* Distil: brain.html page logic. Requires app.js. */
"use strict";

const DAY = 86400000;

/* ---------- Topic extraction ---------- */
function titleCase(s) {
  return s.split(" ").filter(Boolean).map(w => w.length <= 3 && w !== w.toLowerCase() ? w : w[0].toUpperCase() + w.slice(1)).join(" ");
}

// Picks up to six distinct keywords/bigrams from a distil's title, thesis, and top points.
function extractTopicsFromDistil(d) {
  const parts = [];
  if (d.title) parts.push(d.title);
  if (d.thesis) parts.push(d.thesis);
  (d.keyFactors || []).slice(0, 6).forEach(x => parts.push(toText(x)));
  (d.takeaways || []).slice(0, 4).forEach(x => parts.push(toText(x)));

  const words = normTopic(parts.join(" ")).split(" ").filter(w => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
  const counts = new Map();
  words.forEach((w, i) => {
    counts.set(w, (counts.get(w) || 0) + 1);
    const w2 = words[i + 1];
    if (w2 && !STOP.has(w2)) counts.set(w + " " + w2, (counts.get(w + " " + w2) || 0) + 1.6);
  });

  const out = [], seen = new Set();
  for (const [term, score] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    const tokens = term.split(" ");
    if (tokens.every(t => seen.has(t))) continue;
    if (tokens.length === 1 && [...seen].some(s => s.includes(term))) continue;
    out.push({ topic: titleCase(term), key: term, score });
    tokens.forEach(t => seen.add(t));
    if (out.length >= 6) break;
  }
  if (!out.length && d.title) out.push({ topic: d.title.slice(0, 40), key: normTopic(d.title), score: 1 });
  return out;
}

/* ---------- Brain model ---------- */
function computeBrain(lib) {
  const now = Date.now();
  const prefs = getBrainPrefs();
  const hidden = new Set((prefs.hidden || []).map(normTopic));
  const renames = prefs.renames || {};
  const topicMap = new Map();
  const co = new Map();
  let totalWords = 0;

  for (const item of lib) {
    const d = item.data || {};
    const ts = Number(item.id) || now;
    const recency = Math.pow(0.5, Math.max(0, (now - ts) / DAY) / 30);
    totalWords += d._meta?.words || countWords([d.title, d.thesis, ...(d.keyFactors || []), ...(d.takeaways || [])].map(toText).join(" "));

    const keys = [];
    extractTopicsFromDistil(d).filter(t => !hidden.has(t.key)).forEach((t, idx) => {
      keys.push(t.key);
      const weight = 1 + recency + Math.max(0, 0.3 - idx * 0.03);
      const cur = topicMap.get(t.key) || { key: t.key, label: renames[t.key] || t.topic, count: 0, score: 0, recentScore: 0, firstSeen: ts, lastSeen: ts };
      cur.count += 1;
      cur.score += weight;
      cur.recentScore += recency * (1 + Math.max(0, 0.3 - idx * 0.03));
      cur.firstSeen = Math.min(cur.firstSeen, ts);
      cur.lastSeen = Math.max(cur.lastSeen, ts);
      if (renames[t.key]) cur.label = renames[t.key];
      else if (t.topic.length > cur.label.length) cur.label = t.topic;
      topicMap.set(t.key, cur);
    });
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const id = keys[i] < keys[j] ? keys[i] + "|" + keys[j] : keys[j] + "|" + keys[i];
        co.set(id, (co.get(id) || 0) + 1);
      }
    }
  }

  const topics = [...topicMap.values()];
  const mostExplored = [...topics].sort((a, b) => b.score - a.score || b.count - a.count).slice(0, 8);
  const currentlyLearning = topics.filter(t => now - t.lastSeen <= 30 * DAY).sort((a, b) => b.recentScore - a.recentScore || b.lastSeen - a.lastSeen).slice(0, 8);
  const newTopics = topics.filter(t => now - t.firstSeen <= 14 * DAY).sort((a, b) => b.firstSeen - a.firstSeen || b.score - a.score).slice(0, 8);

  const topScore = Math.max(1, ...topics.map(t => t.score));
  const nodes = [...topics].sort((a, b) => b.score - a.score).slice(0, 18).map(t => ({
    ...t,
    radius: 10 + Math.min(18, (t.score / topScore) * 18)
  }));
  const nodeKeys = new Set(nodes.map(n => n.key));
  const edges = [...co.entries()]
    .map(([id, w]) => { const [a, b] = id.split("|"); return { a, b, w }; })
    .filter(e => nodeKeys.has(e.a) && nodeKeys.has(e.b))
    .sort((a, b) => b.w - a.w)
    .slice(0, 28);

  return {
    topicsCount: topics.length, distils: lib.length, totalWords,
    mostExplored, currentlyLearning, newTopics, nodes, edges,
    maxScore: Math.max(1, ...mostExplored.map(t => t.score)),
    maxRecent: Math.max(1, ...currentlyLearning.map(t => t.recentScore)),
    maxNew: Math.max(1, ...newTopics.map(t => t.score))
  };
}

/* ---------- Rendering ---------- */
let lastBrain = null;

function statCard(num, label) {
  return el("div", { className: "stat" }, [
    el("div", { className: "stat-num", textContent: num }),
    el("div", { className: "stat-label", textContent: label })
  ]);
}

function renderBrain() {
  const lib = getLib();
  const empty = lib.length === 0;
  $("brainEmpty").hidden = !empty;
  $("brainBody").hidden = empty;
  $("practiceCard").hidden = empty;
  $("askCard").hidden = empty;
  $("brainCount").textContent = lib.length ? lib.length + (lib.length === 1 ? " distil" : " distils") : "";
  if (empty) return;

  const b = lastBrain = computeBrain(lib);
  $("brainStats").replaceChildren(
    statCard(String(b.topicsCount), "Topics found"),
    statCard(String(b.distils), b.distils === 1 ? "Distil" : "Distils"),
    statCard(fmtDuration(estimateMinutes(b.totalWords)), "Content distilled"),
    statCard(String(b.newTopics.length), "New topics")
  );
  drawBrainMap(b);
  renderTopicList($("brainNow"), b.currentlyLearning, b.maxRecent, t => `${t.count}×`, "recentScore");
  renderTopicList($("brainTop"), b.mostExplored, b.maxScore, t => `${t.count} distil${t.count === 1 ? "" : "s"}`);
  renderTopicList($("brainNew"), b.newTopics, b.maxNew, () => "", "score", true);
  updatePracticeStatus();
}

function drawBrainMap(b) {
  const c = $("brainCanvas");
  const ctx = c.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth || 900, h = c.clientHeight || 340;
  c.width = Math.floor(w * dpr);
  c.height = Math.floor(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const small = w < 520;
  const scale = Math.min(1, w / 700);
  const nodes = b.nodes.slice(0, small ? 10 : 18).map(n => ({ ...n, radius: n.radius * (small ? Math.max(0.6, scale) : 1) }));
  if (!nodes.length) {
    ctx.fillStyle = "#8f90a3";
    ctx.font = "13px 'DM Sans', sans-serif";
    ctx.fillText("Save distils to grow your brain map.", 18, 32);
    return;
  }

  // Deterministic layout on a loose ellipse sized to the canvas, clamped inside it.
  const cx = w / 2, cy = h / 2;
  const rx = w * 0.34, ry = h * 0.32;
  nodes.forEach((n, i) => {
    const a = (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
    const jitter = ((i * 29) % 7 - 3) * 6;
    n.x = Math.max(48, Math.min(w - 48, cx + Math.cos(a) * (rx + jitter) * (0.78 + (i % 3) * 0.11)));
    n.y = Math.max(32, Math.min(h - 32, cy + Math.sin(a) * (ry + jitter) * (0.78 + ((i + 1) % 3) * 0.1)));
  });
  // Push overlapping nodes apart (deterministic), keeping room for labels.
  for (let pass = 0; pass < 80; pass++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], z = nodes[j];
        let dx = z.x - a.x, dy = z.y - a.y;
        const d = Math.hypot(dx, dy) || 0.01;
        const min = a.radius + z.radius + (small ? 24 : 34);
        if (d < min) {
          const push = (min - d) / 2;
          dx /= d; dy /= d;
          a.x -= dx * push; a.y -= dy * push;
          z.x += dx * push; z.y += dy * push;
        }
      }
    }
    nodes.forEach(n => {
      n.x = Math.max(44, Math.min(w - 44, n.x));
      n.y = Math.max(30, Math.min(h - 38, n.y));
    });
  }
  const byKey = new Map(nodes.map(n => [n.key, n]));

  b.edges.forEach(e => {
    const a = byKey.get(e.a), z = byKey.get(e.b);
    if (!a || !z) return;
    ctx.strokeStyle = "rgba(109,92,255,0.25)";
    ctx.lineWidth = Math.min(2.5, 0.6 + e.w * 0.6);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(z.x, z.y); ctx.stroke();
  });

  const now = Date.now();
  nodes.forEach(n => {
    const fresh = (now - (n.lastSeen || now)) / DAY <= 30;
    ctx.beginPath();
    ctx.fillStyle = fresh ? "rgba(53,198,214,0.18)" : "rgba(109,92,255,0.10)";
    ctx.arc(n.x, n.y, n.radius + 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.fillStyle = fresh ? "rgba(109,92,255,0.95)" : "rgba(130,110,210,0.55)";
    ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = fresh ? "rgba(53,198,214,0.55)" : "rgba(120,120,150,0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#ececf2";
    ctx.font = `600 ${small ? 10 : 11}px 'DM Sans', sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(n.label.length > 16 ? n.label.slice(0, 15) + "…" : n.label, n.x, n.y + n.radius + 12);
  });
}

function renderTopicList(wrap, items, max, rightText, scoreKey = "score", showNew = false) {
  wrap.replaceChildren();
  if (!items.length) {
    wrap.append(el("p", { className: "empty", textContent: "Nothing here yet." }));
    return;
  }
  items.forEach(t => {
    const pct = Math.max(8, Math.round((t[scoreKey] / max) * 100));
    wrap.append(el("div", { className: "topic-row" }, [
      el("button", { className: "topic-name", type: "button", textContent: t.label, title: "Rename or hide “" + t.label + "”", onclick: () => editTopic(t) }),
      el("div", { className: "topic-bar" }, [el("span", { style: `width:${pct}%` })]),
      showNew ? el("span", { className: "topic-new", textContent: "New" }) : el("span", { className: "topic-count", textContent: rightText(t) })
    ]));
  });
}

/* ---------- Topic editor (rename or hide) ---------- */
let editing = null;

function editTopic(t) {
  editing = t;
  $("topicName").value = t.label;
  $("topicDialog").showModal();
  $("topicName").select();
}

$("topicDialog").addEventListener("close", () => {
  const t = editing;
  editing = null;
  const action = $("topicDialog").returnValue;
  if (!t || (action !== "rename" && action !== "hide")) return;
  const prefs = getBrainPrefs();
  prefs.renames = prefs.renames || {};
  prefs.hidden = prefs.hidden || [];
  if (action === "hide") {
    if (!prefs.hidden.includes(t.key)) prefs.hidden.push(t.key);
  } else {
    const name = $("topicName").value.trim();
    if (!name) return;
    prefs.renames[t.key] = name;
  }
  setBrainPrefs(prefs);
  renderBrain();
});

/* ---------- Spaced repetition (SM-2) ---------- */
const srKey = (distilId, idx) => distilId + ":" + idx;
const srDefault = () => ({ due: 0, interval: 0, ease: 2.5, reps: 0 });

function srSchedule(card, quality) {
  let { ease, interval, reps } = { ...srDefault(), ...card };
  if (quality < 3) {
    reps = 0;
    interval = 0.007; // about ten minutes
  } else {
    if (reps === 0) interval = quality === 5 ? 3 : 1;
    else if (reps === 1) interval = quality === 5 ? 6 : 4;
    else interval = Math.round(interval * ease);
    reps += 1;
  }
  ease = Math.max(1.3, ease + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));
  return { due: Date.now() + interval * DAY, interval, ease, reps };
}

let practiceQueue = [];
let practicePos = 0;

function collectDueCards(limit = 20) {
  const sr = getSR(), now = Date.now(), due = [];
  for (const item of getLib()) {
    (item.data?.flashcards || []).forEach((card, idx) => {
      const key = srKey(item.id, idx);
      const s = sr[key] || srDefault();
      if ((s.due || 0) <= now) due.push({ key, item, idx, card, sr: s });
    });
  }
  due.sort((a, b) => (a.sr.due || 0) - (b.sr.due || 0));
  return due.slice(0, limit);
}

function updatePracticeStatus() {
  if (practiceQueue.length && practicePos < practiceQueue.length) return; // mid-session
  const n = collectDueCards(999).length;
  $("practiceStatus").textContent = n ? `${n} card${n === 1 ? "" : "s"} due` : "Nothing due";
}

function renderPracticeCard() {
  const out = $("practiceOut");
  out.replaceChildren();
  if (practicePos >= practiceQueue.length) {
    out.append(el("p", { className: "empty", textContent: "No more due cards. Nice work." }));
    practiceQueue = [];
    updatePracticeStatus();
    return;
  }
  const p = practiceQueue[practicePos];
  $("practiceStatus").textContent = `Card ${practicePos + 1} of ${practiceQueue.length} · ${p.item.data?.title || "Untitled"}`;

  const q = el("div", { className: "practice-card", textContent: "Q: " + (p.card.q || "") });
  const a = el("div", { className: "practice-card", textContent: "A: " + (p.card.a || ""), hidden: true });
  const controls = el("div", { className: "row", hidden: true });
  const show = el("button", { type: "button", className: "primary", textContent: "Show answer" });
  const rate = (quality, label) => el("button", {
    type: "button", textContent: label,
    onclick: () => {
      const sr = getSR();
      sr[p.key] = srSchedule(sr[p.key] || srDefault(), quality);
      setSR(sr);
      practicePos++;
      renderPracticeCard();
    }
  });
  controls.append(rate(0, "Again"), rate(3, "Hard"), rate(4, "Good"), rate(5, "Easy"));
  show.onclick = () => { a.hidden = false; controls.hidden = false; show.hidden = true; controls.querySelector("button")?.focus(); };
  out.append(q, a, el("div", { className: "row" }, [show]), controls);
  show.focus();
}

function startPractice() {
  practiceQueue = collectDueCards();
  practicePos = 0;
  if (!practiceQueue.length) {
    $("practiceOut").replaceChildren(el("p", { className: "empty", textContent: "No flashcards due right now. Save a distil with flashcards or come back later." }));
    $("practiceStatus").textContent = "Nothing due";
    return;
  }
  renderPracticeCard();
}

/* ---------- Ask your library ---------- */
async function askLibrary() {
  const q = $("askIn").value.trim();
  const out = $("askOut"), status = $("askStatus");
  out.replaceChildren();
  if (!q) { status.textContent = "Type a question."; return; }
  const lib = getLib();
  if (!lib.length) { status.textContent = "No saved distils yet."; return; }

  $("askGo").disabled = true;
  status.textContent = "Finding relevant distils...";
  try {
    const hits = await rankBySimilarity(q, lib, { k: 5 });
    if (!hits.length) { status.textContent = "No relevant distils found."; return; }

    const sources = hits.map((h, i) => {
      const d = h.item.data || {};
      return `Source ${i + 1}: ${d.title || "Untitled"}\nThesis: ${d.thesis || ""}\nKey factors: ${(d.keyFactors || []).slice(0, 8).map(toText).join(" | ")}\nTakeaways: ${(d.takeaways || []).slice(0, 5).map(toText).join(" | ")}`;
    });
    status.textContent = "Answering...";
    const answer = await ai("ask", `QUESTION:\n${q}\n\nSOURCES:\n\n${sources.join("\n\n")}`.slice(0, 38000));
    out.append(el("div", { className: "answer", textContent: answer || "No answer." }));
    out.append(el("div", { className: "source-list" }, hits.map((h, i) => el("div", { className: "source-row" }, [
      el("a", { href: "index.html#open=" + h.item.id, textContent: `Source ${i + 1}: ${h.item.data?.title || "Untitled"}` }),
      el("span", { className: "source-score", textContent: "relevance " + (h.score * 100).toFixed(0) + "%" })
    ]))));
    status.textContent = `Used ${hits.length} source${hits.length === 1 ? "" : "s"}.`;
  } catch (e) {
    status.textContent = "Ask failed: " + e.message;
  } finally {
    $("askGo").disabled = false;
  }
}

/* ---------- Wiring ---------- */
hooks.libraryChanged = renderBrain;

$("brainReset").onclick = () => {
  if (!confirm("Clear all topic renames and hidden topics?")) return;
  localStorage.removeItem("brainPrefs");
  renderBrain();
};
$("practiceGo").onclick = startPractice;
$("askGo").onclick = askLibrary;
$("askIn").addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) askLibrary(); });
$("askClear").onclick = () => { $("askIn").value = ""; $("askOut").replaceChildren(); $("askStatus").textContent = ""; };

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (lastBrain && !$("brainBody").hidden) drawBrainMap(lastBrain); }, 120);
});

renderBrain();
refreshAuth();
