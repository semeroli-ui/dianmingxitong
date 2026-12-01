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
  toast(`导入完成，新增 ${added} 人`);
});
$("btn-add").addEventListener("click", () => {
  const name = $("single-name").value.trim();
  if (!name) { toast("请输入姓名"); return; }
  if (state.roster.some(s => s.name === name)) { toast("该姓名已存在"); return; }
  state.roster.push({ name, points: 0 });
  $("single-name").value = "";
  save(); renderRoster(); renderPoints(); renderPoolInfo();
  toast("已添加 " + name);
});
$("btn-clear-roster").addEventListener("click", () => {
  if (!state.roster.length) return;
  if (!confirm("确定清空全部名单和积分吗？")) return;
  state.roster = []; state.drawn = []; state.history = [];
  save(); renderRoster(); renderPoints(); renderPoolInfo(); renderHistory();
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
$("btn-draw").addEventListener("click", () => {
  if (rolling) return;
  const p = pool();
  if (!state.roster.length) { toast("请先导入名单"); return; }
  if (!p.length) {
    state.drawn = [];
    save(); renderPoolInfo();
    toast("本轮已抽完全班，抽取池已重置");
    return;
  }
  const count = Math.min(parseInt($("draw-count").value, 10), p.length);
  const picked = shuffle(p).slice(0, count).map(s => s.name);
  rolling = true;
  $("btn-draw").disabled = true;
  $("draw-result").classList.add("hidden");
  $("quick-points").classList.add("hidden");
  const stage = $("draw-stage");
  stage.classList.add("rolling");
  const names = state.roster.map(s => s.name);
  const start = Date.now();
  const timer = setInterval(() => {
    stage.textContent = names[Math.floor(Math.random() * names.length)];
  }, 70);
  setTimeout(() => {
    clearInterval(timer);
    stage.classList.remove("rolling");
    stage.classList.add("landed");
    setTimeout(() => stage.classList.remove("landed"), 500);
    stage.textContent = "🎉 " + picked.join("、");
    state.drawn.push(...picked);
    state.history.unshift(`${new Date().toLocaleTimeString()} → ${picked.join("、")}`);
    if (state.history.length > 20) state.history.length = 20;
    save(); renderPoolInfo(); renderHistory();
    renderQuickPoints(picked);
    rolling = false;
    $("btn-draw").disabled = false;
  }, 2000);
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
renderRoster(); renderPoints(); renderPoolInfo(); renderHistory();
