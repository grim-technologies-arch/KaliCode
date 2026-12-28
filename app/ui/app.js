// language: JavaScript (browser), file: app/ui/app.js — KaliCode desktop client (vanilla, no build step)
/* global EventSource */
(() => {
  "use strict";

  // ─────────────────────────────────────────────── tiny helpers
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const fmtBytes = (n) => {
    n = Number(n) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  };
  const fmtSecs = (ms) => {
    ms = Math.max(0, Number(ms) || 0);
    if (ms < 950) return Math.round(ms) + " ms";
    if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
    return Math.floor(ms / 60000) + "m " + Math.round((ms % 60000) / 1000) + "s";
  };
  const fmtClock = (t) => { try { return new Date(t).toLocaleTimeString([], { hour12: false }); } catch { return ""; } };
  const baseName = (p) => String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(p || "");
  const shortId = (id) => String(id || "").replace(/^ses_/, "").slice(0, 6);

  async function api(path, opts = {}) {
    const headers = { ...(opts.body ? { "content-type": "application/json" } : {}), ...(opts.headers || {}) };
    const r = await fetch(path, { ...opts, headers });
    const text = await r.text();
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch {}
    if (!r.ok) {
      const err = new Error(j?.message || j?.error || `HTTP ${r.status} ${path}`);
      err.status = r.status;
      throw err;
    }
    return j;
  }

  // ─────────────────────────────────────────────── state
  const S = {
    engine: null,
    activity: [],
    projects: [],
    sessions: [],
    agents: [],
    models: [],
    ocLoaded: false,
    sessionId: null,
    session: null,
    messages: [],
    messagesSig: "",
    inbox: [],
    inboxSig: "",
    busy: false,
    busySince: 0,
    pollTimer: null,
    slowTimer: null,
    ocEvents: null,
    stopping: false,
    sending: false,
    labels: JSON.parse(localStorage.getItem("ch.labels") || "{}"),
    draft: {
      agent: localStorage.getItem("ch.agent") || null,
      model: localStorage.getItem("ch.model") || null,
      variant: localStorage.getItem("ch.variant") || null,
      autoAllow: localStorage.getItem("ch.autoAllow") === "1",
    },
    attachments: [],
    audioPlay: null,
    voice: { active: false },
  };

  let pb = null; // Adapter for the React Bits composer

  const savePrefs = () => {
    localStorage.setItem("ch.agent", S.draft.agent || "");
    localStorage.setItem("ch.model", S.draft.model || "");
    localStorage.setItem("ch.variant", S.draft.variant || "");
    localStorage.setItem("ch.autoAllow", S.draft.autoAllow ? "1" : "0");
    localStorage.setItem("ch.labels", JSON.stringify(S.labels));
  };

  // ─────────────────────────────────────────────── swipe toast (reactbits-inspired)
  const TOAST_ICON = { good: "#i-check", warn: "#i-bolt", bad: "#i-x", "": "#i-sparkle" };
  const TOAST_TITLE = { good: "Fresh signal", warn: "Heads up", bad: "Fault", "": "Notice" };

  function dismissToast(el) {
    if (!el || el.dataset.gone) return;
    el.dataset.gone = "1";
    try { clearTimeout(el._timer); } catch {}
    el.classList.remove("in");
    el.classList.add("leaving");
    setTimeout(() => { try { el.remove(); } catch {} }, 360);
  }

  function wireToastDrag(el) {
    const card = el.querySelector(".toast__card");
    if (!card) return;
    let sx = 0, sy = 0, pid = null, dragging = false, hist = [], moved = 0;
    card.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".toast__x")) return;
      pid = e.pointerId; sx = e.clientX; sy = e.clientY; dragging = true; moved = 0;
      hist = [[performance.now(), sy]];
      try { card.setPointerCapture(pid); } catch {}
      el.classList.add("dragging");
      try { clearTimeout(el._timer); } catch {}
      card.style.transition = "none";
    });
    card.addEventListener("pointermove", (e) => {
      if (!dragging || e.pointerId !== pid) return;
      const dy = Math.max(0, e.clientY - sy);
      const dx = (e.clientX - sx) * 0.25;
      moved = Math.max(moved, dy);
      hist.push([performance.now(), e.clientY]);
      if (hist.length > 6) hist.shift();
      card.style.transform = `translate(${(dx * Math.max(0, 1 - dy / 130)).toFixed(1)}px, ${dy.toFixed(1)}px) rotate(${(dx * 0.025).toFixed(2)}deg)`;
      card.style.opacity = String(Math.max(0.35, 1 - dy / 190));
    });
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      try { card.releasePointerCapture(pid); } catch {}
      el.classList.remove("dragging");
      const now = performance.now();
      const first = hist[0], last = hist[hist.length - 1];
      const vel = first && last ? (last[1] - first[1]) / Math.max(1, last[0] - first[0]) : 0;
      if (moved > 58 || vel > 0.11) {
        card.style.transition = "transform .24s cubic-bezier(.23,1,.32,1), opacity .2s";
        card.style.transform = "translate(12px, 135%) rotate(1.5deg)";
        card.style.opacity = "0";
        setTimeout(() => dismissToast(el), 170);
      } else {
        card.style.transition = "transform .28s cubic-bezier(.23,1,.32,1), opacity .2s";
        card.style.transform = "";
        card.style.opacity = "";
        const fuse = el.querySelector(".toast__fuse");
        if (fuse) { fuse.style.animation = "none"; void fuse.offsetWidth; fuse.style.animation = ""; }
        el._timer = setTimeout(() => dismissToast(el), 2600);
      }
    };
    card.addEventListener("pointerup", finish);
    card.addEventListener("pointercancel", finish);
    card.addEventListener("click", (e) => {
      if (e.target.closest(".toast__x")) dismissToast(el);
    });
  }

  function toast(msg, kind = "", opts = {}) {
    const stack = $("#toast-stack");
    if (!stack) return;
    while (stack.children.length >= 4) stack.firstElementChild.remove();
    const duration = opts.duration ?? (kind === "warn" ? 5200 : kind === "bad" ? 5600 : 3900);
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.style.setProperty("--dur", duration + "ms");
    const title = opts.title || TOAST_TITLE[kind] || TOAST_TITLE[""];
    el.innerHTML = `<div class="toast__inner"><div class="toast__card">
      <span class="toast__icon"><svg width="13" height="13"><use href="${TOAST_ICON[kind] || TOAST_ICON[""]}"/></svg></span>
      <div class="toast__text"><div class="toast__title">${esc(title)}</div><div class="toast__desc">${esc(msg)}</div></div>
      <button class="toast__x" type="button" aria-label="Dismiss"><svg width="11" height="11"><use href="#i-x"/></svg></button>
      <span class="toast__fuse"></span>
    </div></div>`;
    stack.appendChild(el);
    wireToastDrag(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("in")));
    el._timer = setTimeout(() => dismissToast(el), duration);
  }

  // ─────────────────────────────────────────────── engine state
  function setText(selector,text) {
    const el=$(selector);
    if(el && el.textContent!==text) el.textContent=text;
  }
  let hopPending = false;
  let openModalKind = "";
  let prefsPage = "appearance";
  let jbSig = "";
  let settingsSig = "";

  function note(msg,level="good",t=Date.now()){
    if(!msg)return;
    if(S.activity.some(a=>a.msg===msg && Math.abs((a.t||0)-t)<80))return;
    S.activity.unshift({msg,level,t});
    S.activity.length=Math.min(S.activity.length,60);
    renderHeroActivity();
  }
  function mergedActivity(limit=10){
    const seen=new Map();
    for(const a of [...(S.engine?.activity||[]),...(S.activity||[])]){
      if(!a?.msg)continue;
      const key=(a.t||0)+"|"+a.msg;
      if(!seen.has(key))seen.set(key,a);
    }
    return [...seen.values()].sort((a,b)=>(b.t||0)-(a.t||0)).slice(0,limit);
  }
  function actListHtml(items){
    return items.map(a=>`<div class="a ${esc(a.level||"")}"><span class="t">${esc(fmtClock(a.t))}</span><span>${esc(a.msg||"")}</span></div>`).join("") || `<div class="a"><span>No activity yet</span></div>`;
  }
  function renderHeroActivity() {
    const el = $("#hero-activity");
    if (!el) return;
    const items = mergedActivity(10);
    el.innerHTML = items.map((a) => `<div class="ha-row"><span class="ha-dot ${esc(a.level || "")}"></span><span class="ha-msg">${esc(a.msg || "")}</span><span class="ha-time">${esc(fmtClock(a.t))}</span></div>`).join("");
  }

  function applyEngineState(state){
    const previous=S.engine?.sidecarReady;
    S.engine=state;
    const ready=!!S.engine.sidecarReady;
    if(ready!==previous){
      note(ready?"Connected to OpenCode":"OpenCode offline",ready?"good":"warn");
      if(ready && !previous) void loadOcData();
    }
    renderEngine();
  }
  async function checkEngine(){
    try { applyEngineState(await api("/api/state")); }
    catch { applyEngineState({sidecarReady:false}); }
  }
  function startEvents(){
    if(S.events)return;
    try{
      const es=new EventSource("/api/events");
      S.events=es;
      es.addEventListener("state",e=>{ try{ applyEngineState(JSON.parse(e.data)); }catch{} });
      es.addEventListener("activity",e=>{ try{ const a=JSON.parse(e.data); note(a.msg,a.level||"info",a.t); }catch{} });
    }catch{}
  }

  function engineSig(actKey){
    const e=S.engine||{};
    return JSON.stringify([e.version,e.sidecarReady,e.auto,e.autoJb,e.jbPreset,e.jbApplied,e.current,e.ledger,e.stats,e.lane,e.sidecar,e.huntBusy,hopPending,e.lastError,
      S.models.length,S.agents.length,S.sessions.length,actKey]);
  }

  function renderEngine(){
    const e=S.engine||{};
    const online=!!e.sidecarReady;
    const busy=!!(e.huntBusy||hopPending);
    const chip=$("#engine-chip");
    if(chip){
      const key=busy?"running":online?"done":"failed";
      if(chip.dataset.k!==key){
        chip.dataset.k=key;
        chip.className="engine-chip "+key;
        window.chatView?.status(key,busy?"Hunting":online?"Connected":"Offline");
      }
    }
    const cur=e.current||{}, lane=e.lane||{};
    const ip=cur.ip||lane.ip||"";
    const prefix=cur.prefix||lane.prefix||"";
    const colo=[cur.colo||lane.colo,cur.loc||lane.loc].filter(Boolean).join(" · ");
    const alive=!!(e.lane?.alive&&ip);
    const st=e.stats||{}, ledger=e.ledger||{};
    const statsLine=`hops ${st.hunts??0} · burnt ${ledger.burntNow??0} / ${ledger.total??0} · attempts ${st.attempts??0}`;
    const dotClass=busy?"busy":online&&alive?"ok":"bad";
    const dot=$("#cb-dot");
    if(dot){
      dot.classList.toggle("ok",dotClass==="ok");
      dot.classList.toggle("busy",dotClass==="busy");
      dot.classList.toggle("bad",dotClass==="bad");
    }
    setText("#cb-ip",busy&&!ip?"Hunting…":ip||(online?"No exit":"Offline"));
    setText("#cb-prefix",prefix?prefix+"/64":"");
    setText("#cb-colo",colo);
    setText("#cb-mid",statsLine);

    $$("[data-toggle]").forEach(b=>{
      const on=b.dataset.toggle==="auto"?!!e.auto:!!e.autoJb;
      b.classList.toggle("on",on);
      b.setAttribute("aria-checked",String(on));
    });
    $$('[data-act="hop"]').forEach(b=>{
      if(b._hopBusy===busy)return;
      b._hopBusy=busy;
      b.disabled=busy;
      b.classList.toggle("busy",busy);
      b.setAttribute("aria-busy",String(busy));
      b.innerHTML=busy?'<span class="hop-dots"><i></i><i></i><i></i></span>Hunting':"Hop now";
    });

    const pill=$("#jb-pill");
    if(pill){
      const n=(e.jbApplied||[]).length;
      setText("#jb-pill",e.autoJb?(n?`on · ${n}`:"on"):"off");
      pill.title=e.autoJb?"Auto JB is on"+(n?` in ${n} project${n===1?"":"s"}`:""):"Auto JB is off";
    }

    const statsEl=$("#welcome-stats");
    if(statsEl){
      const resetAt=ledger.earliestReset?new Date(ledger.earliestReset).toLocaleTimeString([],{hour12:false}):"";
      const rows=[
        ["Exit",`<span class="mono">${esc(ip||"none")}</span>`,[cur.colo||lane.colo,cur.loc||lane.loc,cur.source||lane.source].filter(Boolean).join(" · ")],
        ["Blocked /64",`${ledger.burntNow??0} / ${ledger.total??0}`,ledger.burntNow?(resetAt?`earliest reset ${resetAt}`:"waiting on reset"):"none burnt now"],
        ["Fresh exits",String(st.fresh??0),`${st.hunts??0} hops · ${st.attempts??0} attempts`],
        ["Mode",`<div class="wstat-pills"><span class="mini-pill ${e.auto?"on":""}">Auto ${e.auto?"on":"off"}</span><span class="mini-pill ${e.autoJb?"on":""}">Auto JB ${e.autoJb?"on":"off"}</span></div>`,""],
        ["OpenCode",esc(e.version||"Offline"),online?`connected${e.sidecar?.pid?` · pid ${e.sidecar.pid}`:""}`:(e.lastError||"offline")],
        ["Catalog",`${S.models.length} models`,`${S.agents.length} agents`],
        ["Chats",String(S.sessions.length),""],
      ];
      statsEl.innerHTML=rows.map(([k,v,s])=>`<div class="wstat"><div class="wstat-k">${esc(k)}</div><div class="wstat-v">${v}</div>${s?`<div class="wstat-s">${esc(s)}</div>`:""}</div>`).join("");
    }

    const panelCb=$("#panel-kalibar");
    if(panelCb){
      const sig=JSON.stringify([online,busy,ip,prefix,colo,dotClass,!!e.auto,!!e.autoJb]);
      if(panelCb.dataset.sig!==sig){
        panelCb.dataset.sig=sig;
        panelCb.innerHTML=`<div class="cb-left"><span class="cb-dot ${dotClass}"></span><span class="cb-ip">${esc(busy&&!ip?"Hunting…":ip||"No exit")}</span><span class="cb-prefix">${esc(prefix?prefix+"/64":"")}</span><span class="cb-chip">${esc(colo)}</span></div>
          <div class="cb-right">
            <button type="button" class="switch-btn ${e.auto?"on":""}" data-toggle="auto" role="switch" aria-checked="${!!e.auto}" title="Auto hop"><span class="sw"></span>Auto</button>
            <button type="button" class="switch-btn ${e.autoJb?"on":""}" data-toggle="jb" role="switch" aria-checked="${!!e.autoJb}" title="Auto JB (ojailbreaks)"><span class="sw"></span>Auto JB</button>
            <button type="button" class="hop-btn ${busy?"busy":""}" data-act="hop"${busy?" disabled":""}>${busy?'<span class="hop-dots"><i></i><i></i><i></i></span>Hunting':"Hop now"}</button>
          </div>`;
      }
    }

    renderHeroActivity();
    const acts=mergedActivity(16);
    const actKey=acts.length+":"+(acts[0]?.t||0);
    if(openModalKind==="jb") refreshJbModal();
    else if(openModalKind==="settings"&&prefsPage==="engine"){
      const sig=engineSig(actKey);
      if(sig!==settingsSig){settingsSig=sig;const pc=$("#prefs-content");if(pc)pc.innerHTML=settingsHtml();}
    }
    else if(openModalKind==="appinfo"){
      const sig=engineSig(actKey);
      if(sig!==settingsSig){settingsSig=sig;const mb=$("#modal-body");if(mb)mb.innerHTML=settingsHtml();}
    }
  }
  // ─────────────────────────────────────────────── opencode data
  async function refreshSessions() {
    try {
      const ses = await api("/api/oc/session?limit=80");
      if (ses?.data) { S.sessions = ses.data; renderProjects(); }
    } catch {}
  }

  let catalogRequest=0;
  let agentRefresh=0;
  // OpenCode publishes its built-ins before it finishes reading Markdown agents.
  // Files are discovery hints only. Only OpenCode can resolve a usable agent ID.
  async function readAgents(dir){
    const files=await window.kalicode?.agentFiles?.().catch(()=>[]) || [];
    let rows=[];
    for(let i=0;i<8;i++){
      const response=await api("/api/oc/agent?location[directory]="+encodeURIComponent(dir));
      rows=(response.data||[]).filter(a=>a?.id);
      if(rows.length && (files.length?files.every(id=>rows.some(a=>a.id===id)):i>=2))break;
      if(i<7)await new Promise(resolve=>setTimeout(resolve,350));
    }
    return rows.filter(a=>!a.hidden);
  }
  async function refreshAgents(){
    const dir=currentDir()||S.engine?.directory;
    if(!dir)return;
    const ticket=++agentRefresh, catalog=catalogRequest;
    try{
      const rows=await readAgents(dir);
      if(ticket!==agentRefresh || catalog!==catalogRequest || !rows.length)return;
      S.agents=rows;
      renderEngine();
      renderComposerState();
    }catch(e){toast(e.message,"warn");}
  }
  async function loadOcData() {
    if (!S.engine?.sidecarReady) return;
    const request=++catalogRequest;
    try {
      const [proj,ses]=await Promise.all([api("/api/oc/project"),api("/api/oc/session?limit=80")]);
      if(request!==catalogRequest)return;
      S.projects = (Array.isArray(proj) ? proj : proj?.data || []).slice();
      S.projects.sort((a, b) => (b.time?.active || 0) - (a.time?.active || 0));
      S.sessions=ses?.data||[];
      const dir=currentDir() || S.engine.directory;
      const query="?location[directory]="+encodeURIComponent(dir);
      const readModels=async()=>{
        for(let attempt=0;attempt<8;attempt++){
          const models=await api("/api/oc/model"+query);
          if(request!==catalogRequest || models?.data?.length || attempt===7)return models;
          await new Promise(resolve=>setTimeout(resolve,450));
        }
      };
      const [agents,models]=await Promise.all([readAgents(dir),readModels()]);
      if(request!==catalogRequest)return;
      S.catalogDir=dir;
      S.agents=agents;
      S.models = (models?.data || []).filter((m) => m && m.id);
      S.ocLoaded = true;

      if (!S.draft.agent || !S.agents.some((a) => a.id === S.draft.agent && a.mode!=="subagent")) {
        S.draft.agent = (S.agents.find((a) => a.id === "build") || S.agents.find(a=>a.mode!=="subagent"))?.id || null;
      }
      if (!S.draft.model || !S.models.some((m) => m.modelID === S.draft.model || m.id === S.draft.model)) {
        const free = S.models.find((m) => /free/i.test(m.modelID || m.id || "") || /free/i.test(m.name || "")) || S.models[0];
        S.draft.model = free ? (free.modelID || free.id) : null;
      }
      if (!S.draft.variant) S.draft.variant = "max";
      ensureVariant();
      note(S.models.length+" models · "+S.agents.length+" agents loaded");
      renderEngine();
      renderProjects();
      renderAgentModelLabels();
      renderComposerState();
    } catch (e) {
      if(request===catalogRequest){note(e.message,"warn");toast(e.message,"warn");}
    }
  }

  // ─────────────────────────────────────────────── sidebar
  function sessionLabel(s) {
    return s.title || S.labels[s.id] || `${baseName(s.location?.directory || "")} · ${shortId(s.id)}`;
  }

  function projectPath(p) {
    return p?.canonical || p?.worktree || "";
  }
  function projectFor(s) {
    return S.projects.find(p => p.id === s?.projectID);
  }
  function sessionPath(s) {
    return s?.location?.directory || projectPath(projectFor(s));
  }
  function selectedProject() {
    return projectFor(S.session) || S.projects.find(p=>projectPath(p)===currentDir());
  }
  const glyph = name => `<svg width="16" height="16" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  function sortedChats() {
    return S.sessions.slice().sort((a,b)=>(b.time?.updated||0)-(a.time?.updated||0));
  }

  function renderSearch() {
    const q=$("#proj-search").value.trim().toLowerCase();
    const matches=sortedChats().filter(s=>(sessionLabel(s)+" "+sessionPath(s)).toLowerCase().includes(q));
    setText("#result-heading",q?"Matching chats":"Recent chats");
    $("#recent-list").innerHTML=matches.map(s=>{
      const date=new Date(s.time?.updated);
      const stamp=Number.isFinite(date.getTime())?date.toLocaleDateString(undefined,{month:"short",day:"numeric"}):"";
      return `<button type="button" data-session="${esc(s.id)}" title="${esc(sessionLabel(s))}">
        ${glyph("session")}<span>${esc(sessionLabel(s))}</span><small>${esc(baseName(sessionPath(s)))}</small><time>${esc(stamp)}</time>
      </button>`;
    }).join("") || `<p class="side-empty">${q?"No matching chats":"No recent chats"}</p>`;
  }
  function renderPicker() {
    const query=$("#project-filter").value.trim().toLowerCase();
    const active=selectedProject();
    $("#project-options").innerHTML=S.projects.filter(p=>projectPath(p).toLowerCase().includes(query)).map(p=>{
      const path=projectPath(p);
      return `<button type="button" data-project="${esc(p.id)}" aria-pressed="${p===active}" title="${esc(path)}">
        ${glyph("folder")}<span>${esc(baseName(path)||p.name||"Project")}<small>${esc(path)}</small></span>
        ${p===active?glyph("check"):""}</button>`;
    }).join("") || `<div class="side-empty">${query?"No matching projects":"No projects yet"}</div>`;
  }
  function renderProjects() {
    const current=selectedProject();
    const dir=currentDir();
    const label=baseName(dir);
    setText("#project-name",label||"Choose project");
    $("#project-switch").title=dir||"Switch project";
    setText("#welcome-title",label?"What should we build in "+label+"?":"What should we build?");
    const rows=sortedChats().filter(s=>current?s.projectID===current.id||(!s.projectID&&sessionPath(s)===dir):sessionPath(s)===dir)
      .map(s=>({id:s.id,name:sessionLabel(s)}));
    window.renderChats({project:current?.id||dir,rows,active:S.sessionId,loading:!S.ocLoaded,
      compact:document.body.classList.contains("compact"),select:openSession});
    renderPicker();
    renderSearch();
    if(S.engine)renderEngine();
  }

  function setupMenus() {
    for(const [menuId,filterId,render] of [["project-picker","project-filter",renderPicker],["chat-search","proj-search",renderSearch]]){
      const menu=document.getElementById(menuId), input=document.getElementById(filterId);
      input.addEventListener("input",render);
      menu.addEventListener("toggle",e=>{
        if(e.newState!=="open") return;
        input.value="";render();input.focus();
      });
      menu.addEventListener("keydown",e=>{
        const options=$$("button",menu);
        const i=options.indexOf(document.activeElement);
        if(e.key==="Enter" && e.target===input) { e.preventDefault(); options[0]?.click(); }
        if(["ArrowDown","ArrowUp"].includes(e.key)){
          e.preventDefault();
          const next=i+(e.key==="ArrowDown"?1:-1);
          (options[next]||input).focus();
        }
      });
    }
    $("#project-options").addEventListener("click",e=>{
      const btn=e.target.closest("[data-project]");
      if(!btn)return;
      const path=projectPath(S.projects.find(p=>String(p.id)===btn.dataset.project));
      $("#project-picker").hidePopover();
      if(!path)return openNewSessionModal();
      localStorage.setItem("ch.lastDir",path);
      goHome();
      void loadOcData(); pb.focus();
    });
    $("#btn-quick-files").addEventListener("click",()=>$("#file-input").click());
  }

  function renderCrumbs() {
    const c = $("#crumbs");
    if (!c) return;
    if (!S.sessionId) { c.innerHTML = '<span class="crumb-strong">New chat</span>'; return; }
    const dir = sessionPath(S.session);
    c.innerHTML = `<button type="button" class="crumb-home" aria-label="Back to Home" title="Home"><svg width="15" height="15"><use href="#i-home"/></svg></button><span class="crumb-root">${esc(baseName(dir) || "session")}</span><span class="sep">/</span><span class="crumb-strong">${esc(sessionLabel(S.session || { id: S.sessionId, location: { directory: dir } }))}</span>`;
  }

  function currentDir() {
    return sessionPath(S.session) || localStorage.getItem("ch.lastDir") || S.projects[0]?.canonical || S.projects[0]?.worktree || "";
  }
  function getLastDir() {
    return currentDir() || localStorage.getItem("ch.lastDir") || "";
  }

  function setNavActive(name) {
    $$(".nav-item").forEach((x) => x.classList.toggle("active", x.dataset.nav === name));
  }

  function goHome() {
    S.sessionId = null;
    S.session = null;
    S.messages = [];
    S.messagesSig = "";
    stopPoll();
    S.busy = false;
    S.inbox = [];
    S.inboxSig = "";
    renderQueue();
    setNavActive("home");
    window.chatView.clear();
    $("#messages").classList.add("hidden");
    $("#welcome").classList.remove("hidden");
    renderProjects();
    renderCrumbs();
    renderComposerState();
    refreshSessions();
    const chat = $("#chat");
    if (chat) chat.scrollTop = 0;
  }

  async function openSession(id) {
    const s = S.sessions.find((x) => x.id === id);
    if (S.sessionId !== id) {
      stopPoll();
      S.busy = false;
      S.busySince = 0;
      S.messages = [];
      S.messagesSig = "";
      S.inbox = [];
      S.inboxSig = "";
      renderQueue();
      window.chatView.clear();
    }
    S.sessionId = id;
    S.session = s || { id };
    clearTimeout(variantPushTimer);
    if(typeof s?.agent==="string") S.draft.agent=s.agent;
    if(s?.model?.id){ S.draft.model=s.model.id; S.draft.variant=s.model.variant||null; }
    if(sessionPath(s))localStorage.setItem("ch.lastDir",sessionPath(s));
    if(currentDir()!==S.catalogDir)void loadOcData();
    savePrefs();
    setNavActive("");
    renderProjects();
    renderCrumbs();
    $("#welcome").classList.add("hidden");
    $("#messages").classList.remove("hidden");
    await loadMessages(true);
    void loadInbox();
  }

  // Monotonic guards: two reloads can race (poll + SSE refresh + a send's own reload); a slower,
  // older snapshot must never overwrite a newer one (it would flip busy back to idle mid-turn).
  let msgSeq = 0, msgApplied = 0;
  async function loadMessages(scroll = false, quiet = false) {
    if (!S.sessionId) return;
    const sid = S.sessionId;
    const seq = ++msgSeq;
    let r;
    try { r = await api(`/api/oc/session/${encodeURIComponent(sid)}/message?limit=80&order=desc`); }
    catch (e) { if (scroll) toast(e.message, "warn"); return; }
    if (S.sessionId !== sid) return;
    if (seq < msgApplied) return; // an older response landed after a newer one — drop it
    msgApplied = seq;
    const raw = r?.data || [];
    const sig = JSON.stringify(raw);
    if (quiet && sig === S.messagesSig) return; // slow fallback poll: nothing changed
    S.messagesSig = sig;
    const wasBusy = S.busy;
    S.messages = raw.slice().reverse();
    if (!S.labels[sid]) {
      const firstUser = S.messages.find((m) => m.type === "user" && m.text);
      if (firstUser) {
        S.labels[sid] = String(firstUser.text).replace(/\s+/g, " ").slice(0, 42);
        savePrefs(); renderProjects(); renderCrumbs();
      }
    }
    const last = S.messages[S.messages.length - 1];
    if(S.busy && last?.type==="idle" && last.error?.type==="provider.free-limit" && localStorage.getItem("ch.limit.notify")!=="0") toast("Provider limit reached","warn");
    const nowBusy = !!last && last.type !== "idle";
    if (nowBusy && !S.busy) S.busySince = Date.now();
    if (!nowBusy) S.busySince = 0;
    S.busy = nowBusy;
    renderMessages(scroll === true);
    renderComposerState();
    if (S.busy || S.inbox.length) startPoll(); else stopPoll();
    if (wasBusy && !S.busy) void loadInbox(); // turn just ended: queued items may start draining
  }

  function startPoll() {
    if (S.pollTimer) return;
    S.pollTimer = setInterval(async () => {
      if (!S.sessionId) return stopPoll();
      try { await loadMessages(false); if (S.busy || S.inbox.length) await loadInbox(); } catch {}
    }, 620);
  }
  function stopPoll() { if (S.pollTimer) { clearInterval(S.pollTimer); S.pollTimer = null; } }

  // ─────────────────────────────────────────────── queued messages (OpenCode session inbox) + live events
  function queuePreview(item) {
    const text = String(item.text || "").replace(/\s+/g, " ").trim();
    if (text) return text.length > 140 ? text.slice(0, 139) + "…" : text;
    return item.files?.length ? "(attachment)" : "(empty)";
  }

  function renderQueue() {
    const el = $("#queue-tray");
    if (!el) return;
    if (!S.inbox.length) { el.classList.add("hidden"); el.innerHTML = ""; return; }
    el.classList.remove("hidden");
    el.innerHTML = S.inbox.map((q) => {
      const steering = q.delivery === "steer";
      const files = q.files?.length ? `<span class="q-meta">${q.files.length} file${q.files.length === 1 ? "" : "s"}</span>` : "";
      return `<div class="q-row" role="listitem" data-qid="${esc(q.id)}" data-delivery="${esc(q.delivery)}">
        <span class="q-badge" title="${steering ? "Steers into the running turn at the next model call" : "Delivered when the current turn finishes"}">${steering ? "steer" : "queued"}</span>
        <span class="q-text" title="${esc(q.text || "")}">${esc(queuePreview(q))}</span>${files}
        <button class="q-btn now" type="button" data-qact="now" title="Stop the current turn and send this now">Send now</button>
        <button class="q-btn" type="button" data-qact="edit" title="Edit in the composer">Edit</button>
        <button class="q-btn icon" type="button" data-qact="del" aria-label="Remove queued message" title="Remove"><svg width="10" height="10"><use href="#i-x"/></svg></button>
      </div>`;
    }).join("");
  }

  async function loadInbox() {
    const sid = S.sessionId;
    if (!sid) { if (S.inbox.length) { S.inbox = []; S.inboxSig = ""; renderQueue(); } return; }
    let r;
    try { r = await api(`/api/oc/session/${encodeURIComponent(sid)}/inbox`); }
    catch { return; }
    if (S.sessionId !== sid) return;
    const next = (r?.data || []).filter((x) => x && x.type === "user").map((x) => ({
      id: x.id, delivery: x.delivery === "steer" ? "steer" : "queue",
      text: String(x.payload?.text || ""),
      files: Array.isArray(x.payload?.files) ? x.payload.files : [],
      created: x.time?.created || 0,
    }));
    const sig = JSON.stringify(next);
    if (sig !== S.inboxSig) {
      S.inboxSig = sig;
      S.inbox = next;
      renderQueue(); // only when the queue actually changed — a poll re-render would swallow clicks
    }
    if (S.busy || S.inbox.length) startPoll(); else stopPoll();
  }

  async function queueAction(act, id) {
    const sid = S.sessionId;
    const item = S.inbox.find((x) => x.id === id);
    if (!sid || !item) return;
    const url = `/api/oc/session/${encodeURIComponent(sid)}/inbox/${encodeURIComponent(id)}`;
    if (act === "del") {
      try { await api(url, { method: "DELETE" }); } catch (e) { toast(e.message, "warn"); }
      await loadInbox();
      return;
    }
    if (act === "edit") {
      try { await api(url, { method: "DELETE" }); } catch (e) { toast(e.message, "warn"); return; }
      for (const f of item.files || []) {
        if (!f || typeof f.uri !== "string" || S.attachments.length >= 8) continue;
        const mime = /^data:([^;,]+)/i.exec(f.uri)?.[1] || "";
        S.attachments.push({ id: "a" + Math.random().toString(36).slice(2, 10), name: f.name || "attachment", size: Math.round(f.uri.length * 0.75), mime, uri: f.uri, voice: 0, label: "" });
      }
      renderAttachments();
      await loadInbox();
      if (pb) { pb.clearDraft(); if (item.text) pb.insertText(item.text); pb.focus(); }
      return;
    }
    if (act === "now") {
      try {
        // steer = pick this item up at the next model call; if a turn is mid-flight, interrupt it
        // with resume=true so the steer item is delivered right away (probed on 2.6.7).
        let patchErr = null;
        try { await api(url, { method: "PATCH", body: JSON.stringify({ delivery: "steer" }) }); }
        catch (e) { patchErr = e; }
        if (S.busy) {
          try { await api(`/api/oc/session/${encodeURIComponent(sid)}/interrupt?resume=true`, { method: "POST", body: "{}" }); }
          catch (e) { toast(e.message, "warn"); }
        }
        if (!S.busy) { S.busy = true; S.busySince = Date.now(); renderComposerState(); }
        startPoll();
        await Promise.all([loadInbox(), loadMessages(false)]);
        // a 409 here usually means the item was already picked up — only surface it if it is still queued
        if (patchErr && S.inbox.some((x) => x.id === id)) toast(patchErr.message, "warn");
      } catch (e) { toast(e.message, "warn"); }
    }
  }

  let ocRefreshTimer = 0, ocInboxTimer = 0, ocSessionsTimer = 0;
  // Throttle, not debounce: dense events (a delta every few ms) must not starve the refresh —
  // one reload is scheduled and it fires even while more events keep arriving.
  function refreshActiveSoon(ms = 110) {
    if (ocRefreshTimer) return;
    ocRefreshTimer = setTimeout(() => { ocRefreshTimer = 0; if (S.sessionId) void loadMessages(false); }, ms);
  }
  function refreshInboxSoon(ms = 60) {
    if (ocInboxTimer) return;
    ocInboxTimer = setTimeout(() => { ocInboxTimer = 0; void loadInbox(); }, ms);
  }
  function refreshSessionsSoon() {
    if (ocSessionsTimer) return;
    ocSessionsTimer = setTimeout(() => { ocSessionsTimer = 0; void refreshSessions(); }, 700);
  }

  // OpenCode publishes session / step / tool / inbox / execution events on GET /api/event.
  // The engine relays that stream at /api/oc/event, so this UI stays live for every client
  // attached to the sidecar — including turns this window did not start.
  function handleOcEvent(ev) {
    const type = ev?.type || "";
    const d = ev?.data || {};
    if (!type || type === "server.connected") return;
    if (type === "session.created" || type === "session.deleted" || type === "session.renamed" || type === "session.archived" || type === "session.unarchived") refreshSessionsSoon();
    const sid = d.sessionID || "";
    if (!sid || sid !== S.sessionId) return;
    if (type === "session.execution.started") {
      if (!S.busy) { S.busy = true; S.busySince = Date.now(); renderComposerState(); }
      startPoll();
      refreshActiveSoon(40);
      return;
    }
    if (type.startsWith("session.inbox.")) {
      refreshInboxSoon(40);
      if (type === "session.inbox.delivered" || type === "session.inbox.enqueued") refreshActiveSoon(60);
      if (!S.busy) { S.busy = true; S.busySince = Date.now(); renderComposerState(); startPoll(); }
      return;
    }
    if (type === "session.execution.interrupted" || type === "session.execution.succeeded" || type === "session.execution.failed" || type === "session.idle") {
      refreshActiveSoon(40);
      refreshInboxSoon(60);
      return;
    }
    if (/^session\.(step\.|text\.|reasoning\.|tool\.|message\.|compaction\.|retry\.|synthetic|shell\.)/.test(type)) {
      if (!S.busy) { S.busy = true; S.busySince = Date.now(); renderComposerState(); }
      startPoll();
      if (/\.delta$/.test(type)) return; // streamed deltas are too dense to reload on; the 620ms poll carries text
      refreshActiveSoon(120);
    }
  }

  function startOcEvents() {
    if (S.ocEvents) return;
    let es;
    try { es = new EventSource("/api/oc/event"); } catch { return; }
    S.ocEvents = es;
    es.onmessage = (e) => { try { handleOcEvent(JSON.parse(e.data)); } catch {} };
    es.onerror = () => {
      // CONNECTING (0) = the browser retries on its own; CLOSED (2) = recreate (engine/sidecar restart)
      if (es.readyState === 2) {
        try { es.close(); } catch {}
        if (S.ocEvents === es) S.ocEvents = null;
        setTimeout(startOcEvents, 1500);
      }
    };
  }

  // Slow safety net when the event stream is quiet (engine restart, dropped stream): the active
  // session is re-read even when its last known state was idle.
  function startSlowPoll() {
    if (S.slowTimer) return;
    S.slowTimer = setInterval(async () => {
      if (!S.sessionId || S.pollTimer) return;
      try { await loadMessages(false, true); await loadInbox(); } catch {}
    }, 2000);
  }

  // ─────────────────────────────────────────────── message renderers
  function userFileHtml(f) {
    const uri = typeof f.uri === "string" ? f.uri : "";
    const name = f.name || "file";
    const loadableImage = /^data:image\//i.test(uri) || (/^(https?:|\/api\/|\/ui\/)/i.test(uri) && /(\.(png|jpe?g|gif|webp|bmp|avif|svg)(\?|$)|\/asset)/i.test(uri));
    if (loadableImage) {
      return `<a class="att-img" href="#" data-lightbox="1" title="${esc(name)}"><img src="${esc(uri)}" alt="${esc(name)}" loading="lazy"></a>`;
    }
    return `<span class="file-chip"><svg width="13" height="13"><use href="#i-file"/></svg><span>${esc(name)}</span></span>`;
  }

  function toolKind(name) {
    const n = String(name || "").toLowerCase();
    if (/bash|shell|terminal|exec|command|run/.test(n)) return "terminal";
    if (/edit|write|patch|apply|create|replace/.test(n)) return "edit";
    if (/search|grep|glob|find|list/.test(n)) return "search";
    if (/web|fetch|http|browser/.test(n)) return "globe";
    if (/read|file|view/.test(n)) return "file";
    return "terminal";
  }
  function toolArg(p) {
    const inp = p.state?.input || {};
    const v = inp.command || inp.cmd || inp.filePath || inp.file_path || inp.path || inp.pattern || inp.url || inp.query || inp.description || (Object.keys(inp).length ? JSON.stringify(inp) : "");
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return String(s || "").replace(/\s+/g, " ").slice(0, 200);
  }

  function limitCardHtml(err,createdAt){
    const ms=Number(err?.retryAfterMs);
    const at=Number(createdAt)+ms;
    const reset=localStorage.getItem("ch.limit.reset")==="0" ? "" : ms>0 && Number.isFinite(at) ? " Try again after "+new Date(at).toLocaleString()+".":" Check your provider for the reset time.";
    return '<div class="limit-card"><div class="lc-title">Provider limit reached</div><div class="lc-sub">'+esc(reset)+'</div></div>';
  }

  const chatHelpers = { userFileHtml, toolKind, toolArg, limitCardHtml };
  function distanceToBottom(chat) {
    return chat.scrollHeight - chat.scrollTop - chat.clientHeight;
  }
  function updateLatest() {
    $("#latest").classList.toggle("hidden", distanceToBottom($("#chat")) < 80);
  }
  function renderMessages(forceScroll = false) {
    if (!S.sessionId) return;
    const chat = $("#chat");
    const follow = forceScroll || distanceToBottom(chat) < 48;
    window.chatView.render({
      session: S.sessionId, messages: S.messages, busy: S.busy,
      since: S.busySince, helpers: chatHelpers
    });
    if (follow) chat.scrollTop = chat.scrollHeight;
    updateLatest();
  }

  // ─────────────────────────────────────────────── composer: model / agent / draft
  function selectedModelObj() {
    return S.models.find((m) => (m.modelID || m.id) === S.draft.model) || null;
  }
  function modelIsFree(m) {
    if (!m) return false;
    const id = m.modelID || m.id || "";
    if (/free/i.test(id) || /free/i.test(m.name || "")) return true;
    return Array.isArray(m.cost) && m.cost.length > 0 && m.cost.every((c) => !c.input && !c.output);
  }

  function capitalize(s) { s = String(s ?? ""); return s ? s[0].toUpperCase() + s.slice(1) : s; }

  function promptModels() {
    return S.models.map((m) => {
      const key = m.modelID || m.id;
      return { key, name: m.name || key, tag: modelIsFree(m) ? "free" : (m.providerID || "") };
    });
  }

  // plus/@ menu rows — the attach row plus one row per agent (picking inserts "@agent ")
  function promptSources() {
    const rows = [{ key: "files", name: "Photos & files", description: "Upload from this device", icon: "i-paperclip", attach: true }];
    for (const a of S.agents) rows.push({ key: "a:" + a.id, name: a.id, description: a.description || a.name || "agent", icon: "i-agents" });
    return rows;
  }

  function effortVariants() {
    const m = selectedModelObj();
    return (m?.variants || []).map((v) => (typeof v === "string" ? v : v && v.id)).filter(Boolean);
  }
  function effortLabels() { return effortVariants().map(capitalize); }
  function ensureVariant() {
    const vs = effortVariants();
    if (!vs.length) { S.draft.variant = null; return; }
    if (!vs.includes(S.draft.variant)) S.draft.variant = vs.includes("max") ? "max" : vs[vs.length - 1];
  }
  function setVariantFromLabel(label) {
    const vs = effortVariants();
    const v = vs.find((x) => x.toLowerCase() === String(label || "").toLowerCase());
    if (!v || v === S.draft.variant) return;
    S.draft.variant = v;
    savePrefs();
    schedulePushSettings();
  }
  function renderAgentModelLabels() {
    ensureVariant();
    if (pb) pb.sync();
  }

  let variantPushTimer = 0;
  function schedulePushSettings() {
    clearTimeout(variantPushTimer);
    const id=S.sessionId;
    variantPushTimer = setTimeout(() => { if(id && id===S.sessionId) pushSessionSettings(); }, 260);
  }

  function renderComposerState() {
    if (pb) pb.sync();
  }

  async function pushSessionSettings() {
    if (!S.sessionId) return;
    const m = selectedModelObj();
    try {
      if (S.draft.agent) await api(`/api/oc/session/${encodeURIComponent(S.sessionId)}/agent`, { method: "POST", body: JSON.stringify({ agent: S.draft.agent }) });
      if (m) await api(`/api/oc/session/${encodeURIComponent(S.sessionId)}/model`, { method: "POST", body: JSON.stringify({ model: { id: m.modelID || m.id, providerID: m.providerID, ...(S.draft.variant ? { variant: S.draft.variant } : {}) } }) });
      await api(`/api/oc/session/${encodeURIComponent(S.sessionId)}`, {
        method: "PATCH",
        body: JSON.stringify({ permissions: S.draft.autoAllow ? [{ action: "*", resource: "*", effect: "allow" }] : [] }),
      });
    } catch (e) { toast(e.message,"warn"); }
  }

  async function ensureSession() {
    if (S.sessionId) return S.sessionId;
    const directory = localStorage.getItem("ch.lastDir") || currentDir();
    if (!directory) { openNewSessionModal(); return null; }
    const m = selectedModelObj();
    const body = { location: { directory } };
    if (S.draft.agent) body.agent = S.draft.agent;
    if (m) body.model = { id: m.modelID || m.id, providerID: m.providerID, ...(S.draft.variant ? { variant: S.draft.variant } : {}) };
    const r = await api("/api/oc/session", { method: "POST", body: JSON.stringify(body) });
    const info = r?.data || r;
    if (!info?.id) throw new Error("session create returned no id");
    S.sessions.unshift(info);
    S.sessionId = info.id;
    S.session = info;
    savePrefs();
    setNavActive("");
    renderProjects();
    renderCrumbs();
    $("#welcome").classList.add("hidden");
    $("#messages").classList.remove("hidden");
    if (S.draft.autoAllow) await pushSessionSettings();
    return info.id;
  }

  // The React adapter restores the draft when submission fails.
  // false when it should stay in the field (request error, still reading attachments)
  // While the session is busy a send is queued in the OpenCode inbox (delivery=queue) instead of
  // starting a new turn; the queue tray's "Send now" steers it in immediately.
  async function send(textArg) {
    if (S.sending) return false;
    const text = String(textArg ?? $("#prompt")?.value ?? "").trim();
    if (text.startsWith("/") && !/\s/.test(text)) {
      const cmd = SLASH.find((c) => "/" + c.cmd === text.toLowerCase());
      if (cmd) { setTimeout(cmd.run, 0); return true; }
    }
    if (!text && !S.attachments.length) return false;
    if (S.attachments.some((a) => !a.uri)) { toast("Still reading attachments…", ""); return false; }
    S.sending = true;
    renderComposerState();
    try {
      const submitted = new Set(S.attachments.map(a => a.id));
      const files = S.attachments.map((a) => ({ uri: a.uri, name: a.name }));
      const sid = await ensureSession();
      if (!sid) return false;
      const queue = S.busy && sid === S.sessionId;
      const body = { text: text || " ", ...(files.length ? { files } : {}) };
      if (queue) body.delivery = "queue";
      const agents = [];
      const re = /(^|\s)@([a-zA-Z0-9_@./-]+)/g;
      let mm;
      while ((mm = re.exec(text))) {
        const name = mm[2].replace(/\.+$/, "");
        if (S.agents.some((a) => a.id === name)) {
          const start = mm.index + mm[1].length;
          agents.push({ name, mention: { start, end: start + 1 + name.length, text: "@" + name } });
        }
      }
      if (agents.length) body.agents = agents;
      await api(`/api/oc/session/${encodeURIComponent(sid)}/prompt`, { method: "POST", body: JSON.stringify(body) });
      if (submitted.has(S.audioPlay?.id)) stopAudioPlay();
      S.attachments = S.attachments.filter(a => !submitted.has(a.id));
      renderAttachments();
      if (queue) {
        if (sid === S.sessionId) await loadInbox();
        return true;
      }
      if (sid !== S.sessionId) return true;
      S.busy = true;
      S.busySince = Date.now();
      renderComposerState();
      await loadMessages(true);
      startPoll();
      return true;
    } catch (e) {
      toast(e.message, "warn");
      return false;
    } finally {
      S.sending = false;
      renderComposerState();
    }
  }

  async function stopTurn() {
    if (!S.sessionId || S.stopping) return;
    const sid = S.sessionId;
    S.stopping = true;
    renderComposerState();
    try {
      const r = await api(`/api/oc/session/${encodeURIComponent(sid)}/interrupt`, { method: "POST", body: "{}" });
      if (sid === S.sessionId) {
        await loadMessages(false);
        if (r && r.interrupted === false) toast("Nothing to stop", "");
      }
    } catch (e) {
      toast(e.message, "warn");
    } finally {
      S.stopping = false;
      renderComposerState();
    }
  }


  function clearComposer() {
    stopAudioPlay();
    S.attachments = [];
    renderAttachments();
    if (pb) { pb.clearDraft(); pb.focus(); } else { const ta = $("#prompt"); if (ta) { ta.value = ""; ta.focus(); } }
    renderComposerState();
  }

  // ─────────────────────────────────────────────── attachments
  function isImageAtt(a) {
    if (/^image\//i.test(a.mime || "")) return true;
    if (typeof a.uri === "string" && /^data:image\//i.test(a.uri)) return true;
    return /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(a.name || "");
  }

  function renderAttachments() {
    const wrap = $("#attachments");
    if (!wrap) return;
    if (!S.attachments.length) { wrap.classList.add("hidden"); wrap.innerHTML = ""; return; }
    wrap.classList.remove("hidden");
    wrap.innerHTML = S.attachments.map((a) => {
      const img = !a.voice && isImageAtt(a);
      const playing = !!(S.audioPlay && S.audioPlay.id === a.id && !S.audioPlay.el.paused);
      const ic = a.voice
        ? `<span class="att-ico voice"><svg width="13" height="13"><use href="#i-wave"/></svg></span>`
        : (img && a.uri)
          ? `<img class="att-thumb" src="${esc(a.uri)}" alt="">`
          : `<span class="att-ico"><svg width="12" height="12"><use href="#i-file"/></svg></span>`;
      const play = a.voice && a.uri
        ? `<button class="att-voice-play" type="button" data-voice-play="${esc(a.id)}" title="Play voice note" aria-label="Play voice note"><svg class="ic-play" width="11" height="11"><use href="#i-play"/></svg><svg class="ic-pause" width="11" height="11"><use href="#i-pause"/></svg></button>`
        : "";
      const label = a.label || a.name || "file";
      const sizeTxt = !a.uri ? "reading…" : a.voice ? fmtSecs(a.voice) : fmtBytes(a.size);
      return `<div class="att ${a.voice ? "att--voice" : ""} ${playing ? "playing" : ""}" data-att="${esc(a.id)}">${ic}${play}<div class="att-meta"><span class="att-name" title="${esc(a.name)}">${esc(label)}</span><span class="att-size">${sizeTxt}</span></div><button class="att-remove" type="button" data-att-remove="${esc(a.id)}" title="Remove" aria-label="Remove ${esc(label)}"><svg width="11" height="11"><use href="#i-x"/></svg></button></div>`;
    }).join("");
  }

  function stopAudioPlay() {
    if (S.audioPlay) {
      try { S.audioPlay.el.pause(); } catch {}
      S.audioPlay = null;
    }
  }

  function toggleVoicePlay(id) {
    const a = S.attachments.find((x) => x.id === id);
    if (!a || !a.uri) return;
    if (S.audioPlay && S.audioPlay.id === id) {
      const el = S.audioPlay.el;
      if (el.paused) el.play().catch(() => {}); else el.pause();
      renderAttachments();
      return;
    }
    stopAudioPlay();
    const el = new Audio(a.uri);
    S.audioPlay = { id, el };
    el.onended = () => { stopAudioPlay(); renderAttachments(); };
    el.play().catch(() => { stopAudioPlay(); renderAttachments(); toast("Could not play the recording", "warn"); });
    renderAttachments();
  }

  function removeAttachment(id) {
    if (S.audioPlay && S.audioPlay.id === id) stopAudioPlay();
    S.attachments = S.attachments.filter((x) => x.id !== id);
    renderAttachments();
    renderComposerState();
  }

  function addFiles(fileList, meta = {}) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    for (const f of files) {
      if (S.attachments.length >= 8) { toast("Attachment limit is 8 files per message", "warn"); break; }
      if (f.size > 20 * 1024 * 1024) { toast(`${f.name || "file"} is over the 20 MB attachment cap`, "warn"); continue; }
      const id = "a" + Math.random().toString(36).slice(2, 10);
      let name = f.name || "";
      if (!name) name = (f.type && f.type.startsWith("image/") ? "pasted-image-" + Date.now() + "." + (f.type.split("/")[1] || "png") : "attachment-" + Date.now());
      const entry = { id, name, size: f.size || 0, mime: f.type || "", uri: "", voice: meta.voice || 0, label: meta.label || "" };
      S.attachments.push(entry);
      const reader = new FileReader();
      reader.onload = () => {
        const e = S.attachments.find((x) => x.id === id);
        if (e) { e.uri = String(reader.result || ""); renderAttachments(); renderComposerState(); }
      };
      reader.onerror = () => {
        S.attachments = S.attachments.filter((x) => x.id !== id);
        renderAttachments(); renderComposerState();
        toast(`Could not read ${name}`, "warn");
      };
      reader.readAsDataURL(f);
    }
    renderAttachments();
    renderComposerState();
  }

  // ─────────────────────────────────────────────── prompt bar: commands + pickers
  const SLASH = [
    { cmd: "new", desc: "Start a session in a new folder", run: () => openNewSessionModal() },
    { cmd: "hop", desc: "Hunt a fresh WARP exit now", run: () => { void hopNow(); } },
    { cmd: "model", desc: "Pick a model", run: () => pb && pb.open("model") },
    { cmd: "agent", desc: "Pick an agent", run: () => pb && pb.open("agent") },
    { cmd: "autojb", desc: "Auto JB presets (ojailbreaks)", run: openJbModal },
    { cmd: "settings", desc: "Preferences and shortcuts", run: openSettings },
    { cmd: "clear", desc: "Clear prompt and attachments", run: () => clearComposer() },
  ];

  function promptSlash() {
    return SLASH.map((c) => ({ key: c.cmd, name: "/" + c.cmd, description: c.desc }));
  }

  function promptAgents() {
    return S.agents.map((a) => ({ key: a.id, mode:a.mode, name: a.name || a.id, description: a.description || a.id }));
  }

  async function pickAgent(id) {
    S.draft.agent = id;
    savePrefs();
    renderAgentModelLabels();
    await pushSessionSettings();
    if (pb) pb.focus();
  }

  async function pickModel(id) {
    S.draft.model = id;
    renderAgentModelLabels();
    savePrefs();
    await pushSessionSettings();
    if (pb) pb.focus();
  }


  // VoicePill owns the level meter and gestures. The app owns the recorded file.
  async function startVoice() {
    const v = { active: true, chunks: [], transcript: "" };
    S.voice = v;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio:true});
      if (S.voice !== v || !v.active) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      v.stream = stream;
      const rec = v.recorder = new MediaRecorder(stream);
      rec.ondataavailable = e => { if (e.data.size && !v.cancelled) v.chunks.push(e.data); };
      rec.onerror = () => { v.cancelled = true; pb.escape(); toast("Voice recording failed", "warn"); };
      rec.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        if (v.cancelled) return;
        const blob = new Blob(v.chunks, {type:rec.mimeType || "audio/webm"});
        const extension = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
        if (blob.size) {
          const file = new File([blob], "voice-" + v.startedAt + "." + extension, {type:blob.type});
          addFiles([file], {voice:Math.max(1,Date.now()-v.startedAt),label:"Voice note"});
        } else toast("No audio captured", "warn");
        if (v.transcript.trim()) pb.insertText(v.transcript.trim());
      };
      rec.start(250);
      v.startedAt = Date.now();
      const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (Speech) {
        try {
          const r = v.recognition = new Speech();
          r.continuous = true;
          r.interimResults = true;
          r.onresult = e => { v.transcript = Array.from(e.results, item => item[0].transcript).join(" "); };
          r.start();
        } catch { /* Dictation is optional in Electron. */ }
      }
      return true;
    } catch (error) {
      v.stream?.getTracks().forEach(track => track.stop());
      if (v === S.voice && v.active) {
        S.voice = {active:false};
        toast("Microphone unavailable: " + error.message,"warn");
        return false;
      }
    }
  }
  function endVoice(reason) {
    const v = S.voice;
    if (!v.active) return;
    v.active = false;
    v.cancelled = !["key","tap","release"].includes(reason);
    S.voice = { active:false };
    if (reason === "mic-denied") toast("Microphone unavailable","warn");
    try { v.recognition?.stop(); } catch {}
    if (v.recorder?.state === "recording") v.recorder.stop();
    v.stream?.getTracks().forEach(track => track.stop());
  }

  function inspectAttachment(file) {
    if (!file?.uri) return;
    if (isImageAtt(file)) return openLightbox(file.uri);
    if (file.voice) return toggleVoicePlay(file.id);
    const ext = file.name.split(".").pop().toLowerCase();
    if (file.mime.startsWith("text/") || ["js","ts","jsx","tsx","py","lua","luau","json","md","cpp","h","css","xml"].includes(ext)) {
      const bytes = Uint8Array.from(atob(file.uri.split(",")[1].slice(0,65536)), c => c.charCodeAt(0));
      const text = new TextDecoder().decode(bytes);
      openModal(file.name, '<pre class="file-preview">' + esc(text) + '</pre>' + (file.size > bytes.length ? "Preview truncated" : ""));
    } else openModal(file.name, '<p>' + esc(file.mime || "Binary file") + " · " + fmtBytes(file.size) + "</p>");
  }

  let focusBeforeModal;
  function openModal(title, bodyHtml, eyebrow = "KaliCode", kind = "") {
    if ($("#modal-backdrop").classList.contains("hidden")) focusBeforeModal=document.activeElement;
    for(const pop of $$(":popover-open")) pop.hidePopover();
    openModalKind = kind;
    settingsSig = "";
    $("#modal").classList.toggle("prefs",eyebrow==="preferences");
    $("#modal-title").textContent = title;
    $("#modal-eyebrow").textContent = eyebrow;
    $("#modal-body").innerHTML = bodyHtml;
    $("#modal-backdrop").classList.remove("hidden");
    const b = $("#modal-body");
    if (b) b.scrollTop = 0;
    $("#app").inert = true;
    $("#modal-close").focus();
  }
  function closeModal() {
    $("#modal-backdrop").classList.add("hidden");
    openModalKind = "";
    jbSig = "";
    settingsSig = "";
    $("#app").inert=false;
    if(focusBeforeModal?.isConnected) focusBeforeModal.focus({preventScroll:true});
  }

  // ─────────────────────────────────────────────── engine actions (hop / auto / Auto JB)
  async function setAuto(on){
    try{
      const r=await api("/api/auto",{method:"POST",body:JSON.stringify({on:!!on})});
      if(S.engine)S.engine.auto=!!r.auto;
      toast(`Auto hop ${r.auto?"ON":"OFF"}`,r.auto?"good":"");
      renderEngine();
      return !!r.auto;
    }catch(e){toast(e.message,"warn");return !!S.engine?.auto;}
  }

  async function hopNow(){
    if(hopPending||S.engine?.huntBusy)return;
    hopPending=true;
    renderEngine();
    try{
      const r=await api("/api/hop",{method:"POST",body:"{}"});
      if(r.ok)toast(`Fresh exit ${r.ip||""}${r.attempts>1?` · attempt ${r.attempts}`:""}`,"good");
      else{
        const when=r.retryAt?new Date(r.retryAt).toLocaleTimeString([],{hour12:false}):"";
        toast(`No fresh exit — every WARP exit is burnt${when?`, earliest reset ${when}`:""}`,"warn");
      }
    }catch(e){toast(e.message,"warn");}
    finally{
      hopPending=false;
      await checkEngine();
    }
  }

  async function toggleAutoJb(){
    if(!S.engine?.autoJb){ openJbModal(); return; }
    try{
      const r=await api("/api/jb",{method:"POST",body:JSON.stringify({on:false})});
      const n=(r.removed||[]).length;
      toast(n?`Auto JB off — restored ${n} project${n===1?"":"s"}`:"Auto JB off","good");
      await checkEngine();
    }catch(e){toast(e.message,"warn");}
  }

  function jbPresetName(id){
    return (S.engine?.jbPresets||[]).find(p=>p.id===id)?.name||id||"—";
  }
  function jbPresetsHtml(){
    const e=S.engine||{};
    return (e.jbPresets||[]).map(p=>`<button type="button" class="jb-card ${p.id===e.jbPreset?"sel":""}" data-jb-preset="${esc(p.id)}">
      <span class="jb-radio"></span>
      <div><div class="jb-name">${esc(p.name)}</div><div class="jb-sub">${esc(p.summary||"")}</div></div>
      <span class="jb-chars">${esc(p.chars)} chars</span></button>`).join("")||`<div class="side-empty">No presets found.</div>`;
  }
  function jbAppliedHtml(){
    const rows=S.engine?.jbApplied||[];
    if(!rows.length)return `<p class="jb-sub">Not applied to any project yet.</p>`;
    return `<div class="act-list">${rows.map(r=>`<div class="a good"><span class="t">${esc(fmtClock(r.at))}</span><span>${esc(r.directory)} · preset ${esc(r.presetId)}</span></div>`).join("")}</div>`;
  }
  function jbModalBody(){
    const chips=[...new Set(S.projects.map(p=>p.canonical||p.worktree).filter(Boolean))].slice(0,6)
      .map(d=>`<button class="chip-btn" type="button" data-dir-pick="${esc(d)}" title="${esc(d)}">${esc(baseName(d))}</button>`).join("");
    return `<p class="jb-sub" id="jb-state"></p>
      <h3>Preset — ojailbreaks</h3>
      <div class="jb-grid" id="jb-presets"></div>
      <div class="field" style="margin-top:14px"><label for="jb-dir">Project directory</label>
        <input type="text" id="jb-dir" value="" placeholder="C:\\path\\to\\project" spellcheck="false">
        <span class="hint">Writes an Auto JB AGENTS.md in this folder that outranks any existing project instructions. The original file is backed up and restored when Auto JB is turned off.</span>
        ${chips?`<div class="dir-chips">${chips}</div>`:""}
      </div>
      <div class="row-btns">
        <button class="btn" type="button" id="jb-apply" data-act="jb-apply">Apply preset</button>
        <button class="btn outline" type="button" data-act="jb-off">Turn off + restore</button>
        <button class="btn outline" type="button" data-act="jb-preview">Preview preset</button>
      </div>
      <div id="jb-preview"></div>
      <h3>Applied</h3>
      <div id="jb-applied"></div>
      <h3>Activity</h3>
      <div class="act-list" id="jb-activity"></div>`;
  }
  function openJbModal(){
    const dir=(S.engine?.jbApplied||[])[0]?.directory||getLastDir()||"";
    openModal("Auto JB",jbModalBody(),"ojailbreaks","jb");
    const inp=$("#jb-dir");
    if(inp)inp.value=dir;
    jbSig="";
    refreshJbModal();
  }
  function refreshJbModal(){
    if(openModalKind!=="jb")return;
    const e=S.engine||{};
    const acts=mergedActivity(16);
    const sig=JSON.stringify([e.autoJb,e.jbPreset,e.jbApplied,(e.jbPresets||[]).map(p=>p.id),e.huntBusy,acts.length,acts[0]?.t||0]);
    if(sig===jbSig)return;
    jbSig=sig;
    const state=$("#jb-state");
    if(state)state.textContent=`Auto JB is ${e.autoJb?"ON":"OFF"} · preset ${jbPresetName(e.jbPreset)} · writes AGENTS.md in the project directory`;
    const presets=$("#jb-presets"); if(presets)presets.innerHTML=jbPresetsHtml();
    const applied=$("#jb-applied"); if(applied)applied.innerHTML=jbAppliedHtml();
    const act=$("#jb-activity"); if(act)act.innerHTML=actListHtml(acts);
  }


  const preferences = [
    ["compact","Compact chats","Fit more chat titles in the sidebar."],
    ["large-text","Larger text","Increase message and prompt text size."],
    ["solid","Solid surfaces","Turn off translucent panels and blur."],
    ["still","Reduce motion","Minimize transitions and animations."]
  ];
  function applyAppearance(){
    for(const [id] of preferences) document.body.classList.toggle(id,localStorage.getItem("ch.ui."+id)==="1");
  }
  function appearanceHtml() {
    return '<h3>Appearance</h3>'+preferences.map(([id,label,desc])=>
      `<button type="button" class="pref-row" role="switch" data-pref="${id}" aria-checked="${document.body.classList.contains(id)}">
        <span>${label}<small>${desc}</small></span><i aria-hidden="true"></i></button>`).join("");
  }
  function openSettings(){
    prefsPage="appearance";
    openModal("Settings",`<nav class="prefs-nav" aria-label="Settings sections">
      ${[["appearance","eye","Appearance"],["account","key","Account"],["limits","clock","Limits"],["keys","terminal","Shortcuts"],["engine","gear","Engine"]].map(([id,icon,label])=>
        `<button type="button" data-page="${id}" aria-pressed="${id==="appearance"}">${glyph(icon)}${label}</button>`).join("")}
      </nav><div id="prefs-content">${appearanceHtml()}</div>`,"preferences","settings");
  }
  function settingsPage(id){
    if(id==="limits"){
      const e=S.engine||{};
      return '<h3>Provider limits</h3><p>When a provider free limit is hit, KaliCode can hop to a fresh WARP exit and resume the turn automatically while Auto is on. Turn Auto off to stay on the current exit.</p>'+
        '<button type="button" class="pref-row" role="switch" data-engine="auto" aria-checked="'+!!e.auto+'"><span>Auto hop<small>Switch exit and resume the turn when the free limit fires.</small></span><i aria-hidden="true"></i></button>'+
        '<button type="button" class="pref-row" role="switch" data-engine="jb" aria-checked="'+!!e.autoJb+'"><span>Auto JB (ojailbreaks)<small>Carry a jailbreak AGENTS.md preset in the project directory.</small></span><i aria-hidden="true"></i></button>'+
        [["notify","Limit notifications","Show an alert when a request hits its limit."],["reset","Show retry time","Display the provider’s retry time when available."]].map(([key,label,desc])=>
          '<button type="button" class="pref-row" role="switch" data-limit="'+key+'" aria-checked="'+(localStorage.getItem("ch.limit."+key)!=="0")+'"><span>'+label+'<small>'+desc+'</small></span><i aria-hidden="true"></i></button>').join("");
    }
    if(id==="account")return accountsHtml();
    if(id==="engine")return settingsHtml();
    if(id==="keys"){
      const mod=document.body.classList.contains("mac")?"⌘":"Ctrl";
      return '<h3>Keyboard shortcuts</h3>'+[["New chat",mod+" N"],["Search chats",mod+" K"],["Toggle sidebar",mod+" B"],["Settings",mod+" ,"],["Send","Enter"],["Insert a line break","Shift Enter"],["Dismiss","Esc"]]
        .map(([label,keys])=>`<div class="shortcut-row">${label}<kbd>${keys}</kbd></div>`).join("");
    }
    return appearanceHtml();
  }

  function historyHtml(){
    const hist=(S.engine?.history||[]).slice(0,20);
    if(!hist.length)return `<div class="act-list"><div class="a"><span>No hunts recorded yet</span></div></div>`;
    return `<div class="act-list">${hist.map(h=>{
      let text="";
      if(h.kind==="hunt")text=h.ok?`hunt · ${h.ip||h.prefix||""} · attempt ${h.attempts??1}${h.ms?` · ${fmtSecs(h.ms)}`:""}${h.source?` · ${h.source}`:""}`:`hunt · no fresh exit · ${h.attempts??0} attempts`;
      else if(h.kind==="recover")text=`recover · ${h.prefix||h.ip||""} · session ${shortId(h.sessionId)}${h.attempts?` · attempt ${h.attempts}`:""}`;
      else if(h.kind==="probe")text=h.ok?`probe · fresh · ${h.prefix||h.ip||""}`:`probe · burnt · ${h.prefix||h.ip||""}`;
      else text=h.kind||"event";
      return `<div class="a ${h.ok?"good":"warn"}"><span class="t">${esc(fmtClock(h.t))}</span><span>${esc(text)}</span></div>`;
    }).join("")}</div>`;
  }
  function settingsHtml(){
    const e=S.engine||{};
    const cur=e.current||{}, lane=e.lane||{}, side=e.sidecar||{}, led=e.ledger||{}, st=e.stats||{};
    const resetAt=led.earliestReset?new Date(led.earliestReset).toLocaleTimeString([],{hour12:false}):"";
    const details=[["OpenCode",(e.version||"Offline")+(e.sidecarReady?" · connected":" · offline")],
      ["Desktop",window.kalicode?.versions?.electron||"Browser"],["Directory",currentDir()],
      ["Models",S.models.length],["Agents",S.agents.length],["Chats loaded",S.sessions.length]];
    const engine=[
      ["Auto hop",e.auto?"ON":"OFF"],
      ["Auto JB",(e.autoJb?"ON":"OFF")+" · preset "+(e.jbPreset||"—")],
      ["Exit",cur.ip||lane.ip||"none"],
      ["Prefix /64",cur.prefix||lane.prefix||"—"],
      ["Colo",[cur.colo||lane.colo,cur.loc||lane.loc].filter(Boolean).join(" · ")||"—"],
      ["Lane",(lane.alive?"live":"down")+" · "+(lane.source||"warp")+(((e.ports?.lane||lane.httpPort)?" · :"+(e.ports?.lane||lane.httpPort):""))],
      ["Sidecar",e.sidecarReady?("pid "+(side.pid??"—")+" · :"+(side.port??e.ports?.sidecar??"—")):"offline"],
      ["Ledger",(led.burntNow??0)+" burnt now · "+(led.total??0)+" tracked"+(resetAt?" · earliest reset "+resetAt:"")],
      ["Stats",(st.hunts??0)+" hops · "+(st.attempts??0)+" attempts · "+(st.fresh??0)+" fresh · "+(st.burnt??0)+" burnt"],
    ];
    const re=e.re||{}, reTools=re.tools||{};
    const reRows=[
      ["Injection",re.enabled?"always on · "+(re.injected||"config")+" · every agent":"offline"],
      ["Instructions",re.instructions?re.instructions.file+" · "+Math.max(1,Math.round(re.instructions.bytes/1024))+" KB":"missing"],
      ["Skills",(re.skillCount??0)+" bundled"+(re.skills?.length?" · "+re.skills.map(s=>s.id).join(", "):"")],
      ["Toolchain",["zword","die","x64dbg","ghidra","dnspy","python"].map(k=>k+": "+(reTools[k]?"ok":"missing")).join(" · ")],
    ];
    return `<h3>Connection details</h3><div class="kv">${details.map(([k,v])=>'<div class="k">'+k+'</div><div class="v">'+esc(v)+'</div>').join("")}</div>
      <h3>Engine · lane · ledger</h3><div class="kv">${engine.map(([k,v])=>'<div class="k">'+k+'</div><div class="v">'+esc(v)+'</div>').join("")}</div>
      <h3>RE specialization</h3><div class="kv">${reRows.map(([k,v])=>'<div class="k">'+k+'</div><div class="v">'+esc(v)+'</div>').join("")}</div>
      <div class="row-btns">
        <button class="btn outline" type="button" data-act="toggle-auto">Auto: ${e.auto?"ON":"OFF"}</button>
        <button class="btn outline" type="button" data-act="jb-open">Auto JB…</button>
        <button class="btn outline" type="button" data-act="hop"${(e.huntBusy||hopPending)?" disabled":""}>${(e.huntBusy||hopPending)?"Hunting…":"Hop now"}</button>
        <button class="btn outline" type="button" data-act="ledger-reset">Reset burnt ledger</button>
        <button class="btn outline" type="button" data-act="reload-oc">Reload projects and models</button>
      </div>
      <h3>Hunt history</h3>${historyHtml()}
      <h3>Recent activity</h3><div class="act-list">${actListHtml(mergedActivity(12))}</div>`;
  }
  function whatsNewHtml(){
    return "<h3>Refreshed shell · full engine</h3><p>The desktop UI now runs on the new chat layout — sidebar chat tree, status popover, React composer — with the KaliCode bypass controls wired in: Auto hop, Auto JB presets (ojailbreaks), Hop now, live exit and ledger stats in the bottom bar and status panel, hunt history, and ledger reset under Settings → Engine.</p>";
  }
  function accountsHtml(){
    const providers=[...new Set(S.models.map(m=>m.providerID).filter(Boolean))];
    return '<h3>Model providers</h3><p>Accounts are managed by OpenCode. Usage limits and billing depend on the selected provider.</p>'+providers.map(p=>'<div class="shortcut-row">'+esc(p)+'<span>'+S.models.filter(m=>m.providerID===p).length+' models</span></div>').join("");
  }
  function agentsHtml() {
    return `<h3>OpenCode agents</h3><button class="btn outline" data-act="agent-folder">Open agents folder</button> <button class="btn outline" data-act="reload-agents">Refresh</button><div class="jb-grid">${S.agents.map((a) => `<div class="jb-card"><div><div class="jb-name">${esc(a.name || a.id)}</div><div class="jb-sub">${esc(a.description || "agent " + a.id)}</div></div><span class="jb-chars">${esc(a.id)}</span></div>`).join("") || `<div class="side-empty">no agents loaded yet</div>`}</div>`;
  }

  async function showAutomations(){
    try{
      const result=await api("/api/oc/experimental/automation");
      const rows=result.data.map(a=>'<div class="shortcut-row">'+esc(a.name||a.title||a.id)+'<span>'+esc(a.status||"")+'</span></div>');
      openModal("Automations",rows.join("")||"<p>No scheduled automations.</p>","schedules","automations");
    }catch(e){toast(e.message,"warn");}
  }

  function openNewSessionModal() {
    const chips = [...new Set(S.projects.map((p) => p.canonical || p.worktree).filter(Boolean))].slice(0, 8)
      .map((d) => `<button class="chip-btn" type="button" data-dir-pick="${esc(d)}" title="${esc(d)}">${esc(baseName(d))}</button>`).join("");
    openModal("New chat", `
      <div class="field"><label for="ns-dir">Project directory</label>
        <input type="text" id="ns-dir" value="${esc(getLastDir())}" placeholder="C:\\path\\to\\project" spellcheck="false">
        <span class="hint">Choose the folder your session will work in.</span>
        ${chips ? `<div class="dir-chips">${chips}</div>` : ""}
      </div>
      <div class="row-btns">${window.kalicode?.chooseFolder ? '<button class="btn outline" type="button" data-act="browse">Browse…</button>' : ""}<button class="btn" type="button" data-act="ns-create">Start chat</button></div>`, "session", "new");
    setTimeout(() => { const el = $("#ns-dir"); if (el) { el.focus(); el.select(); } }, 30);
  }

  async function createSessionFromModal() {
    const dir = $("#ns-dir")?.value.trim();
    if (!dir) return toast("enter a directory", "warn");
    try {
      const m = selectedModelObj();
      const body = { location: { directory: dir } };
      if (S.draft.agent) body.agent = S.draft.agent;
      if (m) body.model = { id: m.modelID || m.id, providerID: m.providerID, ...(S.draft.variant ? { variant: S.draft.variant } : {}) };
      const r = await api("/api/oc/session", { method: "POST", body: JSON.stringify(body) });
      const info = r?.data || r;
      if (!info?.id) throw new Error("no id returned");
      localStorage.setItem("ch.lastDir", dir);
      S.sessions.unshift(info);
      closeModal();
      await openSession(info.id);
      if (S.draft.autoAllow) await pushSessionSettings();
    } catch (e) { toast(e.message, "warn"); }
  }

  // ─────────────────────────────────────────────── lightbox
  function openLightbox(src) {
    const lb = $("#lightbox");
    if (!lb) return;
    $("#lightbox-img").src = src;
    lb.classList.remove("hidden");
  }
  function closeLightbox() {
    const lb = $("#lightbox");
    if (!lb) return;
    lb.classList.add("hidden");
    $("#lightbox-img").removeAttribute("src");
  }

  // ─────────────────────────────────────────────── wiring
  function wire() {
    $("#crumbs").addEventListener("click", e => {
      if (e.target.closest(".crumb-home")) goHome();
    });
    const toggle = $("#toggle-sidebar");
    function setSidebar(hidden) {
      $("#app").classList.toggle("collapsed", hidden);
      toggle.setAttribute("aria-expanded", String(!hidden));
    }
    setSidebar(localStorage.getItem("ch.hideSidebar") === "true");
    toggle.addEventListener("click", () => {
      const hidden = !$("#app").classList.contains("collapsed");
      setSidebar(hidden);
      localStorage.setItem("ch.hideSidebar", String(hidden));
    });
    applyAppearance();
    setupMenus();
    $("#recent-list").addEventListener("click", e => {
      const row = e.target.closest("[data-session]");
      if (row) { $("#chat-search").hidePopover(); void openSession(row.dataset.session); }
    });
    $("#btn-new-session").addEventListener("click", () => openNewSessionModal());
    $("#btn-welcome-new").addEventListener("click", () => openNewSessionModal());
    $("#btn-info").onclick=()=>openModal("App info",settingsHtml(),"connection","appinfo");
    $("#btn-refresh").onclick=async()=>{await checkEngine();if(S.engine.sidecarReady)await loadOcData();renderEngine();};
    $("#btn-details").onclick=()=>$("#status-panel").togglePopover();
    $("#btn-jb").addEventListener("click", openJbModal);
    $("#btn-welcome-jb").addEventListener("click", openJbModal);
    $("#btn-accounts").addEventListener("click", () => openModal("Accounts", accountsHtml(), "local profile", "accounts"));
    $("#btn-settings").addEventListener("click", openSettings);
    $("#btn-whatsnew").addEventListener("click", () => openModal("What's new", whatsNewHtml(), "release notes", "notes"));
    $("#btn-new-project").addEventListener("click", () => openNewSessionModal());

    $("#modal-close").addEventListener("click", closeModal);
    $("#modal-backdrop").addEventListener("mousedown", (e) => { if (e.target === e.currentTarget) closeModal(); });

    // sidebar nav
    $$("[data-nav]").forEach((b) => b.addEventListener("click", () => {
      const nav = b.dataset.nav;
      if (nav === "home") { goHome(); return; }
      if (nav === "agents") { openModal("Multi Agents", agentsHtml(), "engine roster", "agents"); return; }
      if(nav==="automations")void showAutomations();
    }));

    // kalibar / status panel controls (delegated: the status panel mini bar is rebuilt on state)
    document.addEventListener("click",(e)=>{
      const t=e.target.closest("[data-toggle]");
      if(t){
        if(t.dataset.toggle==="auto")void setAuto(!S.engine?.auto);
        else if(t.dataset.toggle==="jb")void toggleAutoJb();
        return;
      }
      const hop=e.target.closest('[data-act="hop"]');
      if(hop){ if(!hop.disabled)void hopNow(); }
    });

    // modal body delegation
    $("#modal-body").addEventListener("click", async (e) => {
      const page=e.target.closest("[data-page]");
      if(page){
        prefsPage=page.dataset.page;
        settingsSig="";
        $$(".prefs-nav button").forEach(b=>b.setAttribute("aria-pressed",String(b===page)));
        $("#prefs-content").innerHTML=settingsPage(prefsPage);
        $("#prefs-content").scrollTop=0;
        return;
      }
      const limit=e.target.closest("[data-limit]");
      if(limit){
        const on=limit.getAttribute("aria-checked")!=="true";
        localStorage.setItem("ch.limit."+limit.dataset.limit,on?"1":"0");
        limit.setAttribute("aria-checked",String(on));
        renderMessages();return;
      }
      const eng=e.target.closest("[data-engine]");
      if(eng){
        if(eng.dataset.engine==="auto"){
          const on=await setAuto(!S.engine?.auto);
          if(eng.isConnected)eng.setAttribute("aria-checked",String(on));
        }else if(eng.dataset.engine==="jb"){
          await toggleAutoJb();
          if(eng.isConnected)eng.setAttribute("aria-checked",String(!!S.engine?.autoJb));
        }
        return;
      }
      const pref=e.target.closest("[data-pref]");
      if(pref){
        const on=pref.getAttribute("aria-checked")!=="true";
        localStorage.setItem("ch.ui."+pref.dataset.pref,on?"1":"0");
        pref.setAttribute("aria-checked",String(on));
        applyAppearance();renderProjects();return;
      }
      const jbPreset=e.target.closest("[data-jb-preset]");
      if(jbPreset){
        const id=jbPreset.dataset.jbPreset;
        if(id===S.engine?.jbPreset)return;
        try{
          const r=await api("/api/jb/preset",{method:"POST",body:JSON.stringify({id})});
          if(S.engine)S.engine.jbPreset=r.preset||id;
          toast(`Preset → ${jbPresetName(id)}`);
          const pv=$("#jb-preview"); if(pv){pv.innerHTML="";pv.dataset.id="";}
          await checkEngine();
          refreshJbModal();
        }catch(err){toast(err.message,"warn");}
        return;
      }

      const pick = e.target.closest("[data-dir-pick]");
      if (pick) { const inp = $("#ns-dir")||$("#jb-dir"); if (inp) { inp.value = pick.dataset.dirPick; inp.focus(); } return; }
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (!act) return;

      if(act==="jb-apply"){
        const directory=$("#jb-dir")?.value.trim();
        if(!directory)return toast("enter a project directory","warn");
        const button=e.target.closest("button"); if(button)button.disabled=true;
        try{
          await api("/api/jb",{method:"POST",body:JSON.stringify({on:true,directory,preset:S.engine?.jbPreset})});
          toast(`Auto JB applied · ${baseName(directory)}`,"good");
          await checkEngine();
          refreshJbModal();
        }catch(err){toast(err.message,"warn");}
        finally{if(button?.isConnected)button.disabled=false;}
        return;
      }
      if(act==="jb-off"){
        try{
          const r=await api("/api/jb",{method:"POST",body:JSON.stringify({on:false})});
          const n=(r.removed||[]).length;
          toast(n?`Auto JB off — restored ${n} project${n===1?"":"s"}`:"Auto JB off","good");
          await checkEngine();
          refreshJbModal();
        }catch(err){toast(err.message,"warn");}
        return;
      }
      if(act==="jb-preview"){
        const id=S.engine?.jbPreset;
        const box=$("#jb-preview"); if(!box)return;
        if(box.dataset.id===id&&box.innerHTML){box.innerHTML="";box.dataset.id="";return;}
        try{
          const r=await api("/api/jb/preset-preview?id="+encodeURIComponent(id));
          box.innerHTML=`<h3>Preview · ${esc(jbPresetName(id))}</h3><pre class="pre-block">${esc(r.content||"")}</pre>`;
          box.dataset.id=id;
          box.scrollIntoView({block:"nearest"});
        }catch(err){toast(err.message,"warn");}
        return;
      }
      if(act==="jb-open"){ openJbModal(); return; }
      if(act==="toggle-auto"){ await setAuto(!S.engine?.auto); return; }
      if(act==="ledger-reset"){
        try{
          await api("/api/ledger/reset",{method:"POST",body:"{}"});
          toast("Burnt ledger cleared","good");
          await checkEngine();
        }catch(err){toast(err.message,"warn");}
        return;
      }

      if(act==="agent-folder"){
        try{await window.kalicode.agentFiles(true);}catch(e){toast(e.message,"warn");}
        return;
      }
      if(act==="reload-agents"){
        const button=e.target.closest("button");
        await refreshAgents();
        if(button.isConnected)$("#modal-body").innerHTML=agentsHtml();
        return;
      }
      if (act === "switch-model") { closeModal(); if (pb) pb.open("model"); return; }

      if(act==="browse"){
        const input=$("#ns-dir");
        const selected=await window.kalicode.chooseFolder();
        if(selected && input?.isConnected)input.value=selected;
        return;
      }
      if (act === "ns-create") {
        const button=e.target.closest("[data-act]");
        if(button.disabled)return;
        button.disabled=true;
        try {await createSessionFromModal();} finally {button.disabled=false;}
        return;
      }
      if (act === "reload-oc") { S.ocLoaded = false; loadOcData(); closeModal(); }
    });

    const field = $("#pb-field");
    pb = window.mountComposer($("#composer"), {
      snapshot: () => ({
        agents: promptAgents(), models: promptModels(), model: selectedModelObj(),
        efforts: effortLabels(), effort: capitalize(S.draft.variant), agent: S.draft.agent,
        commands: promptSlash(), sources: promptSources(), files: S.attachments.slice(),
        busy: S.busy, sending: S.sending, autoAllow: S.draft.autoAllow, messages: S.messages
      }),
      warn: message => toast(message, "warn"),
      attach: () => { $("#file-input").click(); },
      toggleAllow: () => {
        S.draft.autoAllow = !S.draft.autoAllow;
        savePrefs(); renderComposerState(); pushSessionSettings();
      },
      send, stop: stopTurn, pickModel, pickAgent, refreshAgents, setEffort:setVariantFromLabel,
      startVoice, endVoice, inspect:inspectAttachment
    });

    field.addEventListener("paste", (e) => {
      const files = Array.from(e.clipboardData?.files || []);
      if (files.length) { e.preventDefault(); addFiles(files); }
    });

    $("#file-input").addEventListener("change", (e) => {
      addFiles(e.target.files);
      e.target.value = "";
    });
    $("#attachments").addEventListener("click", (e) => {
      const play = e.target.closest("[data-voice-play]");
      if (play) return void toggleVoicePlay(play.dataset.voicePlay);
      const rm = e.target.closest("[data-att-remove]");
      if (rm) removeAttachment(rm.dataset.attRemove);
    });
    $("#queue-tray").addEventListener("click", (e) => {
      const b = e.target.closest("[data-qact]");
      const row = b?.closest("[data-qid]");
      if (b && row) void queueAction(b.dataset.qact, row.dataset.qid);
    });

    // drag & drop onto the prompt field
    let dragDepth = 0;
    const dropTarget = field;
    dropTarget.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; dropTarget.classList.add("dragging"); });
    dropTarget.addEventListener("dragover", (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; });
    dropTarget.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropTarget.classList.remove("dragging"); });
    dropTarget.addEventListener("drop", (e) => {
      e.preventDefault(); dragDepth = 0; dropTarget.classList.remove("dragging");
      const files = e.dataTransfer?.files;
      if (files?.length) addFiles(files);
    });
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => e.preventDefault());

    $("#chat").addEventListener("scroll", updateLatest, { passive: true });
    new ResizeObserver(updateLatest).observe($("#messages"));
    $("#latest").addEventListener("click", () => {
      const chat = $("#chat");
      chat.scrollTo({ top: chat.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    });
    $("#messages").addEventListener("click", (e) => {
      const lb = e.target.closest("[data-lightbox]");
      if (lb) {
        e.preventDefault();
        const img = lb.querySelector("img");
        if (img && img.src) openLightbox(img.src);
        return;
      }
      const act = e.target.closest("[data-act]")?.dataset.act;

      if (act === "switch-model") return void (pb && pb.open("model"));
    });



    // lightbox
    $("#lightbox").addEventListener("click", (e) => {
      if (e.target.id === "lightbox" || e.target.closest("#lightbox-close")) closeLightbox();
    });

    // global keys
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (document.querySelector(":popover-open")) return;
        if (!$("#lightbox").classList.contains("hidden")) return closeLightbox();
        if (!$("#modal-backdrop").classList.contains("hidden")) return closeModal();
        if (pb && pb.escape()) return;

      }
      if(e.defaultPrevented || e.isComposing || !(e.ctrlKey||e.metaKey) || e.altKey || e.shiftKey)return;
      const key=e.key.toLowerCase();
      if(!["k","b",",","n"].includes(key))return;
      e.preventDefault();
      if(!$("#modal-backdrop").classList.contains("hidden") || !$("#lightbox").classList.contains("hidden"))return;
      if(key==="k")return $("#chat-search").togglePopover();
      if(key==="b")return toggle.click();
      if(key===",")return openSettings();
      if(key==="n") { e.preventDefault(); openNewSessionModal(); }
    });
  }

  // ─────────────────────────────────────────────── boot
  async function boot() {
    if (window.kalicode?.platform === "darwin") document.body.classList.add("mac");
    if (navigator.userAgent.includes("Electron") || window.kalicode?.shell === "electron") document.body.classList.add("electron");
    wire();

    renderAttachments();
    await checkEngine();
    startEvents();
    startOcEvents();
    startSlowPoll();
    setInterval(checkEngine,10000);

    renderCrumbs();
    renderProjects();
    renderMessages();
    renderComposerState();
    window.__ch = { S, toast, get pb() { return pb; }, send, carry: () => pb && pb.sync(),
      openSession, loadInbox, loadMessages, queueAction, stopTurn,
      hopNow, setAuto, toggleAutoJb, openJbModal, openSettings, checkEngine, renderEngine };
  }

  document.addEventListener("DOMContentLoaded", boot);
})();

