// Cloudflare Pages Functions 后端 API（catch-all）
// 路由：/api/*
// 依赖 D1 绑定：env.DB

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const SESSION_DAYS = 30;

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

/* ---------- 会话 ---------- */
async function authTeacher(env, request) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT t.id, t.username FROM sessions s
     JOIN teachers t ON t.id = s.teacher_id
     WHERE s.token = ? AND s.expires_at > unixepoch()`
  ).bind(token).first();
  return row || null;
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
      const { username, password } = await request.json();
      if (!username || !username.trim()) return err("请输入用户名");
      if (!password || password.length < 6) return err("密码至少 6 位");
      const name = username.trim();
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
      const { username, password } = await request.json();
      const row = await env.DB.prepare(
        "SELECT id, pass_hash, salt FROM teachers WHERE username = ?"
      ).bind((username || "").trim()).first();
      if (!row) return err("用户名或密码错误", 401);
      const hash = await hashPassword(password || "", row.salt);
      if (hash !== row.pass_hash) return err("用户名或密码错误", 401);
      const token = randomB64(32);
      await env.DB.prepare(
        "INSERT INTO sessions (token, teacher_id, expires_at) VALUES (?, ?, unixepoch() + ?)"
      ).bind(token, row.id, SESSION_DAYS * 86400).run();
      return json({ token, username: (username || "").trim() });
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
      const { name } = await request.json();
      const n = (name || "").trim();
      if (!n) return err("请输入班级名称");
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
      const { names } = await request.json();
      if (!Array.isArray(names) || !names.length) return err("没有可导入的姓名");
      let added = 0;
      const stmt = env.DB.prepare(
        "INSERT INTO students (class_id, name) VALUES (?, ?) ON CONFLICT(class_id, name) DO NOTHING"
      );
      const batch = names.map(n => stmt.bind(cid, String(n).trim()))
        .filter((_, i) => String(names[i]).trim());
      if (batch.length) {
        const results = await env.DB.batch(batch);
        added = results.reduce((s, r) => s + (r.meta.changes || 0), 0);
      }
      return json({ added });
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
      const { delta } = await request.json();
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
