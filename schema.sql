/* 课堂点名系统 D1 数据库结构
 *
 * 注意：本文件不使用行注释（两个连字符那种），只用块注释。
 * 原因：D1 Console 粘贴多行 SQL 时有时会把整段压成一行，
 * 行注释会吞掉它后面直到行尾的全部内容（包括闭合括号和后续建表语句），
 * 表现为 incomplete input: SQLITE_ERROR。块注释有明确的结束符，不会出这个问题。
 *
 * 全部语句都是 IF NOT EXISTS，可重复执行，不会丢数据。
 */

CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  /* 'teacher' 普通教师 / 'admin' 管理员（可进入管理后台管理用户） */
  role TEXT NOT NULL DEFAULT 'teacher',
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(teacher_id, name)
);

CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(class_id, name)
);

/* 登录/注册限流表
 * key 形如 login:<ip>:<用户名> 或 reg:<ip>
 * failures 在 window_start 起的时间窗内累计；locked_until 为锁定截止的 unix 秒
 */
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_classes_teacher ON classes(teacher_id);
CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id);
