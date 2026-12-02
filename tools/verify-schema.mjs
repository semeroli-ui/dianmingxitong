/* 验证 schema.sql 在「多行」与「压成一行」两种粘贴形态下都能执行 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const sql = readFileSync(join(ROOT, "schema.sql"), "utf8");

function run(label, text) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(text);
    const cols = db.prepare("PRAGMA table_info(teachers)").all().map(r => r.name);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
    console.log(`· ${label}`);
    console.log(`  teachers 字段: ${cols.length ? cols.join(", ") : "(表不存在)"}`);
    console.log(`  表: ${tables.length ? tables.join(", ") : "(无)"}`);
    return { ok: true, cols, tables };
  } catch (e) {
    console.log(`· ${label} → 抛错: ${e.message}`);
    return { ok: false, error: e.message };
  } finally {
    db.close();
  }
}

// 1) 原样（多行）
const r1 = run("多行原文", sql);
const ok1 = r1.ok && r1.cols.includes("role") && r1.tables.includes("teachers") && r1.tables.includes("login_attempts");

// 2) 压成一行（模拟 D1 Console 把换行吃掉）
const oneLine = sql.replace(/\s+/g, " ").trim();
const r2 = run("压成一行", oneLine);
const ok2 = r2.ok && r2.cols.includes("role") && r2.tables.includes("teachers") && r2.tables.includes("login_attempts");

// 3) 对照：旧版行注释写法压成一行 —— 复现用户踩的坑（语句被注释吞掉）
const legacy = `-- 课堂点名系统 D1 数据库结构 CREATE TABLE IF NOT EXISTS teachers ( id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, salt TEXT NOT NULL, -- 'teacher' 普通教师 role TEXT NOT NULL DEFAULT 'teacher', created_at INTEGER NOT NULL DEFAULT (unixepoch()) );`;
const r3 = run("旧版行注释·压成一行（预期建不出表）", legacy);
const ok3 = r3.ok && r3.tables.includes("teachers") && r3.cols.includes("role");

// 4) 幂等：重复执行两次
let ok4 = true;
{
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(sql); db.exec(sql);
    console.log("· 重复执行两次");
    console.log("  幂等 OK");
  } catch (e) {
    ok4 = false;
    console.log("  重复执行失败 → " + e.message);
  } finally { db.close(); }
}

console.log("\n结论：");
console.log(`  多行原文可执行且含 role      : ${ok1 ? "通过" : "失败"}`);
console.log(`  压成一行可执行且含 role      : ${ok2 ? "通过" : "失败"}`);
console.log(`  旧版行注释写法（对照）       : ${ok3 ? "居然也建出来了" : "如预期建不出表，证明行注释会吞语句"}`);
console.log(`  可重复执行                   : ${ok4 ? "通过" : "失败"}`);
const allOk = ok1 && ok2 && ok4 && !ok3;
console.log(`  → ${allOk ? "修复有效" : "仍需检查"}`);
process.exit(allOk ? 0 : 1);
