/* Distil: shared core. Loaded by index.html and brain.html. */
"use strict";

/* ---------- Config ---------- */
// Supabase publishable (anon) key. Safe to ship in the browser only while
// row-level security is enabled on the `distils` table (see README).
const SUPABASE_URL = "https://psrjayettkhqgajychxl.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_uCzv5tToGcytMYREBZvyRA_cpu0N8DP";

/* ---------- Page hooks ---------- */
// Each page overrides what it needs. Defaults are harmless no-ops.
const hooks = {
  status() {},        // status text changed
  aiNote() {},        // transient note from the AI client (retries, etc.)
  aiModel() {},       // model that answered
  libraryChanged() {} // the library changed (cloud pull)
};

/* ---------- DOM helpers ---------- */
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function el(tag, props = {}, kids = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "role" || k === "tabindex" || k.startsWith("aria-") || k.startsWith("data-")) n.setAttribute(k, v);
    else n[k] = v;
  }
  kids.forEach(k => n.append(k));
  return n;
}

function setStatus(t) {
  const n = $("status");
  if (n) n.textContent = t;
  hooks.status(t);
}
function setErr(t) {
  const n = $("err");
  if (n) n.textContent = t || "";
}

/* ---------- Text and number helpers ---------- */
function toText(x) {
  if (typeof x === "string") return x;
  if (x && typeof x === "object") {
    if (x.claim && x.why) return x.claim + " — " + x.why + (x.implication ? " (" + x.implication + ")" : "");
    if (x.claim) return x.claim;
    if (x.point) return x.point;
    if (x.text) return x.text;
    return Object.values(x).filter(v => typeof v === "string").join(" — ") || JSON.stringify(x);
  }
  return String(x ?? "");
}

function countWords(t) { const m = t.trim().match(/\S+/g); return m ? m.length : 0; }
function estimateMinutes(words) { return Math.max(1, Math.round(words / 150)); }
function fmtDuration(mins) {
  if (!mins) return "0 min";
  if (mins < 60) return `~${mins} min`;
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `~${h}h ${m}m` : `~${h}h`;
}
function tierFor(words) {
  if (words >= 20000) return "long";   // ~2h+
  if (words >= 7000) return "medium";  // ~45m+
  return "short";
}
function tierLabel(tier) {
  return tier === "long" ? "Long distil" : tier === "medium" ? "Medium distil" : "Short distil";
}

/* ---------- Local storage ---------- */
function readJSON(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "null");
    return v ?? fallback;
  } catch { return fallback; }
}
const getLib = () => { const v = readJSON("sets", []); return Array.isArray(v) ? v : []; };
const setLib = l => localStorage.setItem("sets", JSON.stringify(l));
const getBrainPrefs = () => readJSON("brainPrefs", {});
const setBrainPrefs = p => localStorage.setItem("brainPrefs", JSON.stringify(p));
const getSR = () => readJSON("distilSR", {});
const setSR = sr => localStorage.setItem("distilSR", JSON.stringify(sr));

/* ---------- AI client ---------- */
let pass = localStorage.getItem("pass") || "";

async function ai(mode, text, tier, lens, part) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch("/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-passcode": pass },
      body: JSON.stringify({ mode, text, tier, lens, part })
    });
    if (r.status === 401) {
      const p = prompt("Passcode");
      if (p === null) throw new Error("A passcode is required.");
      pass = p;
      localStorage.setItem("pass", pass);
      continue;
    }
    if (r.status === 429 || r.status === 504) {
      const rate = r.status === 429;
      const wait = (rate ? 4000 : 10000) * (i + 1);
      hooks.aiNote(`${rate ? "rate limited" : "gateway timeout"}: retrying in ${Math.round(wait / 1000)}s`);
      await sleep(wait);
      continue;
    }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
    if (d.model) hooks.aiModel(d.model);
    return d.text;
  }
  throw new Error("Request failed after 4 attempts. The NVIDIA API may be slow or rate-limited. Try again in a minute.");
}

/* ---------- Topics and search helpers ---------- */
const STOP = new Set("a,about,above,after,again,against,all,am,an,and,any,are,as,at,be,because,been,before,being,below,between,both,but,by,can,did,do,does,doing,down,during,each,few,for,from,further,had,has,have,having,he,her,here,hers,herself,him,himself,his,how,i,if,in,into,is,it,its,itself,just,me,more,most,my,myself,no,nor,not,now,of,off,on,once,only,or,other,our,ours,ourselves,out,over,own,s,same,she,should,so,some,such,t,than,that,the,their,theirs,them,themselves,then,there,these,they,this,those,through,to,too,under,until,up,very,was,we,were,what,when,where,which,while,who,whom,why,will,with,you,your,yours,yourself,yourselves,video,transcript,part,parts,thing,things,way,ways,lot,lots,bit,stuff,really,like,make,makes,using,use,used,also,one,two,three,four,five,gets,get,going,go".split(","));

function normTopic(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9\s-]/g, " ").replace(/\s+/g, " ").trim();
}

/* ---------- Semantic search (in-browser, keyword fallback) ---------- */
let embedderPromise = null;
const embedMem = new Map();

function getEmbedder() {
  if (!embedderPromise) {
    embedderPromise = import("https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2")
      .then(async ({ pipeline, env }) => {
        env.allowLocalModels = false;
        return pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { quantized: true });
      })
      .catch(e => { embedderPromise = null; throw e; });
  }
  return embedderPromise;
}
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}
async function embedText(text) {
  const ex = await getEmbedder();
  const out = await ex(String(text || "").slice(0, 2000), { pooling: "mean", normalize: true });
  return Array.from(out.data);
}
function distilText(d) {
  return [d.title || "", d.thesis || "", ...(d.keyFactors || []).map(toText), ...(d.takeaways || []).map(toText).slice(0, 4)].join("\n").slice(0, 2500);
}
async function getDistilEmbedding(item) {
  const id = String(item.id);
  if (!embedMem.has(id)) embedMem.set(id, await embedText(distilText(item.data || {})));
  return embedMem.get(id);
}
function keywordScore(query, item) {
  const q = normTopic(query).split(" ").filter(w => w.length > 2 && !STOP.has(w));
  if (!q.length) return 0;
  const hay = normTopic(distilText(item.data || {}));
  return q.filter(w => hay.includes(w)).length / q.length;
}
async function rankBySimilarity(queryText, items, { min = -1, k = 5, keywordMin = 0 } = {}) {
  try {
    const qv = await embedText(queryText);
    const scored = [];
    for (const item of items) {
      const v = await getDistilEmbedding(item).catch(() => null);
      if (v) scored.push({ item, score: cosine(qv, v) });
    }
    return scored.filter(h => h.score > min).sort((a, b) => b.score - a.score).slice(0, k);
  } catch {
    return items
      .map(item => ({ item, score: keywordScore(queryText, item) }))
      .filter(h => h.score > keywordMin)
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

/* ---------- Cloud sync (Supabase) ---------- */
let sb = null;
let sbUser = null;
const cloudConfigured = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);

async function loadSupabase() {
  if (sb) return sb;
  if (!cloudConfigured()) return null;
  try {
    const mod = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    sb = mod.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    return sb;
  } catch (e) {
    console.warn("Supabase load failed", e);
    setErr("Cloud sync unavailable: " + e.message);
    return null;
  }
}

function updateAccountUI() {
  if (!$("authState")) return; // page has no account card
  const on = cloudConfigured();
  $("authState").textContent = !on ? "Not configured" : (sbUser ? (sbUser.email || "Signed in") : "Not signed in");
  $("accountMsg").textContent = !on
    ? "Add your SUPABASE_URL and SUPABASE_ANON_KEY in app.js to enable cross-device sync."
    : (sbUser ? "Signed in. Your distils sync to this account." : "Sign in to save your distils to Supabase and open them on any device.");
  $("authForms").hidden = !on || !!sbUser;
  $("authSignedIn").hidden = !on || !sbUser;
  $("accountHint").textContent = on
    ? (sbUser ? "Cloud sync is on. Local backup still works." : "Free-tier sync powered by Supabase.")
    : "Free-tier sync powered by Supabase.";
}

async function refreshAuth() {
  const client = await loadSupabase();
  if (!client) { updateAccountUI(); return; }
  const { data } = await client.auth.getSession();
  sbUser = data.session?.user || null;
  updateAccountUI();
  if (sbUser) await pullCloud();
}

async function authWith(action, busy, done) {
  const client = await loadSupabase();
  if (!client) return setErr("Supabase is not configured.");
  const email = $("authEmail").value.trim(), password = $("authPass").value;
  if (!email || !password) return setErr("Enter email and password.");
  setErr(""); setStatus(busy);
  const { data, error } = await action(client, email, password);
  if (error) { setStatus(""); return setErr(error.message); }
  sbUser = data.user || data.session?.user || null;
  setStatus(sbUser ? done : "Check your email to confirm your account, then sign in.");
  updateAccountUI();
  if (sbUser) await pullCloud();
}
const signUp = () => authWith((c, email, password) => c.auth.signUp({ email, password }), "Creating account...", "Account created.");
const signIn = () => authWith((c, email, password) => c.auth.signInWithPassword({ email, password }), "Signing in...", "Signed in.");

async function signOut() {
  const client = await loadSupabase();
  if (!client) return;
  await client.auth.signOut();
  sbUser = null;
  setStatus("Signed out.");
  updateAccountUI();
}

const toRow = item => ({ id: item.id, user_id: sbUser.id, title: item.data?.title || "Untitled", data: item.data });

async function pullCloud() {
  const client = await loadSupabase();
  if (!client || !sbUser) return;
  setStatus("Syncing...");
  const { data, error } = await client.from("distils").select("id,title,data,created_at").order("created_at", { ascending: false });
  if (error) { setStatus(""); return setErr("Sync failed: " + error.message); }

  const local = getLib();
  const seen = new Set(local.map(s => String(s.id)));
  const merged = [...local];
  for (const row of data || []) {
    if (!seen.has(String(row.id)) && row.data) { merged.push({ id: Number(row.id), data: row.data }); seen.add(String(row.id)); }
  }
  merged.sort((a, b) => (b.id || 0) - (a.id || 0));
  setLib(merged);

  const cloudIds = new Set((data || []).map(r => String(r.id)));
  for (const s of merged.filter(s => !cloudIds.has(String(s.id)))) {
    await client.from("distils").upsert(toRow(s));
  }
  hooks.libraryChanged();
  setStatus("Synced.");
}

async function cloudSave(item) {
  const client = await loadSupabase();
  if (!client || !sbUser) return;
  const { error } = await client.from("distils").upsert(toRow(item));
  if (error) setErr("Cloud save failed: " + error.message);
}
async function cloudDelete(id) {
  const client = await loadSupabase();
  if (!client || !sbUser) return;
  const { error } = await client.from("distils").delete().eq("id", id);
  if (error) setErr("Cloud delete failed: " + error.message);
}
