// Cloudflare Pages Functions 后端 API（catch-all）
// 路由：/api/*
// 依赖 D1 绑定：env.DB

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const SESSION_DAYS = 7;           // 会话有效期由 30 天收紧至 7 天
const MAX_LOGIN_FAILURES = 5;     // 连续失败 5 次
const LOGIN_LOCK_SECONDS = 900;   // 锁定 15 分钟

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function err(msg, status = 400) {
  return json({ error: msg }, status);
}

/* ---------- 密码哈希（PBKDF2-SHA256） ---------- */
async function hashPassword(password, saltB64) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const salt = Uint8Array.from(atob(saltB64), c => c.charCodeAt(0));
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}
function randomB64(len) {
  const a = new Uint8Array(len);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a));
}

/* ---------- 常量时间比较，避免时序侧信道 ---------- */
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ---------- 统一的 JSON 解析：坏 JSON 返回空对象，由校验给出友好提示 ---------- */
async function readJson(request) {
  try { return await request.json(); } catch (e) { return {}; }
}

/* ---------- 登录 / 注册限流（基于 D1 的 login_attempts 表） ---------- */
function clientIP(request) {
  return request.headers.get("CF-Connecting-IP")
    || (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim()
    || "unknown";
}
async function getAttempt(env, key) {
  return await env.DB.prepare(
    "SELECT failures, locked_until, window_start FROM login_attempts WHERE key = ?"
  ).bind(key).first();
}
async function saveAttempt(env, key, failures, lockedUntil, now) {
  await env.DB.prepare(
    `INSERT INTO login_attempts (key, failures, locked_until, window_start, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET failures = excluded.failures,
       locked_until = excluded.locked_until, window_start = excluded.window_start,
       updated_at = excluded.updated_at`
  ).bind(key, failures, lockedUntil, now, now).run();
}
// 登录：返回锁定的剩余秒数（0 表示未锁定）
async function loginLockRemaining(env, key) {
  const row = await getAttempt(env, key);
  if (!row) return 0;
  const now = Math.floor(Date.now() / 1000);
  return row.locked_until > now ? row.locked_until - now : 0;
}
async function recordLoginFailure(env, key) {
  const now = Math.floor(Date.now() / 1000);
  const row = await getAttempt(env, key);
  const inWindow = row && row.window_start > now - LOGIN_LOCK_SECONDS;
  const failures = inWindow ? row.failures + 1 : 1;
  const lockedUntil = failures >= MAX_LOGIN_FAILURES ? now + LOGIN_LOCK_SECONDS : 0;
  await saveAttempt(env, key, failures, lockedUntil, now);
  return lockedUntil ? LOGIN_LOCK_SECONDS : 0;
}
async function clearLoginFailures(env, key) {
  await env.DB.prepare("DELETE FROM login_attempts WHERE key = ?").bind(key).run();
}
// 注册：同一 IP 每小时最多 10 次，返回限流剩余秒数（0 表示放行）
async function registerLimitRemaining(env, ip) {
  const now = Math.floor(Date.now() / 1000);
  const key = "reg:" + ip;
  const row = await getAttempt(env, key);
  const inWindow = row && row.window_start > now - 3600;
  if (inWindow && row.failures >= 10) return 3600 - (now - row.window_start);
  await saveAttempt(env, key, inWindow ? row.failures + 1 : 1, 0, now);
  return 0;
}

/* ---------- 会话 ---------- */
function bearerToken(request) {
  const header = request.headers.get("Authorization") || "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

// role 列可能尚未随升级脚本添加，缓存探测结果，避免每次请求都失败一次
let roleColumn = null; // null=未探测 / true=存在 / false=缺失

async function authTeacher(env, request) {
  const token = bearerToken(request);
  if (!token) return null;
  const baseSql =
    `SELECT t.id, t.username FROM sessions s
     JOIN teachers t ON t.id = s.teacher_id
     WHERE s.token = ? AND s.expires_at > unixepoch()`;

  if (roleColumn !== false) {
    try {
      const row = await env.DB.prepare(
        `SELECT t.id, t.username, t.role FROM sessions s
         JOIN teachers t ON t.id = s.teacher_id
         WHERE s.token = ? AND s.expires_at > unixepoch()`
      ).bind(token).first();
      roleColumn = true;
      return row ? { id: row.id, username: row.username, role: row.role || "teacher" } : null;
    } catch (e) {
      // 存量数据库未加 role 字段，降级为旧查询
      roleColumn = false;
    }
  }

  const row = await env.DB.prepare(baseSql).bind(token).first();
  return row ? { id: row.id, username: row.username, role: "teacher" } : null;
}

/* ---------- 管理员判定 ----------
 * 两种方式，任一命中即为管理员：
 *   1) teachers.role = 'admin'（推荐，执行升级 SQL 后使用）
 *   2) 环境变量 ADMIN_USERNAME 与该用户名一致（无需改库，应急用）
 */
function isAdmin(teacher, env) {
  if (!teacher) return false;
  if (teacher.role === "admin") return true;
  const configured = String((env && env.ADMIN_USERNAME) || "").trim().toLowerCase();
  if (!configured) return false;
  return String(teacher.username || "").trim().toLowerCase() === configured;
}

function roleSelect() {
  return roleColumn === false ? "'teacher'" : "COALESCE(t.role, 'teacher')";
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, "");
  const method = request.method;

  if (!env.DB) return err("未配置 D1 数据库绑定", 500);

  try {
    /* ----- 注册 ----- */
    if (path === "register" && method === "POST") {
      const { username, password } = await readJson(request);
      const rawName = typeof username === "string" ? username.trim() : "";
      if (!rawName) return err("请输入用户名");
      if (rawName.length > 30) return err("用户名最多 30 个字符");
      if (typeof password !== "string" || password.length < 6) return err("密码至少 6 位");
      if (password.length > 128) return err("密码最多 128 位");
      const regWait = await registerLimitRemaining(env, clientIP(request));
      if (regWait) return err(`注册过于频繁，请 ${Math.ceil(regWait / 60)} 分钟后再试`, 429);
      const name = rawName;
      const exists = await env.DB.prepare("SELECT id FROM teachers WHERE username = ?").bind(name).first();
      if (exists) return err("该用户名已被注册");
      const salt = randomB64(16);
      const hash = await hashPassword(password, salt);
      const res = await env.DB.prepare(
        "INSERT INTO teachers (username, pass_hash, salt) VALUES (?, ?, ?)"
      ).bind(name, hash, salt).run();
      const token = randomB64(32);
      await env.DB.prepare(
        "INSERT INTO sessions (token, teacher_id, expires_at) VALUES (?, ?, unixepoch() + ?)"
      ).bind(token, res.meta.last_row_id, SESSION_DAYS * 86400).run();
      return json({ token, username: name });
    }

    /* ----- 登录 ----- */
    if (path === "login" && method === "POST") {
      const { username, password } = await readJson(request);
      const name = String(username || "").trim();
      const ip = clientIP(request);
      const key = `login:${ip}:${name}`;
      const lockWait = await loginLockRemaining(env, key);
      if (lockWait) return err(`尝试次数过多，请 ${Math.ceil(lockWait / 60)} 分钟后再试`, 429);
      const row = await env.DB.prepare(
        "SELECT id, pass_hash, salt FROM teachers WHERE username = ?"
      ).bind(name).first();
      if (!row) { await recordLoginFailure(env, key); return err("用户名或密码错误", 401); }
      const hash = await hashPassword(typeof password === "string" ? password : "", row.salt);
      if (!safeEqual(hash, row.pass_hash)) {
        await recordLoginFailure(env, key);
        return err("用户名或密码错误", 401);
      }
      await clearLoginFailures(env, key);
      // 顺手清理过期会话，避免 sessions 表无限增长
      await env.DB.prepare("DELETE FROM sessions WHERE expires_at <= unixepoch()").run();
      const token = randomB64(32);
      await env.DB.prepare(
        "INSERT INTO sessions (token, teacher_id, expires_at) VALUES (?, ?, unixepoch() + ?)"
      ).bind(token, row.id, SESSION_DAYS * 86400).run();
      return json({ token, username: name });
    }

    /* ----- 登出 ----- */
    if (path === "logout" && method === "POST") {
      const header = request.headers.get("Authorization") || "";
      const token = header.startsWith("Bearer ") ? header.slice(7) : "";
      if (token) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
      return json({ ok: true });
    }

    /* ----- 以下接口均需登录 ----- */
    const teacher = await authTeacher(env, request);
    if (!teacher) return err("未登录或会话已过期", 401);

    /* ----- 当前登录用户（含角色） ----- */
    if (path === "me" && method === "GET") {
      const admin = isAdmin(teacher, env);
      return json({
        id: teacher.id,
        username: teacher.username,
        role: admin ? "admin" : "teacher",
        is_admin: admin,
        role_column: roleColumn !== false,
      });
    }

    /* ===================== 管理员：用户管理 ===================== */
    if (path.startsWith("admin/") && !isAdmin(teacher, env)) {
      return err("需要管理员权限", 403);
    }

    /* ----- 用户列表 + 总览统计 ----- */
    if (path === "admin/users" && method === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT t.id, t.username, ${roleSelect()} AS role, t.created_at,
                (SELECT COUNT(*) FROM classes c WHERE c.teacher_id = t.id) AS class_count,
                (SELECT COUNT(*) FROM students s WHERE s.class_id IN
                   (SELECT id FROM classes c2 WHERE c2.teacher_id = t.id)) AS student_count
         FROM teachers t ORDER BY t.id`
      ).all();
      const envAdmin = String(env.ADMIN_USERNAME || "").trim().toLowerCase();
      const users = results.map(u => ({
        id: u.id,
        username: u.username,
        role: u.role === "admin" || (envAdmin && String(u.username).toLowerCase() === envAdmin) ? "admin" : "teacher",
        created_at: u.created_at,
        class_count: u.class_count || 0,
        student_count: u.student_count || 0,
      }));
      const stats = await env.DB.prepare(
        `SELECT (SELECT COUNT(*) FROM teachers) AS users,
                (SELECT COUNT(*) FROM classes) AS classes,
                (SELECT COUNT(*) FROM students) AS students`
      ).first();
      return json({
        users,
        stats: {
          users: (stats && stats.users) || 0,
          classes: (stats && stats.classes) || 0,
          students: (stats && stats.students) || 0,
        },
        role_column: roleColumn !== false,
        admin_source: String(env.ADMIN_USERNAME || "").trim() ? "env+db" : "db",
      });
    }

    /* ----- 编辑用户（用户名 / 重置密码 / 角色） ----- */
    const mAdminUser = path.match(/^admin\/users\/(\d+)$/);
    if (mAdminUser && (method === "PATCH" || method === "PUT")) {
      const uid = parseInt(mAdminUser[1], 10);
      const body = await readJson(request);
      const target = await env.DB.prepare(
        "SELECT id, username FROM teachers WHERE id = ?"
      ).bind(uid).first();
      if (!target) return err("用户不存在", 404);

      const sets = [];
      const binds = [];

      if (body.username !== undefined) {
        const n = String(body.username || "").trim();
        if (!n) return err("用户名不能为空");
        if (n.length > 30) return err("用户名最多 30 个字符");
        const dup = await env.DB.prepare(
          "SELECT id FROM teachers WHERE username = ? AND id <> ?"
        ).bind(n, uid).first();
        if (dup) return err("该用户名已被占用");
        sets.push("username = ?");
        binds.push(n);
      }

      let passwordChanged = false;
      if (body.password !== undefined && body.password !== null && body.password !== "") {
        const p = String(body.password);
        if (p.length < 6) return err("密码至少 6 位");
        if (p.length > 128) return err("密码最多 128 位");
        const salt = randomB64(16);
        const hash = await hashPassword(p, salt);
        sets.push("pass_hash = ?", "salt = ?");
        binds.push(hash, salt);
        passwordChanged = true;
      }

      if (body.role !== undefined) {
        if (roleColumn === false) {
          return err("数据库缺少 role 字段，请先执行升级 SQL（见 DEPLOY.md）", 400);
        }
        const r = body.role === "admin" ? "admin" : "teacher";
        if (uid === teacher.id && r !== "admin") return err("不能取消自己的管理员权限", 400);
        sets.push("role = ?");
        binds.push(r);
      }

      if (!sets.length) return err("没有需要修改的内容");

      binds.push(uid);
      await env.DB.prepare(`UPDATE teachers SET ${sets.join(", ")} WHERE id = ?`)
        .bind(...binds).run();

      // 重置密码后，该用户其它设备上的会话应当立即失效（保留当前管理员自己的会话）
      if (passwordChanged) {
        const cur = bearerToken(request);
        await env.DB.prepare(
          "DELETE FROM sessions WHERE teacher_id = ? AND token <> ?"
        ).bind(uid, cur || "").run();
      }

      const updated = await env.DB.prepare(
        `SELECT t.id, t.username, ${roleSelect()} AS role, t.created_at
         FROM teachers t WHERE t.id = ?`
      ).bind(uid).first();
      return json({ ok: true, user: updated });
    }

    /* ----- 删除用户（连带班级、学生、会话） ----- */
    if (mAdminUser && method === "DELETE") {
      const uid = parseInt(mAdminUser[1], 10);
      if (uid === teacher.id) return err("不能删除当前登录的账号", 400);
      const target = await env.DB.prepare(
        "SELECT id, username FROM teachers WHERE id = ?"
      ).bind(uid).first();
      if (!target) return err("用户不存在", 404);
      // 避免误删唯一的另一位管理员之外的人？无需限制，但要求至少保留一位管理员
      if (roleColumn !== false && target) {
        const admins = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM teachers WHERE role = 'admin'"
        ).first();
        const targetRole = await env.DB.prepare(
          "SELECT role FROM teachers WHERE id = ?"
        ).bind(uid).first();
        if (targetRole && targetRole.role === "admin" && admins && admins.n <= 1) {
          return err("至少要保留一位管理员，请先指定其他管理员", 400);
        }
      }
      await env.DB.prepare(
        "DELETE FROM students WHERE class_id IN (SELECT id FROM classes WHERE teacher_id = ?)"
      ).bind(uid).run();
      await env.DB.prepare("DELETE FROM classes WHERE teacher_id = ?").bind(uid).run();
      await env.DB.prepare("DELETE FROM sessions WHERE teacher_id = ?").bind(uid).run();
      await env.DB.prepare("DELETE FROM teachers WHERE id = ?").bind(uid).run();
      return json({ ok: true, removed_username: target.username });
    }

    /* ----- 班级列表（含学生数） ----- */
    if (path === "classes" && method === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT c.id, c.name, COUNT(s.id) AS student_count
         FROM classes c LEFT JOIN students s ON s.class_id = c.id
         WHERE c.teacher_id = ? GROUP BY c.id ORDER BY c.created_at`
      ).bind(teacher.id).all();
      return json({ classes: results });
    }

    /* ----- 新建班级 ----- */
    if (path === "classes" && method === "POST") {
      const { name } = await readJson(request);
      const n = String(name || "").trim();
      if (!n) return err("请输入班级名称");
      if (n.length > 30) return err("班级名称最多 30 个字符");
      const dup = await env.DB.prepare(
        "SELECT id FROM classes WHERE teacher_id = ? AND name = ?"
      ).bind(teacher.id, n).first();
      if (dup) return err("已有同名班级");
      const res = await env.DB.prepare(
        "INSERT INTO classes (teacher_id, name) VALUES (?, ?)"
      ).bind(teacher.id, n).run();
      return json({ id: res.meta.last_row_id, name: n, student_count: 0 });
    }

    /* ----- 删除班级 ----- */
    if (path === "classes" && method === "DELETE") {
      const id = parseInt(url.searchParams.get("id"), 10);
      if (!id) return err("缺少班级 ID");
      const own = await env.DB.prepare(
        "SELECT id FROM classes WHERE id = ? AND teacher_id = ?"
      ).bind(id, teacher.id).first();
      if (!own) return err("班级不存在", 404);
      await env.DB.prepare("DELETE FROM students WHERE class_id = ?").bind(id).run();
      await env.DB.prepare("DELETE FROM classes WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }

    /* 班级归属校验 */
    async function classOwned(classId) {
      if (!classId) return null;
      return await env.DB.prepare(
        "SELECT id FROM classes WHERE id = ? AND teacher_id = ?"
      ).bind(classId, teacher.id).first();
    }

    /* ----- 学生列表 ----- */
    const mStudents = path.match(/^classes\/(\d+)\/students$/);
    if (mStudents && method === "GET") {
      const cid = parseInt(mStudents[1], 10);
      if (!(await classOwned(cid))) return err("班级不存在", 404);
      const { results } = await env.DB.prepare(
        "SELECT id, name, points FROM students WHERE class_id = ? ORDER BY created_at, id"
      ).bind(cid).all();
      return json({ students: results });
    }

    /* ----- 批量导入学生 ----- */
    if (mStudents && method === "POST") {
      const cid = parseInt(mStudents[1], 10);
      if (!(await classOwned(cid))) return err("班级不存在", 404);
      const { names } = await readJson(request);
      if (!Array.isArray(names) || !names.length) return err("没有可导入的姓名");
      if (names.length > 200) return err("单次最多导入 200 人，请分批粘贴");
      const clean = names.map(n => String(n == null ? "" : n).trim()).filter(Boolean);
      if (clean.some(n => n.length > 20)) return err("姓名最多 20 个字符");
      let added = 0;
      const stmt = env.DB.prepare(
        "INSERT INTO students (class_id, name) VALUES (?, ?) ON CONFLICT(class_id, name) DO NOTHING"
      );
      const batch = clean.map(n => stmt.bind(cid, n));
      if (batch.length) {
        const results = await env.DB.batch(batch);
        added = results.reduce((s, r) => s + (r.meta.changes || 0), 0);
      }
      return json({ added });
    }

    /* ----- 批量清空学生（替代逐个 DELETE，避免 N 个并发请求） ----- */
    if (mStudents && method === "DELETE") {
      const cid = parseInt(mStudents[1], 10);
      if (!(await classOwned(cid))) return err("班级不存在", 404);
      const res = await env.DB.prepare("DELETE FROM students WHERE class_id = ?").bind(cid).run();
      return json({ ok: true, removed: res.meta.changes || 0 });
    }

    /* ----- 删除学生 ----- */
    const mStudent = path.match(/^classes\/(\d+)\/students\/(\d+)$/);
    if (mStudent && method === "DELETE") {
      const cid = parseInt(mStudent[1], 10), sid = parseInt(mStudent[2], 10);
      if (!(await classOwned(cid))) return err("班级不存在", 404);
      await env.DB.prepare("DELETE FROM students WHERE id = ? AND class_id = ?").bind(sid, cid).run();
      return json({ ok: true });
    }

    /* ----- 加减分 ----- */
    const mPoints = path.match(/^classes\/(\d+)\/students\/(\d+)\/points$/);
    if (mPoints && method === "POST") {
      const cid = parseInt(mPoints[1], 10), sid = parseInt(mPoints[2], 10);
      if (!(await classOwned(cid))) return err("班级不存在", 404);
      const { delta } = await readJson(request);
      const d = parseInt(delta, 10);
      if (!d) return err("分值无效");
      const row = await env.DB.prepare(
        "UPDATE students SET points = points + ? WHERE id = ? AND class_id = ? RETURNING points"
      ).bind(d, sid, cid).first();
      return json({ points: row ? row.points : 0 });
    }

    /* ----- 重置班级积分 ----- */
    const mReset = path.match(/^classes\/(\d+)\/points\/reset$/);
    if (mReset && method === "POST") {
      const cid = parseInt(mReset[1], 10);
      if (!(await classOwned(cid))) return err("班级不存在", 404);
      await env.DB.prepare("UPDATE students SET points = 0 WHERE class_id = ?").bind(cid).run();
      return json({ ok: true });
    }

    return err("接口不存在", 404);
  } catch (e) {
    return err("服务器错误: " + (e.message || e), 500);
  }
}
