# 课堂点名系统 · 部署说明

技术栈：Cloudflare Pages（静态前端 + Pages Functions API）+ D1 数据库。

## 页面结构

| 路径 | 作用 | 说明 |
| --- | --- | --- |
| `/`（`index.html`） | 落地页 | 产品介绍，导航站收录、分享用的对外门面，含完整 SEO / OG 标签 |
| `/app.html` | 点名系统 | 实际使用的主界面（点名 / 分组 / 积分 / 名单） |
| `/admin.html` | 管理后台 | 仅管理员可见，查看 / 编辑 / 删除注册用户 |
| `/api/*` | 接口 | `functions/api/[[route]].js` catch-all |

## 一、创建 D1 数据库并初始化表

在 Cloudflare 控制台：**Workers & Pages → D1 → Create Database**，名称填 `dianming`。
创建后在数据库页面选择 **Console**，粘贴 `schema.sql` 的全部内容并执行。

> **存量数据库升级（重要）**：每次新增字段/表都要在 Console 手动补一次。
> 已经在线上运行的数据库**必须**在 Console 执行下面两段 SQL，否则对应功能会报 500 或 400：
>
> ```sql
> /* v2：登录/注册限流表 */
> CREATE TABLE IF NOT EXISTS login_attempts (
>   key TEXT PRIMARY KEY,
>   failures INTEGER NOT NULL DEFAULT 0,
>   locked_until INTEGER NOT NULL DEFAULT 0,
>   window_start INTEGER NOT NULL DEFAULT 0,
>   updated_at INTEGER NOT NULL DEFAULT (unixepoch())
> );
> ```
>
> ```sql
> /* v3：管理员角色（管理后台依赖此字段） */
> ALTER TABLE teachers ADD COLUMN role TEXT NOT NULL DEFAULT 'teacher';
> ```
>
> **执行时的两个常见报错，都不是故障：**
>
> - `incomplete input: SQLITE_ERROR` —— D1 Console 有时会把多行 SQL 压成一行，
>   行注释（两个连字符）会吞掉它后面直到行尾的所有内容，包括闭合括号。
>   本项目 `schema.sql` 已全部改用块注释避免此问题；
>   你自己写 SQL 时也别把行注释夹在一条语句中间。
> - `duplicate column name: role` —— 说明字段已经加过了，忽略即可，继续下一步。
>
> 建议**逐条**执行（一次粘一条），比整段粘贴稳。
> 顺序：**先升级数据库 → 后部署代码**，不要反过来。
>
> 即使忘了执行 ALTER，接口也不会挂：后端会自动降级为旧查询，只是管理后台无法授予角色，
> 此时管理员改为用下面的环境变量方式指定。

## 二、创建 Pages 项目并连接 GitHub

1. 控制台 **Workers & Pages → Create → Pages → Connect to Git**，选择仓库 `semeroli-ui/dianmingxitong`。
2. 构建设置：
   - Framework preset：**None**
   - Build command：留空
   - Build output directory：`/`（项目根目录，functions/ 会被自动识别为 API）
3. 先点 **Save and Deploy** 完成首次部署（此时 API 会报"未配置 D1"，下一步绑定后即恢复）。

## 三、绑定 D1

Pages 项目 → **Settings → Bindings → Add**：
- 类型：**D1 Database**
- Variable name：`DB`
- D1 database：选择 `dianming`
保存后**重新部署**一次（Deployments → 最新部署 → Retry deployment）使绑定生效。

## 四、设置管理员（二选一）

### 方式 A：数据库标记（推荐）

执行完 `ALTER TABLE` 后，在 D1 Console 先看一眼有哪些账号：

```sql
SELECT id, username, role, datetime(created_at, 'unixepoch', 'localtime') AS created
FROM teachers ORDER BY id;
```

再把某个账号设为管理员（用户名照抄上一步结果，注意前后不要带空格）：

```sql
UPDATE teachers SET role = 'admin' WHERE username = '你的用户名';
```

执行完再跑一次上面那条 SELECT，确认 `role` 已经变成 `admin`。
然后**刷新课堂助手页面**（不用退出重登，会话实时读取角色），顶栏就会出现「管理后台」按钮。

> 想把管理员改回普通教师：`UPDATE teachers SET role = 'teacher' WHERE username = '...';`
> 但注意别把最后一个管理员降级，否则没人能进后台了。

### 方式 B：环境变量（不改库）

Pages 项目 → **Settings → Environment variables** 添加：

- 变量名：`ADMIN_USERNAME`
- 值：你的用户名

添加后需要**重新部署**才生效。此方式下，用户名与它一致的账号即拥有管理员权限。

> 两种方式可同时使用。后台会有提示区分是否为数据库 `role` 字段模式。
> 安全约束：不能删除当前登录账号、不能取消自己的管理员权限、至少保留一位管理员。

## 五、使用

1. 打开 Pages 分配的 `https://<项目名>.pages.dev`（落地页），点「进入系统」；
2. 注册教师账号（用户名 + 至少 6 位密码）；
3. 创建班级（可创建 6 个班），在「名单管理」为每个班导入名单（支持从 Excel 复制粘贴）；
4. 顶部下拉框切换当前班级，点名 / 分组 / 积分均只针对当前班级；
5. 换电脑登录同一账号即可看到全部班级数据。

## 六、本地开发与调试

```bash
npx wrangler d1 execute dianming --local --file=schema.sql   # 初始化本地 D1
npx wrangler pages dev .                                      # 启动本地服务
# 打开 http://localhost:8788
```

不带后端直接打开 `app.html` 会进入"离线演示模式"，数据仅存本机浏览器。

## 七、站点图标

图标用纯 Node 脚本生成（无第三方依赖），改配色或形状后重跑即可：

```bash
node tools/gen-icons.mjs
```

产出文件（均放在项目根，被所有页面 `<link>` 引用）：

| 文件 | 用途 |
| --- | --- |
| `favicon.ico` | 含 16/32/48 多尺寸，浏览器地址栏、书签、历史记录 |
| `favicon.svg` | 现代浏览器优先使用，高清自适应 |
| `favicon-16.png` / `favicon-32.png` / `favicon-48.png` | 各尺寸回退 |
| `apple-touch-icon.png` | iOS 添加到桌面 |
| `icon-192.png` / `icon-512.png` | PWA / Android 主屏（`site.webmanifest`） |
| `og-image.png` | 社交平台与导航站分享缩略图（1200×630） |

## 八、点名音乐

点名时播放的背景音乐放在 `audio/` 目录，与站点同域加载（不走外链，避免跨境 CDN 慢或失效）。

| 文件 | 曲目 | 时长 |
| --- | --- | --- |
| `roll-rising-game.mp3` | 紧张推进 | 20 秒 |
| `roll-electro-sketch.mp3` | 电子脉冲 | 20 秒 |
| `roll-fluffing-duck.mp3` | 轻快跳跃 | 20 秒 |

- 曲目作者 **Kevin MacLeod (incompetech.com)**，授权 **CC BY 4.0**。落地页页脚与「名单管理」页底部已署名，
  **替换曲子时请保留署名，或换成同样免署名的音源**（CC BY 要求署名，不能删）。
- 原曲是 320kbps 完整版（数 MB），用 `tools/trim-mp3.mjs` 按帧边界截成 20 秒，体积压到约 780KB：

  ```bash
  node tools/trim-mp3.mjs 原曲.mp3 audio/roll-rising-game.mp3 20
  ```

  该脚本纯 Node 实现（无需 ffmpeg），截完会自动回读做帧链校验，确保没有半帧导致的爆音。
- 换曲只需两步：截好放进 `audio/`，改 `app.js` 顶部的 `MUSIC_TRACKS` 映射。
- 播放策略：点「开始点名」时渐入并循环 → 点「停止点名」后升调加速约 1 秒 → 揭晓瞬间随冲击波骤停。
- 选曲与开关记在浏览器 `localStorage`（键 `classroom-picker-music`），不跨设备同步；
  舞台右上角的音符按钮可在全屏投影时一键静音。
- 浏览器要求音频由用户手势触发，因此只有点「开始点名」才会出声；若被策略拦截会静默降级，不影响点名功能。

## 数据说明

- 密码使用 PBKDF2-SHA256（10 万次迭代）加盐哈希存储，比较时用常量时间算法；
- 登录会话有效期 **7 天**，登录成功时会顺手清理过期会话；
- 登录连续失败 5 次锁定 15 分钟，注册同一 IP 每小时最多 10 次；
- 管理员重置某人密码后，该账号其它设备上的会话会立即失效；
- 点名记录（"点名记录"列表）保存在浏览器本地，不跨设备同步；
- 姓名最多 20 字、单次导入最多 200 人、班级名最多 30 字；
- 所有用户输入的姓名/用户名在页面渲染时都走 `textContent`，不会当作 HTML 执行。
