/* Distil: index.html page logic. Requires app.js. */
"use strict";

let current = null; // the distil currently on screen

/* ---------- Input meta ---------- */
function updateMeta() {
  const t = $("in").value.trim();
  const words = countWords(t);
  $("charMeta").textContent = t.length ? t.length.toLocaleString() + " characters" : "Ready when you are";
  const badge = $("contextBadge");
  if (!t.length) {
    badge.textContent = "No input yet";
    badge.className = "context-badge muted";
    return;
  }
  badge.textContent = `${words.toLocaleString()} words · ${fmtDuration(estimateMinutes(words))} · ${tierLabel(tierFor(words))}`;
  badge.className = "context-badge";
}

/* ---------- Progress panel ---------- */
const prog = {
  active: false, timer: null, started: 0, totalParts: 0, doneParts: 0, stageId: null,
  stages: [], defs: [],

  start({ tier, willChunk }) {
    this.active = true;
    this.started = Date.now();
    this.totalParts = 0;
    this.doneParts = 0;
    this.stageId = null;
    const longish = tier === "long" || tier === "medium" || willChunk;
    const deep = tier === "long";
    this.defs = [
      { id: "parse", label: "Parse", weight: 5 },
      { id: "read", label: "Read parts", weight: longish ? 35 : 10 },
      { id: "outline", label: "Outline", weight: longish ? 15 : 0 },
      { id: "distil", label: "Distil", weight: deep ? 20 : (longish ? 30 : 75) },
      { id: "critique", label: "Critique", weight: deep ? 15 : 0 },
      { id: "render", label: "Render", weight: 10 }
    ].filter(s => s.weight > 0);
    this.stages = this.defs.map(d => ({ ...d, state: "pending" }));

    $("progress").hidden = false;
    $("progress").classList.remove("fail");
    $("progTitle").textContent = "Preparing...";
    $("progPct").textContent = "0%";
    $("progFill").style.width = "0%";
    $("progCount").textContent = "";
    $("progModel").textContent = "";
    $("progTime").textContent = "0s";
    this.renderSteps();
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      $("progTime").textContent = Math.round((Date.now() - this.started) / 1000) + "s";
    }, 250);
    this.draw(0);
  },

  renderSteps() {
    $("progSteps").replaceChildren(...this.stages.map(s =>
      el("li", { className: "step " + s.state, id: "step-" + s.id }, [
        el("span", { className: "step-dot" }),
        el("span", { className: "step-label", textContent: s.label })
      ])
    ));
  },

  setStage(id, label, note) {
    this.stageId = id;
    const idx = sid => this.defs.findIndex(d => d.id === sid);
    this.stages.forEach(s => {
      if (s.state === "done" || s.state === "skip") return;
      s.state = s.id === id ? "active" : (idx(s.id) < idx(id) ? "done" : "pending");
    });
    const cur = this.stages.find(s => s.id === id);
    if (cur) { cur.state = "active"; if (label) cur.label = label; }
    $("progTitle").textContent = note || label || "Working...";
    this.renderSteps();
    this.syncPct();
  },

  doneStage(id) { this.mark(id, "done"); },
  skipStage(id) { this.mark(id, "skip"); },
  mark(id, state) {
    const s = this.stages.find(x => x.id === id);
    if (s) s.state = state;
    this.renderSteps();
    this.syncPct();
  },

  setPartsTotal(n) { this.totalParts = n; this.doneParts = 0; this.syncCount(); this.syncPct(); },
  tickPart() {
    this.doneParts++;
    this.syncCount();
    this.syncPct();
    this.draw(this.doneParts / Math.max(1, this.totalParts));
  },
  syncCount() {
    if (this.stageId === "read" && this.totalParts > 0) $("progCount").textContent = `${this.doneParts}/${this.totalParts} parts`;
    else if (this.stageId === "distil") $("progCount").textContent = "synthesising";
  },
  note(t) {
    if (this.active && t && (this.stageId === "read" || this.stageId === "distil")) $("progTitle").textContent = t;
  },
  model(m) { if (m) $("progModel").textContent = "model: " + m; },

  syncPct() {
    let pct = 0;
    for (const s of this.stages) {
      if (s.state === "done" || s.state === "skip") pct += s.weight;
      else if (s.state === "active") {
        pct += s.id === "read" && this.totalParts > 0 ? s.weight * (this.doneParts / this.totalParts) : s.weight * 0.35;
      }
    }
    pct = Math.min(99, Math.round(pct));
    $("progPct").textContent = pct + "%";
    $("progFill").style.width = pct + "%";
  },

  finish() {
    this.stages.forEach(s => { if (s.state !== "skip") s.state = "done"; });
    this.renderSteps();
    $("progPct").textContent = "100%";
    $("progFill").style.width = "100%";
    $("progTitle").textContent = "Done.";
    $("progCount").textContent = "";
    clearInterval(this.timer);
    this.timer = null;
    this.active = false;
    this.draw(1, true);
    setTimeout(() => { if (!this.active) $("progress").hidden = true; }, 900);
  },

  fail(msg) {
    clearInterval(this.timer);
    this.timer = null;
    this.active = false;
    $("progress").classList.add("fail");
    $("progTitle").textContent = msg || "Failed.";
  },

  // Decorative node graph that fills in as parts are read.
  draw(fraction, done) {
    const c = $("progCanvas");
    if (!c) return;
    const ctx = c.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth || 900, h = c.clientHeight || 72;
    if (c.width !== Math.floor(w * dpr)) { c.width = Math.floor(w * dpr); c.height = Math.floor(h * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, "rgba(109,92,255,0.10)");
    g.addColorStop(1, "rgba(53,198,214,0.08)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const n = Math.max(6, Math.min(42, Math.round(6 + fraction * 36)));
    const pts = [];
    for (let i = 0; i < n; i++) {
      pts.push({
        x: 18 + (i / Math.max(1, n - 1)) * (w - 36) + (reduce ? 0 : Math.sin(i * 1.7) * 6),
        y: 18 + ((i * 37) % Math.max(1, h - 36)) + (reduce ? 0 : Math.cos(i * 1.3) * 4)
      });
    }
    ctx.strokeStyle = "rgba(109,92,255,0.22)";
    ctx.lineWidth = 1;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const dist = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
        if (dist < 90) {
          ctx.globalAlpha = (1 - dist / 90) * 0.55;
          ctx.beginPath(); ctx.moveTo(pts[i].x, pts[i].y); ctx.lineTo(pts[j].x, pts[j].y); ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
    pts.forEach((p, i) => {
      const active = done || i / Math.max(1, pts.length - 1) <= fraction;
      ctx.beginPath();
      ctx.fillStyle = active ? (i % 3 === 0 ? "rgba(53,198,214,0.95)" : "rgba(141,124,255,0.95)") : "rgba(90,90,110,0.55)";
      ctx.arc(p.x, p.y, active ? 2.8 : 2.1, 0, Math.PI * 2);
      ctx.fill();
      if (active && !reduce) {
        ctx.beginPath();
        ctx.fillStyle = "rgba(109,92,255,0.10)";
        ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }
};
hooks.status = t => prog.note(t);
hooks.aiNote = t => { if ($("progModel")) $("progModel").textContent = t; };
hooks.aiModel = m => prog.model(m);

/* ---------- Pipeline ---------- */
function chunk(t, words = 2200) {
  const w = t.split(/\s+/), out = [];
  for (let i = 0; i < w.length; i += words) out.push(w.slice(i, i + words).join(" "));
  return out;
}

// Reads a long transcript in parts, one at a time: parallel calls queue behind
// each other on the free tier, so sequential workers finish more reliably.
async function compress(text) {
  const parts = chunk(text), out = new Array(parts.length);
  prog.setPartsTotal(parts.length);
  let next = 0, done = 0;
  async function worker() {
    while (next < parts.length) {
      const i = next++;
      setStatus(`Reading part ${i + 1} of ${parts.length}...`);
      out[i] = await ai("extract", parts[i]);
      done++;
      prog.tickPart();
      setStatus(`Reading part ${Math.min(done + 1, parts.length)} of ${parts.length}...`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(1, parts.length) }, worker));
  return out.map((o, i) => `[Part ${i + 1}]\n${o}`).join("\n");
}

const MATH_SYMBOLS = [
  ["rightarrow", "→"], ["leftarrow", "←"], ["leftrightarrow", "↔"],
  ["Rightarrow", "⇒"], ["Leftarrow", "⇐"], ["Leftrightarrow", "⇔"],
  ["uparrow", "↑"], ["downarrow", "↓"], ["times", "×"], ["cdot", "·"],
  ["approx", "≈"], ["neq", "≠"], ["leq", "≤"], ["geq", "≥"], ["pm", "±"]
];
// Models sometimes emit LaTeX fragments; turn the common ones into plain symbols.
function normalizeSymbols(s) {
  if (typeof s !== "string") return s;
  let out = s;
  for (const [name, sym] of MATH_SYMBOLS) out = out.split(`$\\${name}$`).join(sym).split(`\\${name}`).join(sym);
  return out.replace(/\\%/g, "%").replace(/\$\s*([^$]+?)\s*\$/g, "$1");
}
function cleanResult(v) {
  if (Array.isArray(v)) return v.map(cleanResult);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, cleanResult(val)]));
  return normalizeSymbols(v);
}
function parseJSON(raw) {
  if (!raw || typeof raw !== "string") throw new Error("empty model response");
  const s = raw.replace(/```json|```/g, "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("model did not return JSON");
  return cleanResult(JSON.parse(s.slice(a, b + 1)));
}

function finalInput(notes, outline) {
  if (!outline) return notes;
  const head =
    `THESIS THREAD:\n${outline.thesisThread || ""}\n\n` +
    `MUST KEEP:\n${(outline.mustKeep || []).map(x => "- " + toText(x)).join("\n")}\n\n` +
    `SIGNAL MAP:\n${(outline.signalMap || []).map(s => `- [${s.value || "?"}] ${s.part || ""}: ${s.why || ""} ${s.focus ? "(focus: " + s.focus + ")" : ""}`).join("\n")}\n\nNOTES:\n`;
  return head + notes.slice(0, Math.max(0, 18000 - head.length));
}

async function distil() {
  const t = $("in").value.trim();
  setErr("");
  if (t.length < 300) return setErr("Paste a longer transcript (at least a few paragraphs).");
  $("go").disabled = true;

  const words = countWords(t);
  const tier = tierFor(words);
  const willChunk = t.length > 14000;
  const lens = $("lens").value || "standard";

  try {
    prog.start({ tier, willChunk });
    prog.setStage("parse", "Parse", `Parsing ${words.toLocaleString()} words...`);
    await sleep(60);

    let notes = t;
    if (willChunk) {
      prog.setStage("read", "Read parts", "Reading transcript in parts...");
      notes = await compress(t);
      // Keep the full arc: re-compress rather than truncating the tail, which
      // would silently drop the end of a multi-hour video.
      while (notes.length > 15000) {
        setStatus("Condensing notes further...");
        notes = await compress(notes);
      }
      prog.doneStage("read");
    } else {
      prog.skipStage("read");
    }

    // The outline improves quality but is not required, so failures are tolerated.
    let outline = null;
    if (tier === "long" || tier === "medium" || willChunk) {
      prog.setStage("outline", "Outline", "Mapping the signal...");
      try {
        outline = parseJSON(await ai("outline", notes, tier));
        prog.doneStage("outline");
      } catch {
        prog.skipStage("outline");
      }
    } else {
      prog.skipStage("outline");
    }

    prog.setStage("distil", "Distil", `Distilling (${tierLabel(tier).toLowerCase()})...`);
    setStatus(`Distilling the key ideas (${tierLabel(tier).toLowerCase()})...`);
    const input = finalInput(notes, outline);
    const split = tier === "long";
    let j = parseJSON(await ai("final", input, tier, lens, split ? "core" : undefined));

    // A long distil is three independent calls (core / map / cards), each with
    // its own serverless time budget. A failed part keeps the others.
    if (split) {
      const merge = (extra) => {
        if (!extra) return;
        for (const [k, v] of Object.entries(extra)) {
          if (k !== "reasoning" && v != null) j[k] = v;
        }
      };
      for (const part of ["map", "cards"]) {
        try {
          setStatus(part === "map" ? "Mapping the signal..." : "Writing flashcards...");
          merge(parseJSON(await ai("final", input, tier, lens, part)));
        } catch (e) {
          setStatus(`${part} pass failed (${e.message}); keeping the rest.`);
        }
      }
    }
    if (outline && Array.isArray(outline.signalMap) && !Array.isArray(j.signalMap)) j.signalMap = outline.signalMap;

    // Long inputs get an editor pass; failure keeps the first draft. A revise
    // verdict re-runs only the core part, so the map and cards survive.
    if (tier === "long") {
      prog.setStage("critique", "Critique", "Checking quality...");
      try {
        const critique = parseJSON(await ai("critique", `SOURCE NOTES (excerpt):\n${notes.slice(0, 12000)}\n\nDRAFT DISTIL:\n${JSON.stringify(j)}`, tier));
        if (critique && critique.verdict === "revise") {
          setStatus("Refining the summary...");
          prog.setStage("critique", "Critique", "Refining weak spots...");
          const feedback =
            `EDITOR FEEDBACK (fix these, keep schema identical):\n` +
            `Issues: ${(critique.issues || []).join(" | ")}\n` +
            `Fixes: ${(critique.fixes || []).join(" | ")}\n` +
            `Missing: ${(critique.missing || []).join(" | ")}`;
          const draft = JSON.stringify({ title: j.title, thesis: j.thesis, keyFactors: j.keyFactors, takeaways: j.takeaways });
          const revised = parseJSON(await ai("final", input.slice(0, 12000) + "\n\n" + feedback + "\n\nDRAFT:\n" + draft, tier, lens, "core"));
          if (revised) {
            for (const k of ["title", "thesis", "keyFactors", "takeaways"]) if (revised[k]) j[k] = revised[k];
          }
        }
        prog.doneStage("critique");
      } catch {
        prog.skipStage("critique");
      }
    } else {
      prog.skipStage("critique");
    }

    delete j.reasoning;
    j._meta = { tier, words, minutes: estimateMinutes(words), lens };
    showDistil(j);
    prog.setStage("render", "Render", "Rendering...");
    prog.finish();
    setStatus("");
    $("result").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    prog.fail("Failed.");
    setErr("Failed: " + e.message);
    setStatus("");
  } finally {
    $("go").disabled = false;
  }
}

/* ---------- Rendering ---------- */
function list(tag, items, cls) {
  return el(tag, { className: cls || "" }, (items || []).map(x => el("li", { textContent: toText(x) })));
}
function card(label, body, titleText) {
  const kids = [el("div", { className: "card-label", textContent: label })];
  if (titleText) kids.push(el("h3", { className: "summary-title", textContent: titleText }));
  kids.push(body);
  return el("section", { className: "card" }, kids);
}

function showDistil(j) {
  current = j;
  render(j);
}

function renderSignalMap(map) {
  const wrap = el("div", { className: "signal" });
  map.forEach(s => {
    const v = String(s.value || "medium").toLowerCase();
    const level = v === "high" ? "high" : v === "low" ? "low" : "medium";
    wrap.append(el("div", { className: "signal-row" }, [
      el("span", { className: "signal-badge " + level, textContent: level === "high" ? "High value" : level === "low" ? "Low value" : "Medium" }),
      el("div", {}, [
        el("p", { className: "signal-part", textContent: s.part || "Part" }),
        el("p", { className: "signal-why", textContent: s.why || s.focus || "" })
      ])
    ]));
  });
  return card("Signal map", wrap);
}

function renderParts(parts) {
  const wrap = el("div", { className: "parts" });
  parts.forEach((p, idx) => {
    const head = el("div", { className: "part-head" }, [el("p", { className: "part-title", textContent: p.title || `Part ${idx + 1}` })]);
    if (p.range) head.append(el("span", { className: "part-range", textContent: p.range }));
    const part = el("div", { className: "part" }, [head]);
    if (p.summary) part.append(el("p", { className: "part-summary", textContent: p.summary }));
    if (Array.isArray(p.keyPoints) && p.keyPoints.length) part.append(list("ul", p.keyPoints, "part-points"));
    wrap.append(part);
  });
  return card("Part-by-part breakdown", wrap);
}

function renderFlashcards(cards) {
  const grid = el("div", { className: "fc" });
  cards.forEach((c, idx) => {
    const tag = el("div", { className: "flash-tag", textContent: "Question" });
    const text = el("div", { className: "flash-text", textContent: c.q });
    const hint = el("div", { className: "flash-hint", textContent: "Tap to flip" });
    const f = el("button", { className: "flash", type: "button", "aria-label": "Flashcard " + (idx + 1) }, [tag, text, hint]);
    let shown = false;
    f.onclick = () => {
      shown = !shown;
      tag.textContent = shown ? "Answer" : "Question";
      text.textContent = shown ? c.a : c.q;
      hint.textContent = shown ? "Tap to show question" : "Tap to flip";
      f.classList.toggle("a", shown);
    };
    grid.append(f);
  });
  return card("Flashcards", el("div", {}, [grid, el("p", { className: "hint", textContent: "Tap a card to reveal the answer." })]));
}

function render(j) {
  const r = $("result");
  r.replaceChildren();
  const meta = j._meta || {};

  r.append(el("div", { className: "result-header" }, [
    el("h2", { textContent: "Your distil" }),
    el("p", { textContent: "The highest-value ideas from this transcript." })
  ]));

  const metaLine = el("div", { className: "meta-line" });
  if (meta.words) metaLine.append(el("span", { className: "meta-pill", textContent: `${Number(meta.words).toLocaleString()} words` }));
  if (meta.minutes) metaLine.append(el("span", { className: "meta-pill", textContent: fmtDuration(meta.minutes) }));
  if (meta.tier) metaLine.append(el("span", { className: "meta-pill", textContent: tierLabel(meta.tier) }));
  if (meta.lens && meta.lens !== "standard") metaLine.append(el("span", { className: "meta-pill", textContent: "Lens: " + meta.lens.replace("_", " ") }));
  const summary = el("div", {}, [el("p", { className: "thesis", textContent: j.thesis || "" })]);
  if (metaLine.childNodes.length) summary.append(metaLine);
  r.append(card("Summary", summary, j.title || "Untitled"));

  r.append(card("Key factors", list("ol", j.keyFactors)));
  r.append(card("Takeaways", list("ul", j.takeaways)));
  if (Array.isArray(j.signalMap) && j.signalMap.length) r.append(renderSignalMap(j.signalMap));
  if (Array.isArray(j.parts) && j.parts.length) r.append(renderParts(j.parts));
  if (Array.isArray(j.flashcards) && j.flashcards.length) r.append(renderFlashcards(j.flashcards));

  const hasCards = Array.isArray(j.flashcards) && j.flashcards.length > 0;
  r.append(el("div", { className: "actions-bar" }, [
    el("button", { textContent: "Save to library", type: "button", className: "primary", onclick: saveIt }),
    el("button", { textContent: "Copy summary", type: "button", onclick: copyIt }),
    el("button", { textContent: "Export Markdown", type: "button", onclick: exportMD }),
    ...(hasCards ? [el("button", { textContent: "Export Anki CSV", type: "button", onclick: exportAnki })] : []),
    el("span", { className: "save-note", id: "saveNote", role: "status" })
  ]));

  const related = el("div");
  r.append(related);
  renderRelated(j, related).catch(() => {});
}

async function renderRelated(j, wrap) {
  const lib = getLib().filter(x => (x.data?.title || "") !== (j.title || ""));
  if (!lib.length) return;
  const hits = await rankBySimilarity(distilText(j), lib, { min: 0.35, k: 3, keywordMin: 0.15 });
  if (!hits.length) return;
  const rows = hits.map(h => {
    const d = h.item.data || {};
    return el("div", { className: "source-row" }, [
      el("a", { href: "#", textContent: d.title || "Untitled", onclick: e => { e.preventDefault(); openDistil(d); } }),
      el("span", { className: "source-score", textContent: "similarity " + (h.score * 100).toFixed(0) + "%" })
    ]);
  });
  wrap.replaceChildren(el("section", { className: "card" }, [
    el("div", { className: "card-label", textContent: "Related in your library" }),
    el("div", { className: "source-list" }, rows)
  ]));
}

function openDistil(d) {
  showDistil(d);
  window.scrollTo({ top: $("result").offsetTop - 80, behavior: "smooth" });
}

/* ---------- Copy and export ---------- */
function flash(text) {
  const n = $("saveNote");
  if (!n) return;
  n.textContent = text;
  setTimeout(() => { if (n.textContent === text) n.textContent = ""; }, 2000);
}

function asText(j) {
  let out = `${j.title || "Untitled"}\n\n${j.thesis || ""}\n\nKEY FACTORS\n` +
    (j.keyFactors || []).map((x, i) => `${i + 1}. ${toText(x)}`).join("\n") +
    `\n\nTAKEAWAYS\n` + (j.takeaways || []).map(x => `- ${toText(x)}`).join("\n");
  if (Array.isArray(j.parts) && j.parts.length) {
    out += `\n\nPART-BY-PART BREAKDOWN\n` + j.parts.map((p, i) => {
      const head = `${i + 1}. ${p.title || "Part " + (i + 1)}${p.range ? " (" + p.range + ")" : ""}`;
      const sum = p.summary ? `\n   ${p.summary}` : "";
      const pts = Array.isArray(p.keyPoints) ? "\n" + p.keyPoints.map(k => `   - ${toText(k)}`).join("\n") : "";
      return head + sum + pts;
    }).join("\n");
  }
  return out;
}
function copyIt() {
  if (!current) return;
  navigator.clipboard.writeText(asText(current)).then(() => flash("Copied.")).catch(() => flash("Copy failed."));
}

function downloadBlob(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
function slug(s) {
  return String(s || "distil").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "distil";
}

function exportMD() {
  if (!current) return;
  const j = current, m = j._meta;
  let md = "# " + (j.title || "Untitled") + "\n\n";
  if (j.thesis) md += "> " + j.thesis + "\n\n";
  if (m) md += "*" + (m.words || 0).toLocaleString() + " words · " + fmtDuration(m.minutes || 0) + " · " + tierLabel(m.tier || "short") + (m.lens && m.lens !== "standard" ? " · lens: " + m.lens : "") + "*\n\n";
  if (j.keyFactors?.length) md += "## Key factors\n\n" + j.keyFactors.map((x, i) => `${i + 1}. ${toText(x)}`).join("\n") + "\n\n";
  if (j.takeaways?.length) md += "## Takeaways\n\n" + j.takeaways.map(x => `- ${toText(x)}`).join("\n") + "\n\n";
  if (j.signalMap?.length) md += "## Signal map\n\n" + j.signalMap.map(s => `- **${String(s.value || "").toUpperCase()}** — ${s.part || ""}: ${s.why || ""}`).join("\n") + "\n\n";
  if (j.parts?.length) {
    md += "## Part-by-part breakdown\n\n";
    j.parts.forEach((p, i) => {
      md += "### " + (p.title || "Part " + (i + 1)) + (p.range ? " (" + p.range + ")" : "") + "\n\n";
      if (p.summary) md += p.summary + "\n\n";
      (p.keyPoints || []).forEach(k => { md += "- " + toText(k) + "\n"; });
      md += "\n";
    });
  }
  if (j.flashcards?.length) md += "## Flashcards\n\n" + j.flashcards.map(c => `- **Q:** ${c.q}\n  - **A:** ${c.a}`).join("\n") + "\n";
  downloadBlob(slug(j.title) + ".md", md, "text/markdown;charset=utf-8");
}

const csvCell = s => '"' + String(s ?? "").replace(/"/g, '""') + '"';
function exportAnki() {
  const cards = current?.flashcards;
  if (!Array.isArray(cards) || !cards.length) return;
  const rows = cards.map(c => [csvCell(c.q), csvCell(c.a), csvCell(current.title || "Distil")].join(","));
  downloadBlob(slug(current.title) + "-anki.csv", rows.join("\n"), "text/csv;charset=utf-8");
}

/* ---------- Library ---------- */
function saveIt() {
  if (!current) return;
  const item = { id: Date.now(), data: current };
  setLib([item, ...getLib()]);
  drawLib();
  cloudSave(item);
  flash("Saved to your library.");
}

function removeFromLibrary(id) {
  setLib(getLib().filter(x => x.id !== id));
  drawLib();
  cloudDelete(id);
}

function drawLib() {
  const l = getLib();
  $("libEmpty").hidden = l.length > 0;
  $("libCount").textContent = l.length ? l.length + (l.length === 1 ? " item" : " items") : "";
  $("lib").replaceChildren(...l.map(s => {
    const date = new Date(s.id);
    return el("li", {}, [
      el("div", { className: "lib-item" }, [
        el("a", { textContent: s.data.title || "Untitled", href: "#", onclick: e => { e.preventDefault(); openDistil(s.data); } }),
        ...(isNaN(date) ? [] : [el("small", { textContent: date.toLocaleDateString() })])
      ]),
      el("button", { className: "x", type: "button", textContent: "Remove", "aria-label": "Remove " + (s.data.title || "Untitled"), onclick: () => removeFromLibrary(s.id) })
    ]);
  }));
}
hooks.libraryChanged = drawLib;

function exportLib() {
  const payload = { version: 2, exportedAt: new Date().toISOString(), sets: getLib(), brainPrefs: getBrainPrefs() };
  downloadBlob("distil-library.json", JSON.stringify(payload, null, 2), "application/json");
}

async function importLib(file) {
  try {
    const raw = JSON.parse(await file.text());
    const incoming = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.sets) ? raw.sets : null);
    if (!incoming) throw new Error("Invalid backup file");
    const merged = getLib();
    const seen = new Set(merged.map(s => String(s.id)));
    for (const s of incoming) {
      if (!s || !s.data || typeof s.data !== "object") continue;
      const id = s.id && !seen.has(String(s.id)) ? s.id : Date.now() + Math.floor(Math.random() * 10000);
      if (!seen.has(String(id))) { merged.push({ id, data: s.data }); seen.add(String(id)); }
    }
    setLib(merged);
    if (raw && raw.brainPrefs && typeof raw.brainPrefs === "object") {
      const cur = getBrainPrefs(), inc = raw.brainPrefs;
      setBrainPrefs({
        ...cur, ...inc,
        hidden: [...new Set([...(cur.hidden || []), ...(inc.hidden || [])])],
        renames: { ...(cur.renames || {}), ...(inc.renames || {}) }
      });
    }
    drawLib();
    setStatus("Imported backup.");
  } catch (e) {
    setErr("Import failed: " + e.message);
  }
}

/* ---------- Transcript file import (.txt .md .srt .vtt) ---------- */
// Strips cue numbers, timestamps, tags, and the repeated lines YouTube captions produce.
function cleanSubtitles(t) {
  const out = [];
  for (let l of t.replace(/\r/g, "").split("\n")) {
    l = l.trim();
    if (!l || /^WEBVTT/.test(l) || /^(NOTE|Kind:|Language:)/.test(l) || /^\d+$/.test(l) || /-->/.test(l)) continue;
    l = l.replace(/<[^>]+>/g, "").trim();
    if (l && l !== out[out.length - 1]) out.push(l);
  }
  return out.join(" ");
}
async function loadFiles(files) {
  const all = [];
  for (const f of files) {
    const t = await f.text();
    all.push(/\.(srt|vtt)$/i.test(f.name) ? cleanSubtitles(t) : t.trim());
  }
  $("in").value = all.join("\n\n");
  updateMeta();
  setStatus("Loaded " + files.length + " file" + (files.length > 1 ? "s" : "") + ".");
}

/* ---------- Wiring ---------- */
$("in").addEventListener("input", updateMeta);
$("in").ondragover = e => e.preventDefault();
$("in").ondrop = e => { e.preventDefault(); loadFiles([...e.dataTransfer.files]); };
$("file").onclick = () => $("fin").click();
$("fin").onchange = e => { loadFiles([...e.target.files]); e.target.value = ""; };
$("go").onclick = distil;
$("clear").onclick = () => { $("in").value = ""; $("result").replaceChildren(); setErr(""); setStatus(""); updateMeta(); };
$("newBtn").onclick = () => { window.scrollTo({ top: 0, behavior: "smooth" }); $("in").focus(); };
$("exportLib").onclick = exportLib;
$("importLibBtn").onclick = () => $("importLib").click();
$("importLib").onchange = e => { const f = e.target.files[0]; if (f) importLib(f); e.target.value = ""; };

$("accountBtn").onclick = () => {
  const c = $("accountCard");
  c.hidden = !c.hidden;
  if (!c.hidden) { updateAccountUI(); c.scrollIntoView({ behavior: "smooth", block: "start" }); }
};
$("signUpBtn").onclick = signUp;
$("signInBtn").onclick = signIn;
$("signOutBtn").onclick = signOut;
$("syncBtn").onclick = pullCloud;

drawLib();
updateMeta();

// Deep links from the Brain page: index.html#open=<id> shows that distil; #new focuses the input.
(function handleHash() {
  const m = location.hash.match(/^#open=(\d+)$/);
  if (m) {
    const item = getLib().find(x => String(x.id) === m[1]);
    if (item) openDistil(item.data);
  } else if (location.hash === "#new") {
    $("in").focus();
  }
  if (location.hash) history.replaceState(null, "", location.pathname);
})();

refreshAuth();
