"use strict";

/* =====================================================
 * 课堂助手 —— 云端版
 * 云端模式：登录后通过 /api 读写 D1，跨设备同步
 * 离线模式：API 不可用时，用 localStorage 演示（仅本机）
 * ===================================================== */

let rolling = false;        // 是否处于「点名中：球体持续自转，等待手动停止」
let stopRequested = false;  // 是否已点击停止，用于让自转循环让位给定位动画
const LS_KEY = "classroom-picker";
const LS_SESSION = "classroom-picker-session"; // {token, username}
const DEFAULT_ROSTER = ["示例-张三", "示例-李四", "示例-王五", "示例-赵六", "示例-钱七", "示例-孙八", "示例-周九", "示例-吴十"];
const GROUP_COLORS = ["#0f8b8d", "#f4a340", "#5b8def", "#9b59b6", "#e0655f", "#2eae6f", "#8a6f4d", "#4d6d8a"];

let state = {
  roster: [],        // [{id?, name, points}]
  drawn: [],         // 本轮已点过（仅本机）
  history: [],       // 点名记录（仅本机）
};

/* 云端会话与模式 */
let session = null;        // {token, username}
let mode = "local";        // "cloud" | "local"
let currentClassId = null; // 云端当前班级

function loadLocal() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      state.roster = d.roster || [];
      state.drawn = d.drawn || [];
      state.history = d.history || [];
      return;
    }
  } catch (e) { /* 忽略 */ }
  if (!localStorage.getItem(LS_KEY)) {
    state.roster = DEFAULT_ROSTER.map(n => ({ name: n, points: 0 }));
    saveLocal();
  }
}
function saveLocal() {
  localStorage.setItem(LS_KEY, JSON.stringify({
    roster: mode === "cloud" ? [] : state.roster,
    drawn: state.drawn, history: state.history,
  }));
}

/* ---------- API 封装 ---------- */
async function api(path, opts = {}) {
  const headers = { "content-type": "application/json", ...(opts.headers || {}) };
  if (session) headers["Authorization"] = "Bearer " + session.token;
  const res = await fetch("/api/" + path, {
    method: opts.method || "GET",
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) { clearSession(); showAuth("登录已过期，请重新登录"); }
    throw new Error(data.error || "请求失败");
  }
  return data;
}

function getSession() {
  try { return JSON.parse(localStorage.getItem(LS_SESSION)) || null; }
  catch (e) { return null; }
}
function setSession(s) {
  session = s;
  if (s) localStorage.setItem(LS_SESSION, JSON.stringify(s));
  else localStorage.removeItem(LS_SESSION);
}
function clearSession() {
  setSession(null);
  session = null;
  // 账号切换时清掉本机残留，避免上一位教师的点名记录串到新账号
  localStorage.removeItem(LS_KEY);
  localStorage.removeItem(LS_KEY + "-class");
  state.drawn = [];
  state.history = [];
}

/* ---------- 工具 ---------- */
const $ = id => document.getElementById(id);
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add("hidden"), 1800);
}
/* ---------- 标签页切换 ---------- */
document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
    tab.classList.add("active");
    const panel = $("tab-" + tab.dataset.tab);
    if (panel) panel.classList.add("active");
  });
});

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* =====================================================
 * 登录 / 注册
 * ===================================================== */
function showAuth(msg) {
  $("auth-msg").textContent = msg || "";
  $("auth-overlay").classList.remove("hidden");
  $("header-user").classList.add("hidden");
}
function hideAuth() {
  $("auth-overlay").classList.add("hidden");
  $("auth-msg").textContent = "";
}

async function doAuth(kind) {
  const btn = kind === "login" ? $("btn-login") : $("btn-register");
  const username = $("auth-username").value.trim();
  const password = $("auth-password").value;
  if (!username || !password) { $("auth-msg").textContent = "请输入用户名和密码"; return; }
  if (username.length > 30) { $("auth-msg").textContent = "用户名最多 30 个字符"; return; }
  if (password.length > 128) { $("auth-msg").textContent = "密码最多 128 位"; return; }
  btn.disabled = true;
  $("auth-msg").textContent = "";
  try {
    const data = await api(kind, { method: "POST", body: { username, password } });
    setSession({ token: data.token, username: data.username });
    await enterCloudMode();
  } catch (e) {
    $("auth-msg").textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}
$("btn-login").addEventListener("click", () => doAuth("login"));
$("btn-register").addEventListener("click", () => doAuth("register"));
$("auth-password").addEventListener("keydown", e => {
  if (e.key === "Enter") doAuth("login");
});
$("btn-offline").addEventListener("click", () => {
  hideAuth();
  enterLocalMode();
  $("mode-banner").textContent = "离线演示模式：数据仅保存在本机浏览器，登录后可跨设备同步";
  $("mode-banner").classList.remove("hidden");
});
$("btn-logout").addEventListener("click", async () => {
  try { await api("logout", { method: "POST" }); } catch (e) { /* 忽略 */ }
  clearSession();
  location.reload();
});

/* 管理后台入口：仅管理员可见 */
const btnAdmin = $("btn-admin");
if (btnAdmin) btnAdmin.addEventListener("click", () => { location.href = "admin.html"; });

async function checkAdmin() {
  if (!btnAdmin) return;
  try {
    const me = await api("me");
    if (me && me.is_admin) {
      btnAdmin.classList.remove("hidden");
      $("teacher-name").textContent = session.username + " · 管理员";
    } else {
      btnAdmin.classList.add("hidden");
    }
  } catch (e) {
    btnAdmin.classList.add("hidden");
  }
}

/* =====================================================
 * 模式切换与班级管理
 * ===================================================== */
async function enterCloudMode() {
  mode = "cloud";
  hideAuth();
  $("header-user").classList.remove("hidden");
  $("teacher-name").textContent = session.username;
  $("mode-banner").classList.add("hidden");
  await checkAdmin();
  await refreshClasses();
}

function enterLocalMode() {
  mode = "local";
  currentClassId = null;
  $("header-user").classList.add("hidden");
  loadLocal();
  renderAll();
}

async function refreshClasses() {
  const data = await api("classes");
  const sel = $("class-select");
  sel.innerHTML = "";
  if (!data.classes.length) {
    const name = prompt("还没有班级，请输入第一个班级名称（如：高一(1)班）：");
    if (name && name.trim()) {
      if (name.trim().length > 30) { toast("班级名称最多 30 个字符"); return; }
      const c = await api("classes", { method: "POST", body: { name: name.trim() } });
      data.classes.push(c);
    } else {
      sel.innerHTML = "<option>请新建班级</option>";
      state.roster = [];
      renderAll();
      return;
    }
  }
  data.classes.forEach(c => {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = `${c.name}（${c.student_count}人）`;
    sel.appendChild(opt);
  });
  // 记住上次选择的班级
  const last = localStorage.getItem(LS_KEY + "-class");
  if (last && data.classes.some(c => String(c.id) === last)) sel.value = last;
  const prevClassId = currentClassId;
  currentClassId = parseInt(sel.value, 10);
  localStorage.setItem(LS_KEY + "-class", String(currentClassId));
  // 只有真正切换班级才重置抽取池；同班内导入/删人保留本轮进度
  await loadCloudStudents({ resetPool: prevClassId !== currentClassId });
}

async function loadCloudStudents({ resetPool = false } = {}) {
  if (!currentClassId) return;
  const data = await api(`classes/${currentClassId}/students`);
  state.roster = data.students;
  if (resetPool) {
    state.drawn = [];
  } else {
    // 名单变动后只剔除已不在名单中的姓名，避免已删除学生残留在抽取池
    const validNames = new Set(state.roster.map(s => s.name));
    state.drawn = state.drawn.filter(name => validNames.has(name));
  }
  saveLocal();
  renderAll();
}

$("class-select").addEventListener("change", async e => {
  currentClassId = parseInt(e.target.value, 10);
  localStorage.setItem(LS_KEY + "-class", String(currentClassId));
  await loadCloudStudents({ resetPool: true });
  toast("已切换班级");
});

$("btn-new-class").addEventListener("click", async () => {
  const name = prompt("请输入新班级名称（如：高一(2)班）：");
  if (!name || !name.trim()) return;
  if (name.trim().length > 30) { toast("班级名称最多 30 个字符"); return; }
  try {
    await api("classes", { method: "POST", body: { name: name.trim() } });
    await refreshClasses();
    toast("班级已创建");
  } catch (e) { toast(e.message); }
});

/* =====================================================
 * 渲染
 * ===================================================== */
function renderAll() {
  buildSphere(); idleSpin();
  renderRoster(); renderPoints(); renderPoolInfo(); renderHistory();
}

/* ---------- 名单管理 ---------- */
function renderRoster() {
  const list = $("roster-list");
  $("roster-count").textContent = state.roster.length;
  list.classList.toggle("empty-hint", !state.roster.length);
  list.innerHTML = state.roster.length ? "" : "名单为空";
  state.roster.forEach((s, i) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    const nameSpan = document.createElement("span");
    nameSpan.textContent = s.name;
    const ptsSpan = document.createElement("span");
    ptsSpan.className = "pts";
    ptsSpan.textContent = `${s.points}分`;
    chip.append(nameSpan, ptsSpan);
    const del = document.createElement("button");
    del.textContent = "×";
    del.title = "删除";
    del.setAttribute("aria-label", "删除 " + s.name);
    del.addEventListener("click", () => removeStudent(i));
    chip.appendChild(del);
    list.appendChild(chip);
  });
}

async function removeStudent(i) {
  const s = state.roster[i];
  if (!s) return;
  if (mode === "cloud") {
    try {
      await api(`classes/${currentClassId}/students/${s.id}`, { method: "DELETE" });
      await loadCloudStudents();
      toast("已删除 " + s.name);
    } catch (e) { toast(e.message); }
  } else {
    state.roster.splice(i, 1);
    state.drawn = state.drawn.filter(d => d !== s.name);
    saveLocal(); renderAll();
  }
}

$("btn-import").addEventListener("click", async () => {
  const lines = $("roster-input").value
    .split(/[\n,，\t]+/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) { toast("请先输入姓名"); return; }
  if (lines.length > 200) { toast("单次最多导入 200 人，请分批粘贴"); return; }
  if (lines.some(n => n.length > 20)) { toast("姓名最多 20 个字符"); return; }
  if (mode === "cloud") {
    try {
      const r = await api(`classes/${currentClassId}/students`, { method: "POST", body: { names: lines } });
      $("roster-input").value = "";
      await loadCloudStudents();
      await refreshClasses(); // 更新学生数显示
      toast(`导入完成，新增 ${r.added} 人`);
    } catch (e) { toast(e.message); }
  } else {
    const existing = new Set(state.roster.map(s => s.name));
    let added = 0;
    lines.forEach(name => {
      if (!existing.has(name)) { state.roster.push({ name, points: 0 }); existing.add(name); added++; }
    });
    $("roster-input").value = "";
    saveLocal(); renderAll();
    toast(`导入完成，新增 ${added} 人`);
  }
});

$("btn-add").addEventListener("click", async () => {
  const name = $("single-name").value.trim();
  if (!name) { toast("请输入姓名"); return; }
  if (name.length > 20) { toast("姓名最多 20 个字符"); return; }
  $("roster-input").value = name;
  $("single-name").value = "";
  $("btn-import").click();
});
$("btn-clear-roster").addEventListener("click", async () => {
  if (!state.roster.length) return;
  if (!confirm("确定清空当前班级的全部名单吗？积分将一并清除。")) return;
  if (mode === "cloud") {
    try {
      // 一次请求批量清空，避免几十上百个并发 DELETE
      await api(`classes/${currentClassId}/students`, { method: "DELETE" });
      state.drawn = [];
      await loadCloudStudents();
      await refreshClasses();
      toast("名单已清空");
    } catch (e) { toast(e.message); }
  } else {
    state.roster = []; state.drawn = []; state.history = [];
    saveLocal(); renderAll();
    toast("名单已清空");
  }
});

/* =====================================================
 * 随机点名（3D 姓名球）
 * ===================================================== */
function pool() {
  const noRepeat = $("no-repeat").checked;
  return noRepeat ? state.roster.filter(s => !state.drawn.includes(s.name)) : state.roster.slice();
}
function renderPoolInfo() {
  const p = pool();
  $("pool-info").textContent = `待抽池：${p.length} 人 / 共 ${state.roster.length} 人`;
}
let historyExpanded = false;
function renderHistory() {
  const ul = $("draw-history");
  const toggleBtn = $("btn-history-toggle");
  const clearBtn = $("btn-history-clear");
  ul.innerHTML = "";
  if (!state.history.length) {
    const li = document.createElement("li");
    li.textContent = "暂无记录";
    ul.appendChild(li);
    toggleBtn.classList.add("hidden");
    clearBtn.classList.add("hidden");
    return;
  }
  // history 用 unshift 存最新在前；展开时显示全部，否则只显示第一条
  const shownIdx = historyExpanded
    ? state.history.map((_, i) => i)
    : [0];
  shownIdx.forEach(idx => {
    const h = state.history[idx];
    const li = document.createElement("li");
    const text = document.createElement("span");
    text.className = "history-text";
    text.textContent = h;
    const del = document.createElement("button");
    del.className = "history-del";
    del.type = "button";
    del.textContent = "×";
    del.title = "删除这条记录";
    del.setAttribute("aria-label", "删除这条记录");
    del.addEventListener("click", () => deleteHistory(idx));
    li.append(text, del);
    ul.appendChild(li);
  });
  if (state.history.length > 1) {
    toggleBtn.classList.remove("hidden");
    toggleBtn.textContent = historyExpanded
      ? `收起记录（共 ${state.history.length} 条）`
      : `展开全部记录（共 ${state.history.length} 条）`;
  } else {
    toggleBtn.classList.add("hidden");
  }
  clearBtn.classList.remove("hidden");
  clearBtn.textContent = `清空记录（${state.history.length}）`;
}
function deleteHistory(idx) {
  if (idx < 0 || idx >= state.history.length) return;
  state.history.splice(idx, 1);
  saveLocal();
  renderHistory();
  toast("已删除该条记录");
}
$("btn-history-toggle").addEventListener("click", () => {
  historyExpanded = !historyExpanded;
  renderHistory();
});
$("btn-history-clear").addEventListener("click", () => {
  if (!state.history.length) return;
  if (!confirm(`确定清空全部 ${state.history.length} 条点名记录吗？此操作不可恢复。`)) return;
  state.history = [];
  historyExpanded = false;
  saveLocal();
  renderHistory();
  toast("点名记录已清空");
});

const TILT_X = -14;            // 整体俯视角
let sphereR = 128;             // 球体半径 px，按窗口尺寸自适应
let sphereItems = [];
let ballAngle = 0;
let rafId = null;

// 舞台变大后球体要跟着放大；留 24px 边距，避免姓名贴边被裁掉
function updateSphereR() {
  const vp = $("sphere-viewport");
  const w = vp.clientWidth || 680, h = vp.clientHeight || 440;
  sphereR = Math.max(110, Math.min(w, h) / 2 - 24);
  // 让能量核心、轨道环跟着球体尺寸缩放
  document.documentElement.style.setProperty("--sphere-r", sphereR + "px");
}

/* =====================================================
 * 深空粒子场（canvas）
 * ===================================================== */
let particles = [];
let particleRAF = null;
let particleBoost = false;   // 点名中：粒子加速 + 拖拽尾迹
function initStarfield() {
  const cv = $("starfield");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  let w = 0, h = 0, dpr = Math.min(window.devicePixelRatio || 1, 2);

  function resize() {
    const stage = $("draw-stage");
    w = stage.clientWidth; h = stage.clientHeight;
    cv.width = w * dpr; cv.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 粒子密度大幅提高：约每 3200px² 一颗，上限 260
    const count = Math.min(260, Math.max(90, Math.floor(w * h / 3200)));
    particles = Array.from({ length: count }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.42, vy: (Math.random() - 0.5) * 0.42,
      r: Math.random() * 2.2 + 0.6,
      hue: Math.random() < 0.25 ? 275 : (Math.random() < 0.5 ? 190 : 210),
      tw: Math.random() * Math.PI * 2,
    }));
  }
  resize();

  function frame(t) {
    ctx.clearRect(0, 0, w, h);
    const speed = particleBoost ? 4.6 : 1;
    const cx = w / 2, cy = h / 2;
    for (const p of particles) {
      p.x += p.vx * speed; p.y += p.vy * speed;
      if (p.x < -8) p.x = w + 8; if (p.x > w + 8) p.x = -8;
      if (p.y < -8) p.y = h + 8; if (p.y > h + 8) p.y = -8;
      const twinkle = 0.55 + 0.45 * Math.sin(t * 0.002 + p.tw);
      // 靠近中心的粒子更亮，形成向核心汇聚的感觉
      const d = Math.hypot(p.x - cx, p.y - cy);
      const near = Math.max(0, 1 - d / (Math.min(w, h) * 0.62));
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * (particleBoost ? 1.5 : 1), 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue}, 100%, ${72 + near * 22}%, ${(0.35 + twinkle * 0.6) * (0.65 + near * 0.6)})`;
      ctx.shadowBlur = particleBoost ? 18 : 10;
      ctx.shadowColor = `hsla(${p.hue}, 100%, 70%, 0.9)`;
      ctx.fill();
    }
    ctx.shadowBlur = 0;
    particleRAF = requestAnimationFrame(frame);
  }
  particleRAF = requestAnimationFrame(frame);

  // 窗口/全屏变化时重建粒子场
  const ro = new ResizeObserver(() => resize());
  ro.observe($("draw-stage"));
}

// 揭晓瞬间触发多层冲击波 + 舞台震动
function fireShockwave() {
  const sw = $("shockwave");
  const stage = $("draw-stage");
  if (!sw) return;
  sw.classList.remove("fire");
  stage.classList.remove("blast");
  void sw.offsetWidth;   // 强制重排以重启动画
  sw.classList.add("fire");
  stage.classList.add("blast");
  setTimeout(() => stage.classList.remove("blast"), 600);
}

function fibonacciPoints(n) {
  const pts = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / Math.max(n - 1, 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    pts.push({ theta: theta * 180 / Math.PI, phi: Math.asin(y) * 180 / Math.PI });
  }
  return pts;
}

function buildSphere() {
  const ball = $("sphere-ball");
  ball.innerHTML = "";
  sphereItems = [];
  const names = state.roster.map(s => s.name);
  if (!names.length) return;
  updateSphereR();
  const pts = fibonacciPoints(names.length);
  names.forEach((name, i) => {
    const el = document.createElement("span");
    el.className = "sphere-name";
    el.textContent = name;
    el.dataset.name = name;
    const p = pts[i];
    const tf = `translate(-50%, -50%) rotateY(${p.theta}deg) rotateX(${-p.phi}deg) translateZ(${sphereR}px)`;
    el.style.transform = tf;
    ball.appendChild(el);
    sphereItems.push({ el, theta: p.theta, phi: p.phi, baseTransform: tf });
  });
  applyBallTransform();
}

function applyBallTransform() {
  const ball = $("sphere-ball");
  ball.style.transform = `rotateX(${TILT_X}deg) rotateY(${ballAngle}deg)`;
  sphereItems.forEach(item => {
    const world = ((item.theta + ballAngle) % 360 + 360) % 360;
    const front = Math.cos(world * Math.PI / 180);
    item.el.classList.toggle("back", front < -0.15);
    item.el.style.opacity = (0.35 + 0.65 * (front + 1) / 2).toFixed(2);
  });
}

function spinTo(name, duration, onDone) {
  const item = sphereItems.find(x => x.el.dataset.name === name);
  const targetMod = item ? ((-item.theta % 360) + 360) % 360 : 0;
  const startAngle = ballAngle;
  const delta = ((targetMod - (startAngle % 360)) % 360 + 360) % 360 + 1080;
  const easeOut = t => 1 - Math.pow(1 - t, 3);
  const t0 = performance.now();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    ballAngle = startAngle + delta; applyBallTransform(); onDone(); return;
  }
  function frame(now) {
    const t = Math.min((now - t0) / duration, 1);
    ballAngle = startAngle + delta * easeOut(t);
    applyBallTransform();
    if (t < 1) rafId = requestAnimationFrame(frame);
    else onDone();
  }
  rafId = requestAnimationFrame(frame);
}

function idleSpin() {
  cancelAnimationFrame(rafId);
  let last = performance.now();
  function frame(now) {
    const dt = now - last; last = now;
    ballAngle += dt * 0.02;
    applyBallTransform();
    rafId = requestAnimationFrame(frame);
  }
  rafId = requestAnimationFrame(frame);
}
// 点名中：持续快速自转，直到用户手动点「停止点名」
function rollingSpin() {
  cancelAnimationFrame(rafId);
  stopRequested = false;
  function frame() {
    if (stopRequested) return;          // 收到停止信号立即让位给定位动画
    ballAngle += 5.5;                   // 每帧转过的角度
    applyBallTransform();
    rafId = requestAnimationFrame(frame);
  }
  rafId = requestAnimationFrame(frame);
}
function stopSpin() { cancelAnimationFrame(rafId); }

/* =====================================================
 * 点名音乐
 * 曲目：Kevin MacLeod (incompetech.com)，CC BY 4.0
 * 已用 tools/trim-mp3.mjs 截成 20 秒循环片段，与站点同域加载（不走外链，避免跨境 CDN 慢/失效）
 * ===================================================== */
const MUSIC_TRACKS = {
  rising:  { name: "紧张推进", src: "audio/roll-rising-game.mp3" },
  electro: { name: "电子脉冲", src: "audio/roll-electro-sketch.mp3" },
  light:   { name: "轻快跳跃", src: "audio/roll-fluffing-duck.mp3" },
};
const LS_MUSIC = "classroom-picker-music";
const MUSIC_VOL = 0.45;

let bgmChoice = localStorage.getItem(LS_MUSIC) || "rising";
if (bgmChoice !== "off" && !MUSIC_TRACKS[bgmChoice]) bgmChoice = "rising";
let bgmLast = bgmChoice === "off" ? "rising" : bgmChoice;
let bgm = null;
let bgmFadeTimer = 0;
let bgmPreviewTimer = 0;

function bgmEl() {
  if (!bgm) {
    bgm = new Audio();
    bgm.loop = true;
    bgm.preload = "auto";
    bgm.volume = 0;
    // 让"加速"同时升调，更像揭晓前的紧绷感（不支持的浏览器会忽略这几个属性）
    try {
      bgm.preservesPitch = false;
      bgm.mozPreservesPitch = false;
      bgm.webkitPreservesPitch = false;
    } catch (e) { /* 忽略 */ }
  }
  return bgm;
}

function bgmLoad(trackKey) {
  const a = bgmEl();
  const url = new URL(MUSIC_TRACKS[trackKey].src, location.href).href;
  if (a.src !== url) {
    a.src = url;
    a.load();
  }
  return a;
}

/* 音量渐变；target 为 0 时可选是否顺带暂停 */
function bgmFade(target, ms, pauseAtEnd) {
  const a = bgmEl();
  clearInterval(bgmFadeTimer);
  const from = a.volume;
  if (ms <= 0) {
    a.volume = target;
    if (!target && pauseAtEnd) a.pause();
    return;
  }
  const t0 = performance.now();
  bgmFadeTimer = setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / ms);
    a.volume = Math.max(0, Math.min(1, from + (target - from) * k));
    if (k >= 1) {
      clearInterval(bgmFadeTimer);
      if (!target && pauseAtEnd) a.pause();
    }
  }, 16);
}

/* 开始点名时调用：必须由点击事件同步触发，否则会被浏览器的自动播放策略拦下 */
function bgmPlay() {
  if (bgmChoice === "off") return;
  clearTimeout(bgmPreviewTimer);
  const a = bgmLoad(bgmChoice);
  try {
    a.pause();
    a.currentTime = 0;
    a.playbackRate = 1;
    a.volume = 0;
    const p = a.play();
    if (p && p.catch) p.catch(() => { /* 被拦就静默降级，不影响点名 */ });
  } catch (e) { return; }
  bgmFade(MUSIC_VOL, 280, false);
}

/* 点「停止点名」后、揭晓前的约 1 秒里逐渐升调升速 */
function bgmAccelerate() {
  if (bgmChoice === "off" || !bgm || bgm.paused) return;
  const a = bgm;
  const t0 = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / 900);
    a.playbackRate = 1 + 0.18 * k;
    if (k < 1 && !a.paused) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function bgmStop(ms) {
  if (!bgm || bgm.paused) return;
  bgm.playbackRate = 1;
  bgmFade(0, ms == null ? 240 : ms, true);
}

/* 换曲时试听 2.4 秒 */
function bgmPreview() {
  if (bgmChoice === "off") { bgmStop(120); return; }
  const a = bgmLoad(bgmChoice);
  try {
    a.pause();
    a.currentTime = 0;
    a.playbackRate = 1;
    a.volume = 0;
    const p = a.play();
    if (p && p.catch) p.catch(() => {});
  } catch (e) { return; }
  bgmFade(MUSIC_VOL, 240, false);
  clearTimeout(bgmPreviewTimer);
  bgmPreviewTimer = setTimeout(() => bgmStop(420), 2400);
}

function bgmSyncUI() {
  const sel = $("music-track");
  if (sel && sel.value !== bgmChoice) sel.value = bgmChoice;
  const btn = $("btn-music");
  if (!btn) return;
  const on = bgmChoice !== "off";
  btn.classList.toggle("off", !on);
  btn.setAttribute("aria-pressed", on ? "true" : "false");
  btn.title = on ? "点名音乐：开（点击静音）" : "点名音乐：已静音（点击开启）";
  const label = $("music-state");
  if (label) label.textContent = on ? "音乐" : "静音";
}

/* 下拉框选曲 */
const musicSel = $("music-track");
if (musicSel) {
  musicSel.value = bgmChoice;
  musicSel.addEventListener("change", () => {
    bgmChoice = musicSel.value;
    if (bgmChoice !== "off") bgmLast = bgmChoice;
    localStorage.setItem(LS_MUSIC, bgmChoice);
    bgmSyncUI();
    if (rolling) {
      bgmStop(120);
      setTimeout(() => { if (rolling) bgmPlay(); }, 150);
    } else {
      bgmPreview();
    }
  });
}

/* 舞台右上角快捷开关（全屏时也能一键静音） */
const musicBtn = $("btn-music");
if (musicBtn) {
  musicBtn.addEventListener("click", () => {
    if (bgmChoice === "off") {
      bgmChoice = bgmLast || "rising";
      localStorage.setItem(LS_MUSIC, bgmChoice);
      bgmSyncUI();
      if (rolling) bgmPlay(); else bgmPreview();
    } else {
      bgmLast = bgmChoice;
      bgmChoice = "off";
      localStorage.setItem(LS_MUSIC, bgmChoice);
      bgmSyncUI();
      bgmStop(200);
    }
  });
}
bgmSyncUI();

/* 空闲时悄悄预加载当前曲目，避免开始点名时才下载造成卡顿 */
window.addEventListener("load", () => {
  if (bgmChoice === "off") return;
  setTimeout(() => { try { bgmLoad(bgmChoice); } catch (e) { /* 忽略 */ } }, 1500);
});

/* ---------- 开始 / 停止 按钮状态切换 ---------- */
function setDrawButton(state) {
  const btn = $("btn-draw");
  const stage = $("draw-stage");
  if (state === "rolling") {
    btn.textContent = "停止点名";
    btn.className = "btn stop big";
    $("stage-hint").textContent = "点名中…点击「停止点名」揭晓结果";
    stage.classList.add("rolling");
    particleBoost = true;
  } else {
    btn.textContent = "开始点名";
    btn.className = "btn primary big";
    $("stage-hint").textContent = "点击下方按钮开始点名";
    stage.classList.remove("rolling");
    particleBoost = false;
  }
}

/* ---------- 揭晓：所有抽中者都高亮，并在球体前方横向排开 ---------- */
function revealPicked(picked) {
  const vpW = $("sphere-viewport").clientWidth || 680;
  const n = picked.length;
  $("sphere-ball").classList.toggle("multi-picked", n > 1);
  // 人数多或窗口窄时整体等比缩小，保证全部排得下
  const s = Math.min(1, Math.max(0.45, (vpW - 40) / (n * 145)));
  const spacing = 140;
  sphereItems.forEach(item => {
    const name = item.el.dataset.name;
    const idx = picked.indexOf(name);
    if (idx >= 0) {
      item.el.classList.remove("back", "picked", "dimmed");
      item.el.classList.add("chosen");
      item.el.textContent = "🎉 " + name;
      item.el.style.opacity = "1";
      // translateX 放在最外层（屏幕坐标系），把标签横向排开；
      // rotateY/rotateX 抵消球体旋转，让标签正对镜头
      const offset = (idx - (n - 1) / 2) * spacing;
      item.el.style.transform =
        `scale(${s.toFixed(3)}) translateX(${offset}px) rotateY(${-ballAngle}deg) rotateX(${-TILT_X}deg) translateZ(${sphereR + 92}px) translate(-50%, -50%) scale(0.9)`;
    } else {
      item.el.classList.remove("chosen", "picked");
      item.el.classList.add("dimmed");
    }
  });
}

/* ---------- 全屏 / 还原 球体窗口 ---------- */
function toggleFullscreen() {
  const stage = $("draw-stage");
  const btn = $("btn-expand");
  const isFull = stage.classList.toggle("fullscreen");
  document.body.classList.toggle("stage-fullscreen", isFull);
  btn.textContent = isFull ? "缩小窗口" : "放大到全屏";
  // 切换前记住已揭晓的高亮名单（若正在点名则无需保留）
  const highlighted = rolling ? null : sphereItems
    .filter(x => x.el.classList.contains("chosen"))
    .map(x => x.el.dataset.name.replace(/^🎉\s*/, ""));
  // 布局变化后重新计算半径并重建球面，再恢复多人高亮
  requestAnimationFrame(() => {
    buildSphere();
    if (highlighted && highlighted.length) revealPicked(highlighted);
  });
}
$("btn-expand").addEventListener("click", toggleFullscreen);
// ESC 退出全屏
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && $("draw-stage").classList.contains("fullscreen")) toggleFullscreen();
});

$("btn-draw").addEventListener("click", () => {
  /* ===== 第一次点击：开始点名，球体持续自转 ===== */
  if (!rolling) {
    const p = pool();
    if (!state.roster.length) { toast("请先导入名单"); return; }
    if (!p.length) {
      state.drawn = [];
      saveLocal(); renderPoolInfo(); buildSphere(); idleSpin();
      toast("本轮已抽完全班，抽取池已重置");
      return;
    }
    rolling = true;
    $("draw-result").classList.add("hidden");
    $("quick-points").classList.add("hidden");
    $("sphere-ball").classList.remove("multi-picked");
    sphereItems.forEach(x => {
      x.el.classList.remove("chosen", "dimmed", "picked");
      x.el.textContent = x.el.dataset.name;
      x.el.style.transform = x.baseTransform;
    });
    setDrawButton("rolling");
    rollingSpin();
    bgmPlay();          // 与点击同一手势内触发，保证不被自动播放策略拦截
    return;
  }

  /* ===== 第二次点击：停止点名，选人并定位 ===== */
  stopRequested = true;     // 让自转循环停下
  rolling = false;
  stopSpin();
  setDrawButton("idle");
  bgmAccelerate();          // 定位的这 1 秒里升调，把紧张感顶到揭晓那一刻

  const p = pool();
  const count = Math.min(parseInt($("draw-count").value, 10), p.length);
  const picked = shuffle(p).slice(0, count).map(s => s.name);
  if (!picked.length) { idleSpin(); bgmStop(120); toast("抽取池已空"); return; }

  $("btn-draw").disabled = true;
  $("stage-hint").classList.add("hidden");
  // 定位到第一位被抽中的名字，再揭晓
  spinTo(picked[0], 1000, () => {
    // 所有被抽中的名字都突出显示，横向排开；未抽中的淡出
    revealPicked(picked);
    fireShockwave();
    bgmStop(180);       // 与冲击波同步骤停，形成"定格"感
    state.drawn.push(...picked);
    state.history.unshift(`${new Date().toLocaleTimeString()} → ${picked.join("、")}`);
    if (state.history.length > 20) state.history.length = 20;
    saveLocal(); renderPoolInfo(); renderHistory();
    renderQuickPoints(picked);
    $("btn-draw").disabled = false;
  });
});
function renderQuickPoints(picked) {
  const box = $("quick-points");
  box.innerHTML = "";
  box.classList.remove("hidden");
  picked.forEach(name => {
    const btn = document.createElement("button");
    btn.className = "btn ghost small";
    btn.textContent = `${name} 回答正确 +2`;
    btn.addEventListener("click", () => changePoints(name, 2));
    box.appendChild(btn);
  });
}
$("no-repeat").addEventListener("change", () => { renderPoolInfo(); saveLocal(); });
$("btn-reset-pool").addEventListener("click", () => {
  state.drawn = [];
  saveLocal(); renderPoolInfo();
  toast("抽取池已重置");
});

/* =====================================================
 * 随机分组
 * ===================================================== */
$("group-mode").addEventListener("change", () => {
  $("group-num-label").firstChild.textContent =
    $("group-mode").value === "by-count" ? "组数" : "每组人数";
});
$("btn-group").addEventListener("click", () => {
  if (state.roster.length < 2) { toast("名单至少需要 2 人"); return; }
  const num = parseInt($("group-num").value, 10);
  if (!num || num < 2) { toast("请输入有效的数量"); return; }
  const names = shuffle(state.roster.map(s => s.name));
  let groups = [];
  if ($("group-mode").value === "by-count") {
    const size = Math.ceil(names.length / num);
    for (let i = 0; i < num; i++) groups.push(names.slice(i * size, (i + 1) * size));
  } else {
    for (let i = 0; i < names.length; i += num) groups.push(names.slice(i, i + num));
  }
  groups = groups.filter(g => g.length);
  renderGroups(groups);
  $("btn-copy-groups").classList.remove("hidden");
  $("btn-copy-groups")._groups = groups;
});
function renderGroups(groups) {
  const box = $("group-result");
  box.classList.remove("empty-hint");
  box.innerHTML = "";
  groups.forEach((g, i) => {
    const card = document.createElement("div");
    card.className = "group-card";
    card.style.background = GROUP_COLORS[i % GROUP_COLORS.length];
    const heading = document.createElement("h4");
    heading.textContent = `第 ${i + 1} 组（${g.length} 人）`;
    const ul = document.createElement("ul");
    g.forEach(name => {
      const li = document.createElement("li");
      li.textContent = name;
      ul.appendChild(li);
    });
    card.append(heading, ul);
    box.appendChild(card);
  });
}
$("btn-copy-groups").addEventListener("click", e => {
  const groups = e.target._groups || [];
  const text = groups.map((g, i) => `第${i + 1}组：${g.join("、")}`).join("\n");
  navigator.clipboard.writeText(text)
    .then(() => toast("分组结果已复制"))
    .catch(() => toast("复制失败，请手动选择文本"));
});

/* =====================================================
 * 课堂积分
 * ===================================================== */
async function changePoints(name, delta) {
  const s = state.roster.find(x => x.name === name);
  if (!s) return;
  if (mode === "cloud") {
    try {
      const r = await api(`classes/${currentClassId}/students/${s.id}/points`, { method: "POST", body: { delta } });
      s.points = r.points;
      renderPoints(); renderRoster();
      toast(`${name} ${delta > 0 ? "+" : ""}${delta} 分`);
    } catch (e) { toast(e.message); }
  } else {
    s.points += delta;
    saveLocal(); renderPoints(); renderRoster();
  }
}

function renderPoints() {
  const box = $("leaderboard");
  if (!state.roster.length) {
    box.className = "leaderboard empty-hint";
    box.textContent = "暂无数据，请先导入名单";
    return;
  }
  box.className = "leaderboard";
  const sorted = state.roster.slice().sort((a, b) => b.points - a.points);
  box.innerHTML = "";
  sorted.forEach((s, i) => {
    const row = document.createElement("div");
    row.className = "score-row" + (i < 3 && s.points > 0 ? " top" + (i + 1) : "");
    const rank = document.createElement("span");
    rank.className = "rank";
    rank.textContent = i < 3 && s.points > 0 ? ["🥇", "🥈", "🥉"][i] : String(i + 1);
    const nameSpan = document.createElement("span");
    nameSpan.className = "name";
    nameSpan.textContent = s.name;
    const scoreSpan = document.createElement("span");
    scoreSpan.className = "score";
    scoreSpan.textContent = String(s.points);
    row.append(rank, nameSpan, scoreSpan);
    [[+1, "+1"], [-1, "−1"], [+5, "+5"], [-5, "−5"]].forEach(([d, label]) => {
      const b = document.createElement("button");
      b.className = "btn small " + (d > 0 ? "ghost" : "danger");
      b.textContent = label;
      b.addEventListener("click", () => changePoints(s.name, d));
      row.appendChild(b);
    });
    box.appendChild(row);
  });
}
$("btn-reset-points").addEventListener("click", async () => {
  if (!state.roster.length) return;
  if (!confirm("确定将当前班级所有学生的积分清零吗？")) return;
  if (mode === "cloud") {
    try {
      await api(`classes/${currentClassId}/points/reset`, { method: "POST" });
      state.roster.forEach(s => s.points = 0);
      renderPoints(); renderRoster();
      toast("积分已重置");
    } catch (e) { toast(e.message); }
  } else {
    state.roster.forEach(s => s.points = 0);
    saveLocal(); renderPoints(); renderRoster();
    toast("积分已重置");
  }
});

/* =====================================================
 * 初始化：探测云端 API → 决定模式
 * ===================================================== */
(async function init() {
  loadLocal();
  initStarfield();          // 启动深空粒子场
  const saved = getSession();
  try {
    // 探测 API 是否可用（未登录时返回 401 也说明云端在线）
    const res = await fetch("/api/classes", {
      headers: saved ? { Authorization: "Bearer " + saved.token } : {},
    });
    if (res.status === 401 || res.ok) {
      if (saved) {
        session = saved;
        await enterCloudMode();
      } else {
        showAuth();
      }
      return;
    }
    throw new Error("api unavailable");
  } catch (e) {
    // API 不可用（本地 file:// 打开等）→ 离线演示模式
    enterLocalMode();
    $("mode-banner").textContent = "离线演示模式：当前环境无后端服务，数据仅保存在本机。部署到 Cloudflare Pages 后登录即可同步。";
    $("mode-banner").classList.remove("hidden");
  }
})();
