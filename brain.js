/* Distil: brain.html page logic. Requires app.js. */
"use strict";

const DAY = 86400000;

/* ---------- Topic extraction ---------- */
function titleCase(s) {
  return s.split(" ").filter(Boolean).map(w => w.length <= 3 && w !== w.toLowerCase() ? w : w[0].toUpperCase() + w.slice(1)).join(" ");
}

// Words that carry no topic meaning on their own. They may still appear inside
// a phrase ("sales process"), but never become a topic by themselves.
const GENERIC_TOPIC = new Set("thing things stuff people person someone everyone anybody something anything way ways lot lots bit part parts point points idea ideas fact facts really actually basically simply maybe probably course video videos transcript transcripts".split(" "));
// Connectors glue words together in a title but are not part of a concept.
const CONNECTOR = new Set("without within between through across around about into over under after before during against toward towards upon per via versus vs".split(" "));

// Crude but stable plural fold so "objections" and "objection" share a key.
function singular(w) {
  if (w.length <= 3 || /\d/.test(w) || /(ss|us|is)$/.test(w)) return w;
  if (w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (/(ses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s")) return w.slice(0, -1);
  return w;
}

// Light stem so "pricing"/"price" and "handling"/"handle" compare equal.
function stem(w) {
  w = singular(w);
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

function topicTokens(key) {
  return [...new Set(normTopic(key).split(" ")
    .filter(w => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w))
    .map(singular))];
}

// Every parsed field of a distil, weighted by how deliberate it is. The brain
// should know everything that was consumed, not just the headline.
function distilSegments(d) {
  const segs = [];
  const push = (text, weight) => { text = toText(text || "").trim(); if (text) segs.push({ text, weight }); };
  push(d.title, 2.4);
  push(d.thesis, 2);
  (d.keyFactors || []).forEach(x => push(x, 1.5));
  (d.takeaways || []).forEach(x => push(x, 1.4));
  (d.signalMap || []).forEach(s => push([s.part, s.why, s.focus].filter(Boolean).join(" "), 1.2));
  (d.parts || []).forEach(p => push([p.title, p.summary, ...(p.keyPoints || [])].filter(Boolean).join(" "), 1.2));
  (d.flashcards || []).forEach(c => push([c.q, c.a].filter(Boolean).join(" "), 1));
  return segs;
}

// Ranks the terms of one distil across all of its fields. Phrases only form
// between words that were actually adjacent in the text, so "objections are
// questions" never becomes the fake topic "objections questions".
function distilTerms(d) {
  const scores = new Map(), snippets = new Map();
  for (const { text, weight } of distilSegments(d)) {
    const raw = normTopic(text).split(" ");
    const kept = [];
    raw.forEach((w, i) => {
      if (w.length > 2 && !STOP.has(w) && !GENERIC_TOPIC.has(w) && !/^\d+$/.test(w)) kept.push({ w, i });
    });
    kept.forEach(({ w, i }, k) => {
      scores.set(w, (scores.get(w) || 0) + weight);
      if (!snippets.has(w)) snippets.set(w, text);
      const nxt = kept[k + 1];
      if (nxt && nxt.i === i + 1 && !CONNECTOR.has(nxt.w)) {
        const term = w + " " + nxt.w;
        scores.set(term, (scores.get(term) || 0) + weight * 1.6);
        if (!snippets.has(term)) snippets.set(term, text);
      }
    });
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([term, score]) => ({ term, score, snippet: snippets.get(term) }));
}

/* ---------- Brain model ---------- */

// Finds the existing canonical topic a mention belongs to. Exact stem sets
// match first; otherwise a mention that is a subset of a longer one (sharing at
// least half its stems) folds into it. Deliberately conservative: related
// topics stay separate, only the same concept merges.
function findCanonical(tokens, canon) {
  const stems = [...new Set(tokens.map(stem))];
  const setKey = stems.slice().sort().join("|");
  if (canon.has(setKey)) return canon.get(setKey);
  let best = null;
  for (const t of canon.values()) {
    const inter = stems.filter(x => t.stems.has(x)).length;
    const union = new Set([...stems, ...t.stems]).size;
    const j = inter / union;
    const subset = inter === Math.min(stems.length, t.stems.size);
    if (subset && j >= 0.5 && (!best || j > best.j)) best = { t, j };
  }
  return best ? best.t : null;
}

function makeTopic(tokens, label) {
  return {
    key: tokens.join(" "), tokens, label, aliasScore: new Map(),
    count: 0, score: 0, recentScore: 0, primaryCount: 0,
    firstSeen: Infinity, lastSeen: 0, distilIds: new Set(),
    memory: null, past: [], children: new Map()
  };
}

function computeBrain(lib) {
  const now = Date.now();
  const prefs = getBrainPrefs();
  const hidden = new Set((prefs.hidden || []).map(normTopic));
  const renames = prefs.renames || {};
  const promoted = new Set((prefs.promoted || []).map(normTopic));
  const demoted = new Set((prefs.demoted || []).map(normTopic));
  const canon = new Map(); // sorted token set -> topic
  const topics = new Map(); // canonical key -> topic
  const distilKeys = []; // topic keys per distil, for the co-occurrence graph
  let totalWords = 0;

  const register = (tokens, label) => {
    const t = makeTopic(tokens, label);
    t.stems = new Set(tokens.map(stem));
    topics.set(t.key, t);
    canon.set([...t.stems].sort().join("|"), t);
    return t;
  };
  const bump = (t, idx, ts, recency, distilId) => {
    const w = 1 + recency + Math.max(0, 0.3 - idx * 0.03);
    t.count += 1;
    t.score += w;
    t.recentScore += recency * (1 + Math.max(0, 0.3 - idx * 0.03));
    t.firstSeen = Math.min(t.firstSeen, ts);
    t.lastSeen = Math.max(t.lastSeen, ts);
    t.distilIds.add(distilId);
    return w;
  };

  for (const item of lib) {
    const d = item.data || {};
    const ts = Number(item.id) || now;
    const recency = Math.pow(0.5, Math.max(0, (now - ts) / DAY) / 30);
    const from = d.title || "Untitled";
    totalWords += d._meta?.words || countWords([d.title, d.thesis, ...(d.keyFactors || []), ...(d.takeaways || [])].map(toText).join(" "));

    // Resolve this distil's mentions to canonical topics, strongest first,
    // keeping one mention per topic.
    const resolved = new Map();
    for (const m of distilTerms(d)) {
      const tokens = topicTokens(m.term);
      if (!tokens.length || tokens.every(x => GENERIC_TOPIC.has(x))) continue;
      const label = titleCase(m.term);
      const t = findCanonical(tokens, canon) || register(tokens, label);
      t.aliasScore.set(label, (t.aliasScore.get(label) || 0) + m.score);
      const prev = resolved.get(t.key);
      if (!prev || m.score > prev.score) resolved.set(t.key, { t, score: m.score, snippet: m.snippet });
    }
    const list = [...resolved.values()].sort((a, b) => b.score - a.score);
    const primary = list[0];
    if (!primary) continue;
    list.forEach((entry, idx) => {
      bump(entry.t, idx, ts, recency, item.id);
      if (idx === 0) entry.t.primaryCount += 1;
      // Memory overwrite: the latest distil that talks about a topic replaces
      // what the brain currently believes; the old belief becomes history.
      const mem = entry.t.memory;
      if (!mem || ts >= mem.at) {
        if (mem) entry.t.past = [mem, ...entry.t.past].slice(0, 5);
        entry.t.memory = { text: String(entry.snippet || "").slice(0, 160), at: ts, from };
      }
    });
    // Everything else from this distil becomes detail under its main subject.
    for (const { t } of list.slice(1)) {
      const c = primary.t.children.get(t.key) || { key: t.key, label: t.label, count: 0, score: 0 };
      c.count += 1;
      c.score += 1 + recency;
      if (t.label.length > c.label.length) c.label = t.label;
      primary.t.children.set(t.key, c);
    }
    distilKeys.push(list.map(x => x.t.key));
  }

  // Level: the brain consolidates. Recurring themes are topics; a one-off is
  // detail. User promotion/demotion overrides the automatic call.
  const levelOf = (t) => {
    if (hidden.has(t.key)) return "hidden";
    if (demoted.has(t.key)) return "micro";
    if (promoted.has(t.key)) return "topic";
    if (t.distilIds.size >= 2 && t.count >= 3) return "topic";
    if (t.primaryCount > 0 && lib.length <= 2) return "topic";
    return "micro";
  };

  const all = [...topics.values()].filter(t => !hidden.has(t.key)).map(t => {
    if (renames[t.key]) t.label = renames[t.key];
    else {
      // Most-seen alias wins; on a tie the more specific (longer) one does.
      const best = [...t.aliasScore.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0];
      if (best && best[0].length <= 48) t.label = best[0];
    }
    t.level = levelOf(t);
    t.distilCount = t.distilIds.size;
    return t;
  });

  // A tiny library has nothing recurring yet, so show its strongest themes
  // anyway instead of an empty brain. An explicit demotion always wins: the
  // floor must never resurrect a topic the user just pushed down.
  let mains = all.filter(t => t.level === "topic");
  if (mains.length < Math.min(3, all.length)) {
    const need = Math.min(3, all.length) - mains.length;
    all.filter(t => t.level === "micro" && !demoted.has(t.key)).sort((a, b) => b.score - a.score).slice(0, need)
      .forEach(t => { t.level = "topic"; t.provisional = true; });
    mains = all.filter(t => t.level === "topic");
  }
  const micros = all.filter(t => t.level === "micro");
  const topicIndex = new Map(all.map(t => [t.key, t]));
  brainTopics = topicIndex;

  // Attach each microtopic to its strongest parent for display, and give every
  // main topic its folded detail chips.
  const parentOf = new Map();
  for (const t of mains) {
    for (const c of t.children.values()) {
      const cur = parentOf.get(c.key);
      if (!cur || c.score > cur.score) parentOf.set(c.key, { parent: t.key, score: c.score });
    }
  }
  for (const t of mains) {
    t.micro = [...t.children.values()]
      .filter(c => parentOf.get(c.key)?.parent === t.key && topicIndex.get(c.key)?.level === "micro")
      .map(c => ({ ...c, label: topicIndex.get(c.key)?.label || c.label }))
      .sort((a, b) => b.score - a.score);
  }

  const mostExplored = [...mains].sort((a, b) => b.score - a.score || b.count - a.count).slice(0, 8);
  const currentlyLearning = mains.filter(t => now - t.lastSeen <= 30 * DAY).sort((a, b) => b.recentScore - a.recentScore || b.lastSeen - a.lastSeen).slice(0, 8);
  const newTopics = mains.filter(t => now - t.firstSeen <= 14 * DAY).sort((a, b) => b.firstSeen - a.firstSeen || b.score - a.score).slice(0, 8);

  // Co-occurrence only between topic-level nodes, so the graph stays meaningful
  // instead of becoming a hairball of every extracted word.
  const mainKeys = new Set(mains.map(t => t.key));
  const co = new Map();
  for (const keys of distilKeys) {
    const ks = keys.filter(k => mainKeys.has(k));
    for (let i = 0; i < ks.length; i++) {
      for (let j = i + 1; j < ks.length; j++) {
        const id = ks[i] < ks[j] ? ks[i] + "|" + ks[j] : ks[j] + "|" + ks[i];
        co.set(id, (co.get(id) || 0) + 1);
      }
    }
  }

  const topScore = Math.max(1, ...mains.map(t => t.score));
  const nodes = [...mains].sort((a, b) => b.score - a.score).slice(0, 12).map(t => ({
    ...t,
    radius: 9 + Math.min(16, (t.score / topScore) * 16)
  }));
  const nodeKeys = new Set(nodes.map(n => n.key));
  const edges = [...co.entries()]
    .map(([id, w]) => { const [a, b] = id.split("|"); return { a, b, w }; })
    .filter(e => nodeKeys.has(e.a) && nodeKeys.has(e.b))
    .sort((a, b) => b.w - a.w)
    .slice(0, 16);

  return {
    topicsCount: mains.length, microCount: micros.length,
    distils: lib.length, totalWords,
    mostExplored, currentlyLearning, newTopics, nodes, edges,
    maxScore: Math.max(1, ...mostExplored.map(t => t.score)),
    maxRecent: Math.max(1, ...currentlyLearning.map(t => t.recentScore)),
    maxNew: Math.max(1, ...newTopics.map(t => t.score))
  };
}

/* ---------- Rendering ---------- */
let lastBrain = null;
let brainTopics = new Map(); // canonical key -> topic, for chips and the editor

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
    statCard(String(b.topicsCount), "Topics"),
    statCard(String(b.microCount), "Microtopics"),
    statCard(String(b.distils), b.distils === 1 ? "Distil" : "Distils"),
    statCard(fmtDuration(estimateMinutes(b.totalWords)), "Content distilled")
  );
  drawBrainMap(b);
  renderTopicList($("brainNow"), b.currentlyLearning, b.maxRecent, t => `${t.count}×`, "recentScore");
  renderTopicList($("brainTop"), b.mostExplored, b.maxScore, t => `${t.distilCount} distil${t.distilCount === 1 ? "" : "s"}`);
  renderTopicList($("brainNew"), b.newTopics, b.maxNew, () => "", "score", true);
  updatePracticeStatus();
}

// Deterministic force layout: connected topics pull together, everything else
// pushes apart (label boxes included), so the map clusters by meaning and
// labels never collide or run off the canvas.
function layoutNodes(nodes, edges, w, h, small) {
  const cx = w / 2, cy = h / 2, n = nodes.length;
  // Each node is a box: the disc plus its label underneath.
  const half = nd => Math.max(nd.radius, (nd.lw || 0) / 2) + 6;
  const above = nd => nd.radius + 6;
  const below = nd => nd.radius + 24;

  nodes.forEach((node, i) => {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    node.x = cx + Math.cos(a) * w * 0.3;
    node.y = cy + Math.sin(a) * h * 0.3;
  });
  const byKey = new Map(nodes.map(x => [x.key, x]));

  const separate = () => {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = nodes[i], z = nodes[j];
        const ox = half(a) + half(z) - Math.abs(z.x - a.x);
        if (ox <= 0) continue;
        const oy = Math.min(a.y + below(a), z.y + below(z)) - Math.max(a.y - above(a), z.y - above(z));
        if (oy <= 0) continue;
        if (ox < oy) { const s = (z.x >= a.x ? 1 : -1) * ox / 2; a.x -= s; z.x += s; }
        else { const s = (z.y >= a.y ? 1 : -1) * oy / 2; a.y -= s; z.y += s; }
      }
    }
  };
  const clamp = () => nodes.forEach(nd => {
    nd.x = Math.max(half(nd), Math.min(w - half(nd), nd.x));
    nd.y = Math.max(above(nd), Math.min(h - below(nd), nd.y));
  });

  for (let it = 0; it < 220; it++) {
    separate();
    for (const e of edges) {
      const a = byKey.get(e.a), z = byKey.get(e.b);
      if (!a || !z) continue;
      const dx = z.x - a.x, dy = z.y - a.y;
      const d = Math.hypot(dx, dy) || 0.01;
      const target = a.radius + z.radius + (small ? 70 : 100);
      const pull = ((d - target) / d) * 0.012;
      a.x += dx * pull; a.y += dy * pull;
      z.x -= dx * pull; z.y -= dy * pull;
    }
    nodes.forEach(nd => {
      nd.x += (cx - nd.x) * 0.01;
      nd.y += (cy - nd.y) * 0.01;
    });
    clamp();
  }
  // Settle: separation only, so the pulls above can never leave overlaps behind.
  for (let it = 0; it < 60; it++) { separate(); clamp(); }

  // Spread: use the whole canvas. Scaling positions only widens gaps, so overlaps cannot return.
  const pad = 10;
  const minX = Math.min(...nodes.map(nd => nd.x - half(nd))), maxX = Math.max(...nodes.map(nd => nd.x + half(nd)));
  const minY = Math.min(...nodes.map(nd => nd.y - above(nd))), maxY = Math.max(...nodes.map(nd => nd.y + below(nd)));
  const bx = (minX + maxX) / 2, by = (minY + maxY) / 2;
  let fx = 2.4, fy = 2.4;
  for (const nd of nodes) {
    const dx = nd.x - bx, dy = nd.y - by;
    if (Math.abs(dx) > 1) fx = Math.min(fx, (w / 2 - pad - half(nd)) / Math.abs(dx));
    if (dy < -1) fy = Math.min(fy, (h / 2 - pad - above(nd)) / -dy);
    if (dy > 1) fy = Math.min(fy, (h / 2 - pad - below(nd)) / dy);
  }
  fx = Math.max(1, fx); fy = Math.max(1, fy);
  nodes.forEach(nd => {
    nd.x = w / 2 + (nd.x - bx) * fx;
    nd.y = h / 2 + (nd.y - by) * fy;
  });
  clamp();
}

const MAP = {
  fresh: "#ffd84d", old: "#7a6bff", outline: "#0d0d11",
  halo: "#0d0d11", ink: "#f3f0ff", dim: "#d2d1de", shadow: "rgba(0,0,0,0.65)"
};

function drawBrainMap(b) {
  const c = $("brainCanvas");
  const ctx = c.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth || 900;
  const small = w < 520;
  const scale = small ? Math.max(0.78, Math.min(1, w / 460)) : 1;
  const nodes = b.nodes.slice(0, small ? 8 : 12).map(n => ({ ...n, radius: Math.max(11, n.radius * scale) }));
  // Size the canvas to the map: a few topics should not float in a huge empty box.
  c.style.height = Math.round(Math.max(240, Math.min(small ? 420 : 400, 160 + nodes.length * (small ? 48 : 40)))) + "px";
  const h = c.clientHeight || 400;
  c.width = Math.floor(w * dpr);
  c.height = Math.floor(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!nodes.length) {
    ctx.fillStyle = "#9d9cae";
    ctx.font = "700 14px 'DM Sans', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Save a distil to grow your brain map.", w / 2, h / 2);
    return;
  }

  ctx.font = `700 ${small ? 11 : 12}px 'DM Sans', sans-serif`;
  nodes.forEach(n => {
    n.text = n.label.length > 18 ? n.label.slice(0, 17) + "…" : n.label;
    n.lw = ctx.measureText(n.text).width;
  });
  layoutNodes(nodes, b.edges, w, h, small);
  const byKey = new Map(nodes.map(n => [n.key, n]));

  // Edges first: curved links, heavier where two topics keep appearing together.
  b.edges.forEach((e, i) => {
    const a = byKey.get(e.a), z = byKey.get(e.b);
    if (!a || !z) return;
    const dx = z.x - a.x, dy = z.y - a.y, len = Math.hypot(dx, dy) || 1;
    const bend = (i % 2 ? 1 : -1) * Math.min(28, len * 0.12);
    const mx = (a.x + z.x) / 2 - (dy / len) * bend;
    const my = (a.y + z.y) / 2 + (dx / len) * bend;
    ctx.strokeStyle = `rgba(160,150,255,${Math.min(0.65, 0.22 + e.w * 0.08)})`;
    ctx.lineWidth = Math.min(3, 1.2 + e.w * 0.5);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(mx, my, z.x, z.y); ctx.stroke();
  });

  const now = Date.now();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  nodes.forEach(n => {
    const fresh = (now - (n.lastSeen || now)) / DAY <= 30;
    const hot = n.score / Math.max(1, b.maxScore);
    // Hard offset shadow, flat fill, thick outline: a sticker, not a glow.
    ctx.beginPath(); ctx.fillStyle = MAP.shadow; ctx.arc(n.x + 3, n.y + 3, n.radius, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.fillStyle = fresh ? MAP.fresh : MAP.old; ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 2.5; ctx.strokeStyle = MAP.outline; ctx.stroke();

    // Microtopic satellites: the detail folded underneath, hinted not listed.
    const satellites = Math.min(3, n.micro?.length || 0);
    for (let s = 0; s < satellites; s++) {
      const a = -Math.PI / 2 + (s - (satellites - 1) / 2) * 0.9;
      ctx.beginPath();
      ctx.fillStyle = "#fff";
      ctx.arc(n.x + Math.cos(a) * (n.radius + 8), n.y + Math.sin(a) * (n.radius + 8), 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = MAP.outline; ctx.stroke();
    }

    // Label with a dark halo so it stays legible over links.
    ctx.font = `700 ${small ? 11 : 12}px 'DM Sans', sans-serif`;
    const ly = n.y + n.radius + 14;
    ctx.lineWidth = 4; ctx.strokeStyle = MAP.halo; ctx.strokeText(n.text, n.x, ly);
    ctx.fillStyle = hot > 0.55 ? MAP.ink : MAP.dim; ctx.fillText(n.text, n.x, ly);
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
    const row = el("div", { className: "topic-row" }, [
      el("button", { className: "topic-name", type: "button", textContent: t.label, title: "Rename, hide, or promote “" + t.label + "”", onclick: () => editTopic(t) }),
      el("div", { className: "topic-bar" }, [el("span", { style: `width:${pct}%` })]),
      showNew ? el("span", { className: "topic-new", textContent: "New" }) : el("span", { className: "topic-count", textContent: rightText(t) })
    ]);
    const detail = [];
    if (t.memory) {
      detail.push(el("div", {
        className: "topic-memory", textContent: t.memory.text,
        title: `Latest context, from “${t.memory.from}”`
      }));
    }
    if (t.micro && t.micro.length) {
      const chips = t.micro.slice(0, 5).map(c =>
        el("button", {
          className: "micro-chip", type: "button", textContent: c.label,
          title: `${c.label} · seen ${c.count}× under this topic`,
          onclick: () => editTopic(brainTopics.get(c.key) || { key: c.key, label: c.label, level: "micro" })
        }));
      if (t.micro.length > 5) chips.push(el("span", { className: "micro-chip more", textContent: "+" + (t.micro.length - 5) }));
      detail.push(el("div", { className: "micro-row" }, chips));
    }
    if (detail.length) row.append(el("div", { className: "topic-detail" }, detail));
    wrap.append(row);
  });
}

/* ---------- Topic editor (rename, hide, promote) ---------- */
let editing = null;

function editTopic(t) {
  editing = t;
  $("topicName").value = t.label;
  $("topicPromoteBtn").textContent = t.level === "topic" ? "Demote to microtopic" : "Promote to topic";
  const mem = $("topicMemory");
  mem.replaceChildren();
  if (t.memory) {
    mem.append(el("div", { className: "now", textContent: "Current memory: " + t.memory.text }));
    mem.append(el("div", { textContent: `Learned from “${t.memory.from}”.` }));
    (t.past || []).slice(0, 2).forEach(p => mem.append(el("div", { textContent: "Earlier: " + p.text })));
  }
  $("topicDialog").showModal();
  $("topicName").select();
}

$("topicDialog").addEventListener("close", () => {
  const t = editing;
  editing = null;
  const action = $("topicDialog").returnValue;
  if (!t || !["rename", "hide", "promote"].includes(action)) return;
  const prefs = getBrainPrefs();
  prefs.renames = prefs.renames || {};
  prefs.hidden = prefs.hidden || [];
  prefs.promoted = prefs.promoted || [];
  prefs.demoted = prefs.demoted || [];
  const same = (a, b) => normTopic(a) === normTopic(b);
  const drop = (arr, k) => arr.filter(x => !same(x, k));
  const add = (arr, k) => (arr.some(x => same(x, k)) ? arr : [...arr, k]);
  if (action === "hide") {
    prefs.hidden = add(prefs.hidden, t.key);
  } else if (action === "promote") {
    if (t.level === "topic") {
      prefs.promoted = drop(prefs.promoted, t.key);
      prefs.demoted = add(prefs.demoted, t.key);
    } else {
      prefs.demoted = drop(prefs.demoted, t.key);
      prefs.promoted = add(prefs.promoted, t.key);
    }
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
  if (!confirm("Clear all topic edits (renames, hidden, promoted)?")) return;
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
