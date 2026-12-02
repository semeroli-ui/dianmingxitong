/**
 * 端到端接口测试（不需要 wrangler / 网络）
 * 用 Node 22 内置 node:sqlite 模拟 Cloudflare D1，直接调用 Functions 的 onRequest。
 *
 * 运行：node tools/test-api.mjs
 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const { onRequest } = await import(pathToFileURL(join(ROOT, "functions/api/[[route]].js")).href);

/* ---------------- D1 兼容层 ---------------- */
class Stmt {
  constructor(db, sql, args = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }
  bind(...a) { return new Stmt(this.db, this.sql, a); }
  async first() {
    const row = this.db.prepare(this.sql).get(...this.args);
    return row === undefined ? null : row;
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.args) };
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.args);
    return { meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } };
  }
}
class FakeDB {
  constructor(sqlText) {
    this.db = new DatabaseSync(":memory:");
    if (sqlText) this.db.exec(sqlText);
  }
  prepare(sql) { return new Stmt(this.db, sql); }
  /** 测试断言用：直接查一行 */
  q(sql, ...args) { return this.db.prepare(sql).get(...args); }
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  }
  exec(sql) { this.db.exec(sql); }
}

/* ---------------- 请求辅助 ---------------- */
let BASE = "http://test.local";
function call(path, { method = "GET", body, token, env } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  const req = new Request(BASE + "/api/" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return onRequest({ request: req, env });
}
async function j(res) {
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

/* ---------------- 断言 ---------------- */
let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  \x1b[32m✓\x1b[0m " + name); }
  else { fail++; console.log("  \x1b[31m✗\x1b[0m " + name + (detail ? "  →  " + JSON.stringify(detail) : "")); }
}

/* ================= 场景 1：全新数据库（含 role 字段） ================= */
console.log("\n[场景 1] 新库 · 管理员完整链路");
{
  const DB = new FakeDB(readFileSync(join(ROOT, "schema.sql"), "utf8"));
  const env = { DB };

  // 注册两个账号
  const a = await j(await call("register", { method: "POST", body: { username: "admin_a", password: "secret123" }, env }));
  const b = await j(await call("register", { method: "POST", body: { username: "teacher_b", password: "secret123" }, env }));
  ok("注册 admin_a", a.status === 200 && a.data.token, a);
  ok("注册 teacher_b", b.status === 200 && b.data.token, b);
  const tokenA = a.data.token;
  const tokenB = b.data.token;

  // 默认角色
  const meA0 = await j(await call("me", { token: tokenA, env }));
  ok("普通账号 is_admin=false", meA0.status === 200 && meA0.data.is_admin === false, meA0);
  ok("普通账号 role=teacher", meA0.data.role === "teacher", meA0);

  // 普通账号访问管理接口 → 403
  const forbidden = await j(await call("admin/users", { token: tokenB, env }));
  ok("普通账号访问 admin/users 返回 403", forbidden.status === 403, forbidden);

  // 未登录访问 admin 接口 → 401
  const anon = await j(await call("admin/users", { env }));
  ok("未登录访问 admin/users 返回 401", anon.status === 401, anon);

  // 手动提升 admin_a
  DB.exec("UPDATE teachers SET role = 'admin' WHERE username = 'admin_a'");

  const meA = await j(await call("me", { token: tokenA, env }));
  ok("提升后 is_admin=true", meA.data.is_admin === true, meA);

  // 用户列表
  const list = await j(await call("admin/users", { token: tokenA, env }));
  ok("用户列表返回 2 条", list.status === 200 && list.data.users.length === 2, list.data.users);
  ok("列表含 role / 班级数 / 学生数", list.data.users.every(u =>
    "role" in u && "class_count" in u && "student_count" in u), list.data.users[0]);
  ok("统计 users=2", list.data.stats.users === 2, list.data.stats);
  ok("role_column=true", list.data.role_column === true, list.data);

  // 给 teacher_b 建班级 + 学生，验证统计聚合
  const cls = await j(await call("classes", { method: "POST", body: { name: "高一(1)班" }, token: tokenB, env }));
  const cid = cls.data.id;
  await call(`classes/${cid}/students`, { method: "POST", body: { names: ["张三", "李四", "王五"] }, token: tokenB, env });

  const list2 = await j(await call("admin/users", { token: tokenA, env }));
  const ub = list2.data.users.find(u => u.username === "teacher_b");
  ok("teacher_b 班级数=1", ub.class_count === 1, ub);
  ok("teacher_b 学生数=3", ub.student_count === 3, ub);
  ok("全局统计 classes=1 students=3",
    list2.data.stats.classes === 1 && list2.data.stats.students === 3, list2.data.stats);

  // 编辑用户名
  const ren = await j(await call("admin/users/" + ub.id, { method: "PATCH", body: { username: "teacher_b2" }, token: tokenA, env }));
  ok("改名成功", ren.status === 200 && ren.data.user.username === "teacher_b2", ren);

  // 重名冲突
  const dup = await j(await call("admin/users/" + ub.id, { method: "PATCH", body: { username: "admin_a" }, token: tokenA, env }));
  ok("改成已存在用户名被拒", dup.status === 400, dup);

  // 用户名过长
  const longName = await j(await call("admin/users/" + ub.id, { method: "PATCH", body: { username: "x".repeat(31) }, token: tokenA, env }));
  ok("用户名超 30 字被拒", longName.status === 400, longName);

  // 空修改
  const noop = await j(await call("admin/users/" + ub.id, { method: "PATCH", body: {}, token: tokenA, env }));
  ok("空修改被拒", noop.status === 400, noop);

  // 重置密码 → 旧 token 失效
  const pwd = await j(await call("admin/users/" + ub.id, { method: "PATCH", body: { password: "newpass888" }, token: tokenA, env }));
  ok("重置密码成功", pwd.status === 200, pwd);

  const afterReset = await j(await call("classes", { token: tokenB, env }));
  ok("被重置密码后旧会话失效(401)", afterReset.status === 401, afterReset);

  const loginNew = await j(await call("login", { method: "POST", body: { username: "teacher_b2", password: "newpass888" }, env }));
  ok("用新密码 + 新用户名登录成功", loginNew.status === 200 && loginNew.data.token, loginNew);

  const loginOld = await j(await call("login", { method: "POST", body: { username: "teacher_b2", password: "secret123" }, env }));
  ok("用旧密码登录失败", loginOld.status === 401, loginOld);

  // 角色提升 / 自我降级保护
  const promote = await j(await call("admin/users/" + ub.id, { method: "PATCH", body: { role: "admin" }, token: tokenA, env }));
  ok("提升他人为管理员", promote.status === 200 && promote.data.user.role === "admin", promote);

  const meAdminId = (await j(await call("me", { token: tokenA, env }))).data.id;
  const selfDemote = await j(await call("admin/users/" + meAdminId, { method: "PATCH", body: { role: "teacher" }, token: tokenA, env }));
  ok("不能取消自己的管理员权限", selfDemote.status === 400, selfDemote);

  const selfDel = await j(await call("admin/users/" + meAdminId, { method: "DELETE", token: tokenA, env }));
  ok("不能删除自己", selfDel.status === 400, selfDel);

  // 删除用户 → 级联
  const del = await j(await call("admin/users/" + ub.id, { method: "DELETE", token: tokenA, env }));
  ok("删除用户成功", del.status === 200, del);
  ok("删除后 teachers 只剩 1 个", DB.q("SELECT COUNT(*) n FROM teachers").n === 1);
  ok("级联删除 classes", DB.q("SELECT COUNT(*) n FROM classes").n === 0);
  ok("级联删除 students", DB.q("SELECT COUNT(*) n FROM students").n === 0);
  ok("级联删除 sessions", DB.q("SELECT COUNT(*) n FROM sessions").n === 1); // 只剩 admin_a

  // 删除不存在的用户
  const del404 = await j(await call("admin/users/99999", { method: "DELETE", token: tokenA, env }));
  ok("删除不存在用户返回 404", del404.status === 404, del404);

  // 改自己的用户名后仍可用
  const selfRename = await j(await call("admin/users/" + meAdminId, { method: "PATCH", body: { username: "admin_root" }, token: tokenA, env }));
  ok("管理员改自己用户名", selfRename.status === 200, selfRename);
  const meAfter = await j(await call("me", { token: tokenA, env }));
  ok("改名后会话仍有效", meAfter.status === 200 && meAfter.data.username === "admin_root", meAfter);
  ok("改名后仍是管理员", meAfter.data.is_admin === true, meAfter);
}

/* ================= 场景 2：存量旧库（无 role 字段） ================= */
console.log("\n[场景 2] 旧库降级 · 缺 role 字段不应 500");
{
  const legacySchema = readFileSync(join(ROOT, "schema.sql"), "utf8")
    .replace(/\s*role TEXT NOT NULL DEFAULT 'teacher',/, "");
  const DB = new FakeDB(legacySchema);
  const env = { DB };

  const a = await j(await call("register", { method: "POST", body: { username: "old_user", password: "secret123" }, env }));
  ok("旧库注册成功", a.status === 200, a);
  const token = a.data.token;

  const me1 = await j(await call("me", { token, env }));
  ok("旧库 /me 返回 200（不炸）", me1.status === 200, me1);
  ok("旧库 /me is_admin=false", me1.data.is_admin === false, me1);
  ok("旧库 /me role_column=false", me1.data.role_column === false, me1);

  const denied = await j(await call("admin/users", { token, env }));
  ok("旧库普通用户仍被拒 403", denied.status === 403, denied);

  // 用环境变量指定管理员
  const env2 = { DB, ADMIN_USERNAME: "old_user" };
  const me2 = await j(await call("me", { token, env: env2 }));
  ok("环境变量指定后 is_admin=true", me2.data.is_admin === true, me2);

  const list = await j(await call("admin/users", { token, env: env2 }));
  ok("旧库也能拉列表", list.status === 200 && list.data.users.length === 1, list);
  ok("旧库列表 role_column=false", list.data.role_column === false, list.data);

  const uid = list.data.users[0].id;
  const roleEdit = await j(await call("admin/users/" + uid, { method: "PATCH", body: { role: "admin" }, token, env: env2 }));
  ok("旧库改角色返回明确 400 提示", roleEdit.status === 400 && /role/.test(roleEdit.data.error || ""), roleEdit);

  const rename = await j(await call("admin/users/" + uid, { method: "PATCH", body: { username: "old_user2" }, token, env: env2 }));
  ok("旧库改名仍可用", rename.status === 200, rename);
}

/* ================= 场景 3：既有业务回归 ================= */
console.log("\n[场景 3] 既有业务回归");
{
  const DB = new FakeDB(readFileSync(join(ROOT, "schema.sql"), "utf8"));
  const env = { DB };
  const a = await j(await call("register", { method: "POST", body: { username: "t1", password: "secret123" }, env }));
  const t = a.data.token;

  const c = await j(await call("classes", { method: "POST", body: { name: "二班" }, token: t, env }));
  const cid = c.data.id;
  const imp = await j(await call(`classes/${cid}/students`, { method: "POST", body: { names: ["甲", "乙"] }, token: t, env }));
  ok("导入 2 人", imp.data.added === 2, imp);

  await call(`classes/${cid}/students`, { method: "POST", body: { names: Array(201).fill("x") }, token: t, env });
  const tooMany = await j(await call(`classes/${cid}/students`, { method: "POST", body: { names: Array(201).fill("x") }, token: t, env }));
  ok("超过 200 人导入被拒", tooMany.status === 400, tooMany);

  const stu = await j(await call(`classes/${cid}/students`, { token: t, env }));
  const sid = stu.data.students[0].id;
  const pts = await j(await call(`classes/${cid}/students/${sid}/points`, { method: "POST", body: { delta: 5 }, token: t, env }));
  ok("加 5 分", pts.data.points === 5, pts);

  const clear = await j(await call(`classes/${cid}/students`, { method: "DELETE", token: t, env }));
  ok("批量清空学生", clear.data.removed === 2, clear);

  const noSuch = await j(await call("nope", { token: t, env }));
  ok("未知接口返回 404", noSuch.status === 404, noSuch);
}

/* ---------------- 汇总 ---------------- */
console.log("\n" + "─".repeat(52));
console.log(`  通过 ${pass} 项，失败 ${fail} 项`);
console.log("─".repeat(52) + "\n");
process.exit(fail ? 1 : 0);
