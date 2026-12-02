/* ==========================================================================
   课堂助手 · 管理后台逻辑
   - 复用 app.html 登录后写入的会话（localStorage: classroom-picker-session）
   - 所有用户数据均用 textContent 渲染，杜绝注入
   ========================================================================== */
(function () {
  "use strict";

  var LS_SESSION = "classroom-picker-session";
  var $ = function (id) { return document.getElementById(id); };

  var session = null;
  var me = null;
  var users = [];
  var keyword = "";
  var editingUser = null;
  var deletingUser = null;
  var roleColumnOk = true;   // 数据库是否已含 teachers.role 字段

  /* ---------------- 基础 ---------------- */
  function getSession() {
    try { return JSON.parse(localStorage.getItem(LS_SESSION)) || null; }
    catch (e) { return null; }
  }

  async function api(path, opts) {
    opts = opts || {};
    var headers = { "content-type": "application/json" };
    if (session && session.token) headers["Authorization"] = "Bearer " + session.token;
    var res = await fetch("/api/" + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var e = new Error(data.error || "请求失败");
      e.status = res.status;
      throw e;
    }
    return data;
  }

  var toastTimer = 0;
  function toast(msg, isErr) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    t.classList.remove("err");
    if (isErr) t.classList.add("err");
    // 强制重排以重启动画
    void t.offsetWidth;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      t.classList.remove("show");
      setTimeout(function () { t.classList.add("hidden"); }, 260);
    }, 2200);
  }

  function fmtDate(ts) {
    if (!ts) return "—";
    var d = new Date(ts * 1000);
    var p = function (n) { return n < 10 ? "0" + n : "" + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
      " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  /* ---------------- 入口状态 ---------------- */
  function showGate(title, text, canRetry) {
    $("gate-title").textContent = title;
    $("gate-text").textContent = text;
    $("btn-retry").classList.toggle("hidden", !canRetry);
    $("gate").classList.remove("hidden");
    $("panel").classList.add("hidden");
    $("whoami").classList.add("hidden");
    $("btn-logout").classList.add("hidden");
  }

  function enterPanel() {
    $("gate").classList.add("hidden");
    $("panel").classList.remove("hidden");
    $("whoami").classList.remove("hidden");
    $("btn-logout").classList.remove("hidden");

    var w = $("whoami");
    w.textContent = "";
    var b = document.createElement("b");
    b.textContent = me.username;
    w.appendChild(document.createTextNode("管理员 "));
    w.appendChild(b);
  }

  async function boot() {
    session = getSession();
    if (!session || !session.token) {
      showGate("请先登录", "管理后台需要管理员账号登录后才能访问。请先到课堂助手登录，再回到本页。", false);
      return;
    }
    try {
      me = await api("me");
    } catch (e) {
      if (e.status === 401) {
        showGate("登录已过期", "会话已失效，请重新登录课堂助手后再回到管理后台。", false);
      } else {
        showGate("无法连接服务器", e.message || "网络异常，请稍后重试。", true);
      }
      return;
    }
    if (!me.is_admin) {
      showGate("需要管理员权限", "当前账号「" + me.username + "」不是管理员。若你刚被设为管理员，请重新登录一次以刷新会话。", true);
      return;
    }
    enterPanel();
    await loadUsers();
  }

  /* ---------------- 数据加载与渲染 ---------------- */
  async function loadUsers() {
    try {
      var data = await api("admin/users");
      users = data.users || [];
      $("stat-users").textContent = String((data.stats && data.stats.users) || users.length);
      $("stat-classes").textContent = String((data.stats && data.stats.classes) || 0);
      $("stat-students").textContent = String((data.stats && data.stats.students) || 0);

      var hint = "";
      roleColumnOk = data.role_column !== false;
      if (!roleColumnOk) {
        hint = "数据库缺少 role 字段，管理员暂由环境变量 ADMIN_USERNAME 指定。执行升级 SQL 后可在此直接授予管理员。";
      } else {
        hint = "可通过「编辑」把任意教师设为管理员；管理员之间不能互相删号，至少保留一位。";
      }
      $("stat-hint-text").textContent = hint;

      renderRows();
    } catch (e) {
      if (e.status === 401) {
        showGate("登录已过期", "会话已失效，请重新登录后再回到管理后台。", false);
        return;
      }
      if (e.status === 403) {
        showGate("需要管理员权限", e.message || "当前账号没有管理员权限。", true);
        return;
      }
      toast(e.message, true);
    }
  }

  function renderRows() {
    var tbody = $("user-rows");
    tbody.textContent = "";

    var kw = keyword.trim().toLowerCase();
    var list = kw
      ? users.filter(function (u) { return String(u.username).toLowerCase().indexOf(kw) >= 0; })
      : users;

    $("count-label").textContent = kw
      ? "匹配 " + list.length + " / " + users.length + " 个账号"
      : "共 " + users.length + " 个账号";

    $("empty-hint").classList.toggle("hidden", list.length > 0);

    list.forEach(function (u) {
      var tr = document.createElement("tr");
      var isSelf = me && u.id === me.id;
      if (isSelf) tr.classList.add("is-self");

      // ID
      var tdId = document.createElement("td");
      tdId.className = "col-id";
      tdId.textContent = String(u.id);
      tr.appendChild(tdId);

      // 用户名
      var tdName = document.createElement("td");
      var nameWrap = document.createElement("span");
      nameWrap.className = "user-name";
      nameWrap.textContent = u.username;
      if (isSelf) {
        var tag = document.createElement("span");
        tag.className = "self-tag";
        tag.textContent = "当前";
        nameWrap.appendChild(tag);
      }
      tdName.appendChild(nameWrap);
      tr.appendChild(tdName);

      // 角色
      var tdRole = document.createElement("td");
      tdRole.className = "col-role";
      var roleTag = document.createElement("span");
      roleTag.className = "role-tag" + (u.role === "admin" ? " admin" : "");
      roleTag.textContent = u.role === "admin" ? "管理员" : "教师";
      tdRole.appendChild(roleTag);
      tr.appendChild(tdRole);

      // 注册时间
      var tdDate = document.createElement("td");
      tdDate.className = "date-cell";
      tdDate.textContent = fmtDate(u.created_at);
      tr.appendChild(tdDate);

      // 班级数 / 学生数
      var tdCls = document.createElement("td");
      tdCls.className = "col-num";
      tdCls.textContent = String(u.class_count);
      tr.appendChild(tdCls);

      var tdStu = document.createElement("td");
      tdStu.className = "col-num";
      tdStu.textContent = String(u.student_count);
      tr.appendChild(tdStu);

      // 操作
      var tdOps = document.createElement("td");
      tdOps.className = "col-ops";
      var ops = document.createElement("div");
      ops.className = "ops";

      var btnEdit = document.createElement("button");
      btnEdit.type = "button";
      btnEdit.className = "op";
      btnEdit.textContent = "编辑";
      btnEdit.addEventListener("click", function () { openEdit(u); });
      ops.appendChild(btnEdit);

      var btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "op del";
      btnDel.textContent = "删除";
      btnDel.disabled = isSelf;
      btnDel.title = isSelf ? "不能删除当前登录的账号" : "删除该账号及其全部数据";
      btnDel.addEventListener("click", function () { openDelete(u); });
      ops.appendChild(btnDel);

      tdOps.appendChild(ops);
      tr.appendChild(tdOps);

      tbody.appendChild(tr);
    });
  }

  /* ---------------- 模态：编辑 ---------------- */
  function openEdit(u) {
    editingUser = u;
    $("edit-sub").textContent = "账号 ID " + u.id + " · 注册于 " + fmtDate(u.created_at) +
      " · " + u.class_count + " 个班级 / " + u.student_count + " 名学生";
    $("edit-username").value = u.username;
    $("edit-password").value = "";
    $("edit-msg").textContent = "";

    var roleField = $("role-field");
    var roleSel = $("edit-role");
    var isSelf = me && u.id === me.id;

    if (!roleColumnOk) {
      roleField.classList.add("hidden");
    } else {
      roleField.classList.remove("hidden");
      roleSel.value = u.role === "admin" ? "admin" : "teacher";
      // 不能给自己降级，避免把唯一的入口锁死
      Array.prototype.forEach.call(roleSel.options, function (o) {
        o.disabled = isSelf && o.value !== "admin";
      });
    }

    $("edit-mask").classList.remove("hidden");
    setTimeout(function () { $("edit-username").focus(); }, 60);
  }

  function closeEdit() {
    $("edit-mask").classList.add("hidden");
    editingUser = null;
  }

  async function saveEdit() {
    if (!editingUser) return;
    var body = {};
    var u = editingUser;

    var name = $("edit-username").value.trim();
    if (!name) { $("edit-msg").textContent = "用户名不能为空"; return; }
    if (name.length > 30) { $("edit-msg").textContent = "用户名最多 30 个字符"; return; }
    if (name !== u.username) body.username = name;

    var pwd = $("edit-password").value;
    if (pwd) {
      if (pwd.length < 6) { $("edit-msg").textContent = "密码至少 6 位"; return; }
      if (pwd.length > 128) { $("edit-msg").textContent = "密码最多 128 位"; return; }
      body.password = pwd;
    }

    var roleField = $("role-field");
    if (!roleField.classList.contains("hidden")) {
      var role = $("edit-role").value;
      if (role !== u.role) body.role = role;
    }

    if (!Object.keys(body).length) {
      $("edit-msg").textContent = "没有做任何修改";
      return;
    }

    var btn = $("edit-save");
    btn.disabled = true;
    btn.textContent = "保存中…";
    $("edit-msg").textContent = "";
    try {
      await api("admin/users/" + u.id, { method: "PATCH", body: body });
      // 改了自己的用户名，同步本地会话显示
      if (body.username && me && me.id === u.id) {
        me.username = body.username;
        if (session) {
          session.username = body.username;
          localStorage.setItem(LS_SESSION, JSON.stringify(session));
        }
        enterPanel();
      }
      closeEdit();
      toast("已保存修改");
      await loadUsers();
    } catch (e) {
      $("edit-msg").textContent = e.message;
    } finally {
      btn.disabled = false;
      btn.textContent = "保存修改";
    }
  }

  /* ---------------- 模态：删除 ---------------- */
  function openDelete(u) {
    deletingUser = u;
    $("del-sub").textContent = "即将删除账号「" + u.username + "」（ID " + u.id + "）。";
    $("del-msg").textContent = "";
    $("del-mask").classList.remove("hidden");
  }

  function closeDelete() {
    $("del-mask").classList.add("hidden");
    deletingUser = null;
  }

  async function confirmDelete() {
    if (!deletingUser) return;
    var u = deletingUser;
    var btn = $("del-confirm");
    btn.disabled = true;
    btn.textContent = "删除中…";
    $("del-msg").textContent = "";
    try {
      await api("admin/users/" + u.id, { method: "DELETE" });
      closeDelete();
      toast("已删除账号「" + u.username + "」");
      await loadUsers();
    } catch (e) {
      $("del-msg").textContent = e.message;
    } finally {
      btn.disabled = false;
      btn.textContent = "确认删除";
    }
  }

  /* ---------------- 事件绑定 ---------------- */
  $("btn-retry").addEventListener("click", function () { boot(); });
  $("btn-refresh").addEventListener("click", function () { loadUsers(); });

  $("search").addEventListener("input", function (e) {
    keyword = e.target.value;
    renderRows();
  });

  $("edit-cancel").addEventListener("click", closeEdit);
  $("edit-save").addEventListener("click", saveEdit);
  $("edit-mask").addEventListener("click", function (e) {
    if (e.target === $("edit-mask")) closeEdit();
  });
  $("edit-password").addEventListener("keydown", function (e) {
    if (e.key === "Enter") saveEdit();
  });

  $("del-cancel").addEventListener("click", closeDelete);
  $("del-confirm").addEventListener("click", confirmDelete);
  $("del-mask").addEventListener("click", function (e) {
    if (e.target === $("del-mask")) closeDelete();
  });

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (!$("edit-mask").classList.contains("hidden")) closeEdit();
    else if (!$("del-mask").classList.contains("hidden")) closeDelete();
  });

  $("btn-logout").addEventListener("click", async function () {
    try { await api("logout", { method: "POST" }); } catch (e) { /* 忽略 */ }
    localStorage.removeItem(LS_SESSION);
    localStorage.removeItem("classroom-picker");
    localStorage.removeItem("classroom-picker-class");
    location.href = "app.html";
  });

  /* 背景星点（与落地页同款，轻量） */
  function initStars() {
    var cvs = $("bg-stars");
    if (!cvs) return;
    var ctx = cvs.getContext("2d");
    var stars = [], w = 0, h = 0;
    var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    function build() {
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      w = cvs.clientWidth; h = cvs.clientHeight;
      cvs.width = Math.floor(w * dpr); cvs.height = Math.floor(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var n = Math.min(150, Math.max(50, Math.floor(w * h / 12000)));
      stars = [];
      for (var i = 0; i < n; i++) {
        stars.push({ x: Math.random() * w, y: Math.random() * h, r: Math.random() * 1.2 + 0.3, a: Math.random() * 0.5 + 0.18, t: Math.random() * 6.28 });
      }
    }

    var raf = 0;
    function draw() {
      ctx.clearRect(0, 0, w, h);
      for (var i = 0; i < stars.length; i++) {
        var s = stars[i];
        s.t += 0.014;
        ctx.beginPath();
        ctx.fillStyle = "rgba(150,232,255," + (s.a * (0.6 + 0.4 * Math.sin(s.t))).toFixed(3) + ")";
        ctx.arc(s.x, s.y, s.r, 0, 6.2832);
        ctx.fill();
      }
      if (!reduce) raf = requestAnimationFrame(draw);
    }

    build(); draw();
    if (reduce) cancelAnimationFrame(raf);
    var rt = 0;
    window.addEventListener("resize", function () {
      clearTimeout(rt);
      rt = setTimeout(function () { build(); if (reduce) draw(); }, 180);
    });
  }

  function start() {
    initStars();
    boot();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
