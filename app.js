"use strict";

/* ---------- 状态与持久化 ---------- */
const DEFAULT_ROSTER = ["示例-张三", "示例-李四", "示例-王五", "示例-赵六", "示例-钱七", "示例-孙八", "示例-周九", "示例-吴十"];
const GROUP_COLORS = ["#0f8b8d", "#f4a340", "#5b8def", "#9b59b6", "#e0655f", "#2eae6f", "#8a6f4d", "#4d6d8a"];

let state = {
  roster: [],        // [{name, points}]
  drawn: [],         // 本轮已点过
  history: [],       // 最近 20 条
};

function load() {
  try {
    const raw = localStorage.getItem("classroom-picker");
    if (raw) state = { ...state, ...JSON.parse(raw) };
  } catch (e) { /* 忽略损坏数据 */ }
}
function save() {
  localStorage.setItem("classroom-picker", JSON.stringify(state));
}
if (!state.roster.length && !localStorage.getItem("classroom-picker")) {
  state.roster = DEFAULT_ROSTER.map(n => ({ name: n, points: 0 }));
  save();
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
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ---------- 标签页 ---------- */
document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
    tab.classList.add("active");
    $("tab-" + tab.dataset.tab).classList.add("active");
  });
});

/* ---------- 名单管理 ---------- */
function renderRoster() {
  const list = $("roster-list");
  $("roster-count").textContent = state.roster.length;
  list.classList.toggle("empty-hint", !state.roster.length);
  list.innerHTML = state.roster.length ? "" : "名单为空";
  state.roster.forEach((s, i) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.innerHTML = `<span>${s.name}</span><span class="pts">${s.points}分</span>`;
    const del = document.createElement("button");
    del.textContent = "×";
    del.title = "删除";
    del.setAttribute("aria-label", "删除 " + s.name);
    del.addEventListener("click", () => {
      state.roster.splice(i, 1);
      state.drawn = state.drawn.filter(d => d !== s.name);
      save(); renderRoster(); renderPoints(); renderPoolInfo();
    });
    chip.appendChild(del);
    list.appendChild(chip);
  });
}
$("btn-import").addEventListener("click", () => {
  const lines = $("roster-input").value
    .split(/[\n,，\t]+/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) { toast("请先输入姓名"); return; }
  const existing = new Set(state.roster.map(s => s.name));
  let added = 0;
  lines.forEach(name => {
    if (!existing.has(name)) {
      // 兼容从 Excel 复制时保留已有积分
      const old = state.roster.find(s => s.name === name);
      state.roster.push({ name, points: old ? old.points : 0 });
      existing.add(name);
      added++;
    }
  });
  $("roster-input").value = "";
  save(); renderRoster(); renderPoints(); renderPoolInfo();
  if (!rolling) { buildSphere(); idleSpin(); }
  toast(`导入完成，新增 ${added} 人`);
});
$("btn-add").addEventListener("click", () => {
  const name = $("single-name").value.trim();
  if (!name) { toast("请输入姓名"); return; }
  if (state.roster.some(s => s.name === name)) { toast("该姓名已存在"); return; }
  state.roster.push({ name, points: 0 });
  $("single-name").value = "";
  save(); renderRoster(); renderPoints(); renderPoolInfo();
  if (!rolling) { buildSphere(); idleSpin(); }
  toast("已添加 " + name);
});
$("btn-clear-roster").addEventListener("click", () => {
  if (!state.roster.length) return;
  if (!confirm("确定清空全部名单和积分吗？")) return;
  state.roster = []; state.drawn = []; state.history = [];
  save(); renderRoster(); renderPoints(); renderPoolInfo(); renderHistory();
  buildSphere(); idleSpin();
  toast("名单已清空");
});

/* ---------- 随机点名 ---------- */
function pool() {
  const noRepeat = $("no-repeat").checked;
  return noRepeat ? state.roster.filter(s => !state.drawn.includes(s.name)) : state.roster.slice();
}
function renderPoolInfo() {
  const p = pool();
  $("pool-info").textContent = `待抽池：${p.length} 人 / 共 ${state.roster.length} 人`;
}
function renderHistory() {
  const ul = $("draw-history");
  ul.innerHTML = state.history.length ? "" : "<li>暂无记录</li>";
  state.history.forEach(h => {
    const li = document.createElement("li");
    li.textContent = h;
    ul.appendChild(li);
  });
}
let rolling = false;

/* ---------- 3D 姓名球 ---------- */
const SPHERE_R = 128;          // 球体半径 px
const TILT_X = -14;            // 整体俯视角
let sphereItems = [];          // [{el, theta(绕Y角), phi(纬度)}]
let ballAngle = 0;             // 球体当前绕 Y 角度
let rafId = null;

function fibonacciPoints(n) {
  const pts = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / Math.max(n - 1, 1)) * 2;      // -1 ~ 1
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;                          // 绕 Y 角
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
  const pts = fibonacciPoints(names.length);
  names.forEach((name, i) => {
    const el = document.createElement("span");
    el.className = "sphere-name";
    el.textContent = name;
    el.dataset.name = name;
    const p = pts[i];
    // 先居中锚点，再自转到经度、倾斜纬度，最后平移出半径
    const tf = `translate(-50%, -50%) rotateY(${p.theta}deg) rotateX(${-p.phi}deg) translateZ(${SPHERE_R}px)`;
    el.style.transform = tf;
    ball.appendChild(el);
    sphereItems.push({ el, theta: p.theta, phi: p.phi, baseTransform: tf });
  });
  applyBallTransform();
}

function applyBallTransform() {
  const ball = $("sphere-ball");
  const rad = ballAngle * Math.PI / 180;
  ball.style.transform = `rotateX(${TILT_X}deg) rotateY(${ballAngle}deg)`;
  sphereItems.forEach(item => {
    // 名字世界朝向：sin/cos 判断前后景深
    const world = ((item.theta + ballAngle) % 360 + 360) % 360;
    const front = Math.cos(world * Math.PI / 180);   // 1 正前, -1 正后
    item.el.classList.toggle("back", front < -0.15);
    item.el.style.opacity = (0.35 + 0.65 * (front + 1) / 2).toFixed(2);
    void rad;
  });
}

/* 停在指定姓名正前方：ballAngle 最终 = -theta (mod 360) */
function spinTo(name, duration, onDone) {
  const item = sphereItems.find(x => x.el.dataset.name === name);
  const targetMod = item ? ((-item.theta % 360) + 360) % 360 : 0;
  const startAngle = ballAngle;
  // 保证至少转 3 圈且方向一致地减速到 target
  const delta = ((targetMod - (startAngle % 360)) % 360 + 360) % 360 + 1080;
  const easeOut = t => 1 - Math.pow(1 - t, 3);   // cubic ease-out
  const t0 = performance.now();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) { ballAngle = startAngle + delta; applyBallTransform(); onDone(); return; }
  function frame(now) {
    const t = Math.min((now - t0) / duration, 1);
    ballAngle = startAngle + delta * easeOut(t);
    applyBallTransform();
    if (t < 1) { rafId = requestAnimationFrame(frame); }
    else { onDone(); }
  }
  rafId = requestAnimationFrame(frame);
}

/* 平时待机缓慢自转 */
function idleSpin() {
  cancelAnimationFrame(rafId);
  let last = performance.now();
  function frame(now) {
    const dt = now - last; last = now;
    ballAngle += dt * 0.02;   // 慢速自转 deg/ms
    applyBallTransform();
    rafId = requestAnimationFrame(frame);
  }
  rafId = requestAnimationFrame(frame);
}
function stopSpin() { cancelAnimationFrame(rafId); }

$("btn-draw").addEventListener("click", () => {
  if (rolling) return;
  const p = pool();
  if (!state.roster.length) { toast("请先导入名单"); return; }
  if (!p.length) {
    state.drawn = [];
    save(); renderPoolInfo(); buildSphere(); idleSpin();
    toast("本轮已抽完全班，抽取池已重置");
    return;
  }
  const count = Math.min(parseInt($("draw-count").value, 10), p.length);
  const picked = shuffle(p).slice(0, count).map(s => s.name);
  rolling = true;
  $("btn-draw").disabled = true;
  $("draw-result").classList.add("hidden");
  $("quick-points").classList.add("hidden");
  $("stage-hint").classList.add("hidden");
  sphereItems.forEach(x => {
    x.el.classList.remove("chosen");
    x.el.textContent = x.el.dataset.name;
    x.el.style.transform = x.baseTransform;
  });
  stopSpin();
  // 高速快转阶段：0.9s 内快速转 2 圈
  const fastStart = ballAngle;
  const fastDur = 900;
  const t0 = performance.now();
  function fastFrame(now) {
    const t = Math.min((now - t0) / fastDur, 1);
    ballAngle = fastStart + 720 * t;
    applyBallTransform();
    if (t < 1) requestAnimationFrame(fastFrame);
    else spinTo(picked[0], 1400, () => {
      // 定格：高亮被抽中者
      const chosen = sphereItems.find(x => x.el.dataset.name === picked[0]);
      if (chosen) {
        chosen.el.classList.add("chosen");
        chosen.el.textContent = "🎉 " + picked[0];
        // 反向抵消球体的 rotateY 与俯视角，使名字正对屏幕
        chosen.el.style.transform =
          `rotateY(${-ballAngle}deg) rotateX(${-TILT_X}deg) translateZ(90px) translate(-50%, -50%) scale(0.9)`;
      }
      state.drawn.push(...picked);
      state.history.unshift(`${new Date().toLocaleTimeString()} → ${picked.join("、")}`);
      if (state.history.length > 20) state.history.length = 20;
      save(); renderPoolInfo(); renderHistory();
      renderQuickPoints(picked);
      rolling = false;
      $("btn-draw").disabled = false;
    });
  }
  requestAnimationFrame(fastFrame);
});
function renderQuickPoints(picked) {
  const box = $("quick-points");
  box.innerHTML = "";
  box.classList.remove("hidden");
  picked.forEach(name => {
    const btn = document.createElement("button");
    btn.className = "btn ghost small";
    btn.textContent = `${name} 回答正确 +2`;
    btn.addEventListener("click", () => {
      const s = state.roster.find(x => x.name === name);
      if (s) { s.points += 2; save(); renderPoints(); renderRoster(); toast(`${name} +2 分`); }
    });
    box.appendChild(btn);
  });
}
$("no-repeat").addEventListener("change", () => { renderPoolInfo(); save(); });
$("btn-reset-pool").addEventListener("click", () => {
  state.drawn = [];
  save(); renderPoolInfo();
  toast("抽取池已重置");
});

/* ---------- 随机分组 ---------- */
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
    card.innerHTML = `<h4>第 ${i + 1} 组（${g.length} 人）</h4><ul>${g.map(n => `<li>${n}</li>`).join("")}</ul>`;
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

/* ---------- 课堂积分 ---------- */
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
    row.innerHTML = `<span class="rank">${i < 3 && s.points > 0 ? ["🥇", "🥈", "🥉"][i] : i + 1}</span>
      <span class="name">${s.name}</span><span class="score">${s.points}</span>`;
    [[+1, "+1"], [-1, "−1"], [+5, "+5"], [-5, "−5"]].forEach(([d, label]) => {
      const b = document.createElement("button");
      b.className = "btn small " + (d > 0 ? "ghost" : "danger");
      b.textContent = label;
      b.addEventListener("click", () => {
        s.points += d;
        save(); renderPoints(); renderRoster();
      });
      row.appendChild(b);
    });
    box.appendChild(row);
  });
}
$("btn-reset-points").addEventListener("click", () => {
  if (!state.roster.length) return;
  if (!confirm("确定将所有学生的积分清零吗？")) return;
  state.roster.forEach(s => s.points = 0);
  save(); renderPoints(); renderRoster();
  toast("积分已重置");
});

/* ---------- 初始化 ---------- */
buildSphere(); idleSpin();
renderRoster(); renderPoints(); renderPoolInfo(); renderHistory();
