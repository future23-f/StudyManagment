/* StudyDesk – front-end (vanilla JS, no build step) */

const SECTIONS = [
  { key: "notes", label: "PDFs & Notes", icon: "📘" },
  { key: "papers", label: "Old Papers", icon: "📝" },
  { key: "other", label: "Other Materials", icon: "📦" },
];
const COLORS = ["#4b5563", "#6b7280", "#9ca3af", "#374151", "#57534e", "#64748b", "#0e7490", "#4d7c0f", "#b45309", "#b91c1c", "#6d28d9"];
const $ = (sel, el = document) => el.querySelector(sel);
const view = $("#view");

let subjects = [];
let currentTab = "notes";

/* ----------------------------------------------------------- utilities */
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
async function api(path, opts = {}) {
  const res = await fetch("/api" + path, {
    ...opts,
    headers: opts.body && !(opts.body instanceof Blob) ? { "Content-Type": "application/json" } : opts.headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
function toast(msg, err = false) {
  const t = document.createElement("div");
  t.className = "toast" + (err ? " err" : "");
  t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), 3200);
}
function fmtMin(m) {
  m = Math.round(m || 0);
  const h = Math.floor(m / 60), r = m % 60;
  return h ? `${h}h ${r ? r + "m" : ""}`.trim() : `${r}m`;
}
function fmtSize(b) {
  if (b < 1024) return b + " B";
  if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
  if (b < 1073741824) return (b / 1048576).toFixed(1) + " MB";
  return (b / 1073741824).toFixed(2) + " GB";
}
function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T00:00:00" : iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
function todayISO() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function daysUntil(iso) {
  if (!iso) return null;
  const a = new Date(todayISO() + "T00:00:00"), b = new Date(iso + "T00:00:00");
  return Math.round((b - a) / 86400000);
}
function examChip(iso) {
  const d = daysUntil(iso);
  if (d === null) return "";
  if (d < 0) return `<span class="chip">Exam passed</span>`;
  if (d === 0) return `<span class="chip hot">Exam today!</span>`;
  return `<span class="chip ${d <= 7 ? "hot" : d <= 21 ? "warn" : ""}">Exam in ${d} day${d === 1 ? "" : "s"}</span>`;
}
function fileIcon(name, mime) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const map = {
    pdf: "#dc2626", doc: "#2563eb", docx: "#2563eb", ppt: "#ea580c", pptx: "#ea580c", xls: "#16a34a", xlsx: "#16a34a",
    txt: "#6b7280", md: "#6b7280", zip: "#a16207", rar: "#a16207", mp4: "#7c3aed", mp3: "#db2777",
  };
  let color = map[ext] || (mime?.startsWith("image/") ? "#0891b2" : "#64748b");
  return `<span class="ficon" style="background:${color}">${esc(ext.slice(0, 4).toUpperCase() || "FILE")}</span>`;
}

/* ----------------------------------------------------------- study timer
   Persisted in localStorage so it survives refreshes / navigation. */
const Timer = {
  get() { try { return JSON.parse(localStorage.getItem("studyTimer")) || null; } catch { return null; } },
  set(t) { t ? localStorage.setItem("studyTimer", JSON.stringify(t)) : localStorage.removeItem("studyTimer"); render.timer(); },
  elapsed(t = this.get()) { return t ? t.acc + (t.running ? Date.now() - t.started : 0) : 0; },
  start(subjectId) {
    const t = this.get();
    if (t && t.subjectId !== subjectId) {
      const s = subjects.find((x) => x.id === t.subjectId);
      return toast(`A timer is already running for "${s?.name || "another subject"}". Stop it first.`, true);
    }
    this.set(t ? { ...t, running: true, started: Date.now() } : { subjectId, acc: 0, running: true, started: Date.now() });
  },
  pause() { const t = this.get(); if (t?.running) this.set({ ...t, acc: this.elapsed(t), running: false }); },
  async stop(save = true) {
    const t = this.get();
    if (!t) return;
    const minutes = Math.round(this.elapsed(t) / 60000);
    this.set(null);
    if (save) {
      if (minutes < 1) return toast("Session shorter than 1 minute — not saved.");
      await api(`/subjects/${t.subjectId}/sessions`, { method: "POST", body: JSON.stringify({ minutes, day: todayISO(), note: "Timer session" }) });
      toast(`Logged ${fmtMin(minutes)} of study 🎉`);
      route();
    }
  },
};
function clock(ms) {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

/* ----------------------------------------------------------- rendering */
const render = {
  sidebar() {
    const nav = $("#subjectNav");
    const active = location.hash.match(/^#\/subject\/(\d+)/)?.[1];
    nav.innerHTML = subjects.length
      ? subjects.map((s) => `
          <a class="subject-link ${String(s.id) === active ? "active" : ""}" href="#/subject/${s.id}">
            <span class="dot" style="background:${esc(s.color)}"></span><span class="name">${esc(s.name)}</span>
          </a>`).join("")
      : `<div class="side-empty">No subjects yet</div>`;
    document.querySelector('[data-nav="dashboard"]').classList.toggle("active", !active);
  },

  timer() {
    const t = Timer.get();
    const dock = $("#timerDock");
    if (!t) { dock.classList.add("hidden"); }
    else {
      const s = subjects.find((x) => x.id === t.subjectId);
      dock.classList.remove("hidden");
      dock.innerHTML = `<small>${t.running ? "⏱ Studying" : "⏸ Paused"} · ${esc(s?.name || "")}</small><div class="t">${clock(Timer.elapsed(t))}</div>`;
      dock.onclick = () => (location.hash = `#/subject/${t.subjectId}`);
    }
    const big = $("#bigClock");
    if (big) {
      const mine = t && String(t.subjectId) === big.dataset.sid;
      big.textContent = clock(mine ? Timer.elapsed(t) : 0);
      $("#tStart").textContent = mine && !t.running ? "Resume" : "Start";
      $("#tStart").classList.toggle("hidden", !!(mine && t.running));
      $("#tPause").classList.toggle("hidden", !(mine && t.running));
      $("#tStop").classList.toggle("hidden", !mine);
    }
  },

  async dashboard() {
    const st = await api("/stats");
    const max = Math.max(60, ...st.days.map((d) => d.minutes));
    view.innerHTML = `
      <div class="page-head">
        <div><h1>Dashboard</h1><p>${new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p></div>
        <button class="btn primary" id="newSubj">+ New subject</button>
      </div>
      <div class="stats">
        <div class="panel stat"><div class="label">Today</div><div class="value">${fmtMin(st.today_minutes)}</div></div>
        <div class="panel stat"><div class="label">Last 7 days</div><div class="value">${fmtMin(st.week_minutes)}</div></div>
        <div class="panel stat"><div class="label">Total studied</div><div class="value">${fmtMin(st.total_minutes)}</div></div>
        <div class="panel stat"><div class="label">Streak</div><div class="value">${st.streak} <small>day${st.streak === 1 ? "" : "s"} 🔥</small></div></div>
        <div class="panel stat"><div class="label">Materials saved</div><div class="value">${st.materials}</div></div>
      </div>
      <div class="dash-grid">
        <div class="panel">
          <h2>Study time — last 14 days</h2>
          <div class="chart">
            ${st.days.map((d, i) => `
              <div class="bar-wrap" title="${fmtDate(d.day)}: ${fmtMin(d.minutes)}">
                <div class="bar ${i === 13 ? "today" : ""}" style="height:${(d.minutes / max) * 100}%"></div>
                <span>${new Date(d.day + "T00:00:00").toLocaleDateString(undefined, { weekday: "narrow" })}</span>
              </div>`).join("")}
          </div>
        </div>
        <div class="panel">
          <h2>Recent sessions</h2>
          ${st.recent.length ? `<div class="list">${st.recent.map((r) => `
            <div class="list-item">
              <span class="dot" style="width:10px;height:10px;border-radius:50%;background:${esc(r.subject_color)}"></span>
              <div class="grow"><b>${esc(r.subject_name)}</b><div class="muted" style="font-size:12px">${fmtDate(r.day)}${r.note ? " · " + esc(r.note) : ""}</div></div>
              <b>${fmtMin(r.minutes)}</b>
            </div>`).join("")}</div>` : `<p class="muted">No sessions logged yet. Open a subject and start the timer.</p>`}
        </div>
      </div>
      <div class="panel">
        <h2>Study plan — up next</h2>
        ${st.plan.length ? st.plan.map((t) => `
          <div class="topic">
            <input type="checkbox" data-pdone="${t.id}" title="Mark as finished" />
            <span class="dot" style="width:10px;height:10px;border-radius:50%;flex:none;background:${esc(t.subject_color)}"></span>
            <span class="title"><a href="#/subject/${t.subject_id}" class="muted">${esc(t.subject_name)}</a> · ${esc(t.title)}</span>
            ${dueChip(t.due_date)}
          </div>`).join("") : `<p class="muted">Nothing planned. Open a subject → <b>Study Plan</b> to add tasks.</p>`}
      </div>
      <div class="page-head" style="margin:26px 0 14px"><h1 style="font-size:20px">Your subjects</h1></div>
      ${subjects.length ? `<div class="subject-grid">${subjects.map(subjectCard).join("")}</div>` : `
        <div class="panel empty"><div class="big">📚</div><p>No subjects yet. Create your first subject to start uploading materials and tracking study time.</p>
        <button class="btn primary" id="newSubj2">+ Create a subject</button></div>`}
    `;
    $("#newSubj").onclick = () => subjectModal();
    $("#newSubj2")?.addEventListener("click", () => subjectModal());
    view.querySelectorAll(".subject-card").forEach((c) => (c.onclick = () => (location.hash = `#/subject/${c.dataset.id}`)));
    view.querySelectorAll("[data-cdel]").forEach((b) => (b.onclick = (e) => {
      e.stopPropagation();
      deleteSubject(subjects.find((x) => x.id == b.dataset.cdel));
    }));
    view.querySelectorAll("[data-pdone]").forEach((c) => (c.onchange = async () => {
      await api(`/topics/${c.dataset.pdone}`, { method: "PATCH", body: JSON.stringify({ done: c.checked }) });
      toast("Task finished ✔");
      route();
    }));
  },

  async subject(id) {
    const s = await api(`/subjects/${id}`);
    const goalPct = s.goal_hours > 0 ? Math.min(100, (s.minutes / 60 / s.goal_hours) * 100) : null;
    const topicPct = s.topics_total ? (s.topics_done / s.topics_total) * 100 : 0;
    const counts = { ...s.counts, plan: `${s.topics_done}/${s.topics_total}`, sessions: s.sessions.length };
    if (![...SECTIONS.map((x) => x.key), "plan", "sessions"].includes(currentTab)) currentTab = "notes";

    view.innerHTML = `
      <div class="hero-grid">
        <div class="panel subject-hero" style="--c:${esc(s.color)}">
          <div class="row" style="justify-content:space-between;align-items:flex-start">
            <div>
              <h1>${esc(s.name)}</h1>
              ${s.description ? `<p class="muted" style="margin:6px 0 0">${esc(s.description)}</p>` : ""}
            </div>
            <div class="row">
              <button class="btn sm" id="editSubj">Edit</button>
              <button class="btn sm danger" id="delSubj">Delete</button>
            </div>
          </div>
          <div class="chips" style="margin:14px 0">
            ${examChip(s.exam_date)}
            <span class="chip">⏱ ${fmtMin(s.minutes)} studied</span>
            <span class="chip">📁 ${s.materials.length} file${s.materials.length === 1 ? "" : "s"}</span>
            ${s.last_studied ? `<span class="chip">Last studied ${fmtDate(s.last_studied)}</span>` : ""}
          </div>
          <div style="display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">
            <div style="--c:${esc(s.color)}">
              <div class="progress-label"><span>Study plan done</span><span>${s.topics_done}/${s.topics_total} tasks</span></div>
              <div class="progress"><div style="width:${topicPct}%"></div></div>
            </div>
            ${goalPct !== null ? `<div style="--c:${esc(s.color)}">
              <div class="progress-label"><span>Study goal</span><span>${(s.minutes / 60).toFixed(1)} / ${s.goal_hours} h</span></div>
              <div class="progress"><div style="width:${goalPct}%"></div></div>
            </div>` : ""}
          </div>
        </div>
        <div class="panel timer-box">
          <div class="muted">Study timer</div>
          <div class="clock" id="bigClock" data-sid="${s.id}">00:00:00</div>
          <div class="row">
            <button class="btn primary" id="tStart">Start</button>
            <button class="btn hidden" id="tPause">Pause</button>
            <button class="btn hidden" id="tStop">Stop & save</button>
          </div>
          <button class="btn sm" id="logManual" style="align-self:center">+ Log time manually</button>
        </div>
      </div>

      <div class="panel">
        <div class="tabs">
          ${SECTIONS.map((x) => `<button class="tab" data-tab="${x.key}">${x.icon} ${x.label}<span class="count">${counts[x.key]}</span></button>`).join("")}
          <button class="tab" data-tab="plan">🗓️ Study Plan<span class="count">${counts.plan}</span></button>
          <button class="tab" data-tab="sessions">📅 Sessions<span class="count">${counts.sessions}</span></button>
        </div>
        <div id="tabBody"></div>
      </div>`;

    $("#editSubj").onclick = () => subjectModal(s);
    $("#delSubj").onclick = () => deleteSubject(s);
    $("#tStart").onclick = () => Timer.start(s.id);
    $("#tPause").onclick = () => Timer.pause();
    $("#tStop").onclick = () => Timer.stop(true).catch((e) => toast(e.message, true));
    $("#logManual").onclick = () => sessionModal(s);
    view.querySelectorAll(".tab").forEach((b) => (b.onclick = () => { currentTab = b.dataset.tab; renderTab(s); }));
    renderTab(s);
    render.timer();
  },
};

async function deleteSubject(s) {
  if (!confirm(`Delete "${s.name}"?\n\nThis permanently removes ALL its uploaded files, study plan and sessions.`)) return;
  try {
    await api(`/subjects/${s.id}`, { method: "DELETE" });
    if (Timer.get()?.subjectId === s.id) Timer.set(null);
    toast(`"${s.name}" deleted`);
    if (location.hash === "#/" || !location.hash) route(); else location.hash = "#/";
  } catch (e) { toast(e.message, true); }
}

function subjectCard(s) {
  const files = s.counts.notes + s.counts.papers + s.counts.other;
  const pct = s.topics_total ? (s.topics_done / s.topics_total) * 100 : 0;
  return `
    <div class="panel subject-card" data-id="${s.id}" style="--c:${esc(s.color)}">
      <div class="row" style="justify-content:space-between;align-items:flex-start">
        <h3>${esc(s.name)}</h3>
        <button class="card-del" data-cdel="${s.id}" title="Delete subject">🗑</button>
      </div>
      <div class="desc">${esc(s.description) || "&nbsp;"}</div>
      <div class="chips">
        ${examChip(s.exam_date)}
        <span class="chip">⏱ ${fmtMin(s.minutes)}</span>
        <span class="chip">📘 ${s.counts.notes}</span>
        <span class="chip">📝 ${s.counts.papers}</span>
        <span class="chip">📦 ${s.counts.other}</span>
      </div>
      <div>
        <div class="progress-label"><span>Study plan</span><span>${s.topics_done}/${s.topics_total} done</span></div>
        <div class="progress"><div style="width:${pct}%"></div></div>
      </div>
      <div class="muted" style="font-size:12px">${files} file${files === 1 ? "" : "s"} · ${s.last_studied ? "last studied " + fmtDate(s.last_studied) : "not studied yet"}</div>
    </div>`;
}

/* ----------------------------------------------------------- tabs */
function renderTab(s) {
  view.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === currentTab));
  const body = $("#tabBody");
  if (currentTab === "plan") return renderPlan(s, body);
  if (currentTab === "sessions") return renderSessions(s, body);

  const sec = SECTIONS.find((x) => x.key === currentTab);
  const files = s.materials.filter((m) => m.section === sec.key);
  body.innerHTML = `
    <label class="dropzone" id="drop">
      <input type="file" id="fileInput" multiple hidden />
      <div style="font-size:28px">⬆️</div>
      <div><strong>Click to upload</strong> or drag & drop files into <b>${sec.label}</b></div>
      <div style="font-size:12px;margin-top:4px">PDF, Word, PowerPoint, images, anything — up to 500 MB each</div>
    </label>
    <div class="uploads" id="uploads"></div>
    ${files.length ? `
      <div class="row" style="margin-bottom:10px"><input type="search" id="fileSearch" placeholder="Search ${files.length} file${files.length === 1 ? "" : "s"}…" style="max-width:320px"></div>
      <table class="file-table">
        <thead><tr><th>Name</th><th class="hide-sm">Size</th><th class="hide-sm">Uploaded</th><th></th></tr></thead>
        <tbody>${files.map((f) => `
          <tr data-name="${esc(f.original_name.toLowerCase())}">
            <td><div class="file-name">${fileIcon(f.original_name, f.mime)}<a href="/api/materials/${f.id}/file" target="_blank" rel="noopener">${esc(f.original_name)}</a></div></td>
            <td class="hide-sm muted">${fmtSize(f.size)}</td>
            <td class="hide-sm muted">${fmtDate(f.uploaded_at)}</td>
            <td><div class="actions">
              <a class="btn sm" href="/api/materials/${f.id}/file" target="_blank" rel="noopener">Open</a>
              <a class="btn sm" href="/api/materials/${f.id}/file?download=1">Download</a>
              <select data-move="${f.id}" title="Move to section">
                <option value="">Move…</option>
                ${SECTIONS.filter((x) => x.key !== sec.key).map((x) => `<option value="${x.key}">${x.label}</option>`).join("")}
              </select>
              <button class="btn sm danger" data-del="${f.id}" title="Delete">✕</button>
            </div></td>
          </tr>`).join("")}</tbody>
      </table>` : `<div class="empty"><div class="big">${sec.icon}</div>No ${sec.label.toLowerCase()} yet.</div>`}`;

  const input = $("#fileInput"), drop = $("#drop");
  input.onchange = () => uploadFiles(s, sec.key, input.files);
  ["dragenter", "dragover"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove("drag"); }));
  drop.addEventListener("drop", (ev) => uploadFiles(s, sec.key, ev.dataTransfer.files));

  $("#fileSearch")?.addEventListener("input", (e) => {
    const qv = e.target.value.toLowerCase();
    body.querySelectorAll("tbody tr").forEach((tr) => (tr.style.display = tr.dataset.name.includes(qv) ? "" : "none"));
  });
  body.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    const f = s.materials.find((m) => m.id == b.dataset.del);
    if (!confirm(`Delete "${f.original_name}"? The file will be removed permanently.`)) return;
    await api(`/materials/${f.id}`, { method: "DELETE" }).catch((e) => toast(e.message, true));
    toast("File deleted");
    route();
  }));
  body.querySelectorAll("[data-move]").forEach((sel) => (sel.onchange = async () => {
    if (!sel.value) return;
    await api(`/materials/${sel.dataset.move}`, { method: "PATCH", body: JSON.stringify({ section: sel.value }) }).catch((e) => toast(e.message, true));
    toast("File moved");
    route();
  }));
}

function uploadFiles(s, section, fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const box = $("#uploads");
  let pending = files.length, ok = 0;
  files.forEach((file) => {
    const row = document.createElement("div");
    row.className = "upload-row";
    row.innerHTML = `<div class="row"><span class="grow">${esc(file.name)}</span><span class="muted pct">0%</span></div><div class="progress"><div style="width:0%"></div></div>`;
    box.appendChild(row);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/subjects/${s.id}/materials?section=${section}`);
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const p = Math.round((e.loaded / e.total) * 100);
      row.querySelector(".progress > div").style.width = p + "%";
      row.querySelector(".pct").textContent = p + "%";
    };
    xhr.onloadend = () => {
      if (xhr.status === 201) ok++;
      else {
        let msg = "Upload failed";
        try { msg = JSON.parse(xhr.responseText).error || msg; } catch {}
        toast(`${file.name}: ${msg}`, true);
      }
      if (--pending === 0) {
        if (ok) toast(`Saved ${ok} file${ok === 1 ? "" : "s"}`);
        route();
      }
    };
    xhr.send(file);
  });
}

function dueChip(iso, done = false) {
  if (!iso) return "";
  const d = daysUntil(iso);
  if (done) return `<span class="chip">${fmtDate(iso)}</span>`;
  if (d < 0) return `<span class="chip hot">Overdue · ${fmtDate(iso)}</span>`;
  if (d === 0) return `<span class="chip warn">Today</span>`;
  if (d === 1) return `<span class="chip warn">Tomorrow</span>`;
  return `<span class="chip">${fmtDate(iso)}</span>`;
}

function planRow(t) {
  return `
    <div class="topic ${t.done ? "done" : ""}">
      <input type="checkbox" data-tid="${t.id}" ${t.done ? "checked" : ""} title="${t.done ? "Mark as not finished" : "Mark as finished"}"/>
      <span class="title">${esc(t.title)}</span>
      ${dueChip(t.due_date, t.done)}
      <button class="x-btn" data-tdel="${t.id}" title="Remove task">×</button>
    </div>`;
}

function renderPlan(s, body) {
  const todo = s.topics.filter((t) => !t.done), done = s.topics.filter((t) => t.done);
  const pct = s.topics.length ? Math.round((done.length / s.topics.length) * 100) : 0;
  body.innerHTML = `
    <form class="row wrap" id="topicForm" style="margin-bottom:14px">
      <input type="text" id="topicTitle" class="grow" style="min-width:220px;width:auto" placeholder="Add a task, e.g. “Revise chapter 3” or “Do 2019 paper”" maxlength="300" />
      <input type="date" id="topicDate" style="width:auto" title="Planned date (optional)" />
      <button class="btn primary">Add task</button>
    </form>
    ${s.topics.length ? `
      <div style="margin-bottom:14px;--c:${esc(s.color)}">
        <div class="progress-label"><span>${done.length} of ${s.topics.length} tasks finished</span><span>${pct}%</span></div>
        <div class="progress"><div style="width:${pct}%"></div></div>
      </div>
      <div class="plan-head">To do (${todo.length})</div>
      ${todo.length ? todo.map(planRow).join("") : `<p class="muted" style="padding:6px 4px">All tasks finished 🎉</p>`}
      ${done.length ? `<div class="plan-head" style="margin-top:18px">Finished (${done.length})</div>${done.map(planRow).join("")}` : ""}
    ` : `<div class="empty"><div class="big">🗓️</div>Plan your study for this subject: add tasks with a date and tick the box when each one is finished.</div>`}`;
  $("#topicForm").onsubmit = async (e) => {
    e.preventDefault();
    const title = $("#topicTitle").value.trim();
    if (!title) return;
    await api(`/subjects/${s.id}/topics`, { method: "POST", body: JSON.stringify({ title, due_date: $("#topicDate").value || null }) })
      .catch((er) => toast(er.message, true));
    route();
  };
  body.querySelectorAll("[data-tid]").forEach((c) => (c.onchange = async () => {
    await api(`/topics/${c.dataset.tid}`, { method: "PATCH", body: JSON.stringify({ done: c.checked }) });
    if (c.checked) toast("Task finished ✔");
    route();
  }));
  body.querySelectorAll("[data-tdel]").forEach((b) => (b.onclick = async () => {
    await api(`/topics/${b.dataset.tdel}`, { method: "DELETE" });
    route();
  }));
  setTimeout(() => $("#topicTitle")?.focus(), 0);
}

function renderSessions(s, body) {
  body.innerHTML = `
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <span class="muted">Total: <b style="color:var(--ink)">${fmtMin(s.minutes)}</b> across ${s.sessions.length} session${s.sessions.length === 1 ? "" : "s"}</span>
      <button class="btn sm primary" id="addSess">+ Log time</button>
    </div>
    ${s.sessions.length ? `<div class="list">${s.sessions.map((x) => `
      <div class="list-item">
        <div class="grow"><b>${fmtDate(x.day)}</b>${x.note ? `<div class="muted" style="font-size:12px">${esc(x.note)}</div>` : ""}</div>
        <b>${fmtMin(x.minutes)}</b>
        <button class="x-btn" data-sdel="${x.id}" title="Delete session">×</button>
      </div>`).join("")}</div>` : `<div class="empty"><div class="big">📅</div>No study sessions yet. Use the timer or log time manually.</div>`}`;
  $("#addSess").onclick = () => sessionModal(s);
  body.querySelectorAll("[data-sdel]").forEach((b) => (b.onclick = async () => {
    if (!confirm("Delete this study session?")) return;
    await api(`/sessions/${b.dataset.sdel}`, { method: "DELETE" });
    route();
  }));
}

/* ----------------------------------------------------------- modals */
function modal(html, onMount) {
  const root = $("#modalRoot");
  root.innerHTML = `<div class="modal-bg"><div class="modal">${html}</div></div>`;
  const close = () => (root.innerHTML = "");
  root.querySelector(".modal-bg").addEventListener("mousedown", (e) => e.target === e.currentTarget && close());
  root.querySelectorAll("[data-close]").forEach((b) => (b.onclick = close));
  document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", esc); } });
  onMount(root, close);
}

function subjectModal(s = null) {
  let color = s?.color || COLORS[subjects.length % COLORS.length];
  modal(`
    <h2>${s ? "Edit subject" : "New subject"}</h2>
    <form id="subjForm">
      <label class="field"><span>Name *</span><input type="text" name="name" required maxlength="120" value="${esc(s?.name || "")}" placeholder="e.g. Calculus II" /></label>
      <label class="field"><span>Description</span><textarea name="description" rows="2" maxlength="1000" placeholder="Optional">${esc(s?.description || "")}</textarea></label>
      <div class="row" style="gap:12px">
        <label class="field grow"><span>Exam date</span><input type="date" name="exam_date" value="${esc(s?.exam_date || "")}" /></label>
        <label class="field grow"><span>Study goal (hours)</span><input type="number" name="goal_hours" min="0" step="0.5" value="${s?.goal_hours || ""}" placeholder="e.g. 40" /></label>
      </div>
      <div class="field"><span>Color</span><div class="colors">${COLORS.map((c) => `<span class="swatch ${c === color ? "sel" : ""}" data-c="${c}" style="background:${c}"></span>`).join("")}</div></div>
      <div class="foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${s ? "Save" : "Create"}</button></div>
    </form>`, (root, close) => {
    const form = root.querySelector("#subjForm");
    form.name.focus();
    root.querySelectorAll(".swatch").forEach((sw) => (sw.onclick = () => {
      color = sw.dataset.c;
      root.querySelectorAll(".swatch").forEach((x) => x.classList.toggle("sel", x === sw));
    }));
    form.onsubmit = async (e) => {
      e.preventDefault();
      const body = JSON.stringify({
        name: form.name.value, description: form.description.value, exam_date: form.exam_date.value || null,
        goal_hours: parseFloat(form.goal_hours.value) || 0, color,
      });
      try {
        const res = s ? await api(`/subjects/${s.id}`, { method: "PUT", body }) : await api("/subjects", { method: "POST", body });
        close();
        toast(s ? "Subject updated" : "Subject created");
        await loadSubjects();
        if (s) route(); else location.hash = `#/subject/${res.id}`;
      } catch (er) { toast(er.message, true); }
    };
  });
}

function sessionModal(s) {
  modal(`
    <h2>Log study time — ${esc(s.name)}</h2>
    <form id="sessForm">
      <div class="row" style="gap:12px">
        <label class="field grow"><span>Hours</span><input type="number" name="h" min="0" max="24" value="0" /></label>
        <label class="field grow"><span>Minutes</span><input type="number" name="m" min="0" max="59" value="30" /></label>
      </div>
      <label class="field"><span>Date</span><input type="date" name="day" value="${todayISO()}" max="${todayISO()}" /></label>
      <label class="field"><span>Note</span><input type="text" name="note" maxlength="500" placeholder="What did you study? (optional)" /></label>
      <div class="foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div>
    </form>`, (root, close) => {
    const form = root.querySelector("#sessForm");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const minutes = (parseInt(form.h.value) || 0) * 60 + (parseInt(form.m.value) || 0);
      if (minutes < 1) return toast("Enter at least 1 minute", true);
      try {
        await api(`/subjects/${s.id}/sessions`, { method: "POST", body: JSON.stringify({ minutes, day: form.day.value, note: form.note.value }) });
        close();
        toast(`Logged ${fmtMin(minutes)}`);
        route();
      } catch (er) { toast(er.message, true); }
    };
  });
}

/* ----------------------------------------------------------- router */
async function loadSubjects() {
  subjects = await api("/subjects");
  render.sidebar();
}
let lastSubject = null;
async function route() {
  try {
    await loadSubjects();
    const m = location.hash.match(/^#\/subject\/(\d+)/);
    if (m) {
      if (lastSubject !== m[1]) { currentTab = "notes"; lastSubject = m[1]; }
      await render.subject(m[1]);
    } else {
      lastSubject = null;
      await render.dashboard();
    }
    render.timer();
  } catch (e) {
    view.innerHTML = `<div class="panel empty"><div class="big">⚠️</div>${esc(e.message)}<br><br><a class="btn" href="#/">Back to dashboard</a></div>`;
  }
}

$("#addSubjectSide").onclick = () => subjectModal();
window.addEventListener("hashchange", route);
setInterval(render.timer, 1000);
route();
