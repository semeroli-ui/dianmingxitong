# 课堂点名系统 · 部署说明

技术栈：Cloudflare Pages（静态前端 + Pages Functions API）+ D1 数据库。

## 一、创建 D1 数据库并初始化表

在 Cloudflare 控制台：**Workers & Pages → D1 → Create Database**，名称填 `dianming`。
创建后在数据库页面选择 **Console**，粘贴 `schema.sql` 的全部内容并执行。

> **存量数据库升级（重要）**：本次安全加固新增了 `login_attempts` 限流表。
> 已经在线上运行的数据库**必须**在 Console 再执行一次下面这段 SQL，否则登录/注册接口会报 500：
>
> ```sql
> CREATE TABLE IF NOT EXISTS login_attempts (
>   key TEXT PRIMARY KEY,
>   failures INTEGER NOT NULL DEFAULT 0,
>   locked_until INTEGER NOT NULL DEFAULT 0,
>   window_start INTEGER NOT NULL DEFAULT 0,
>   updated_at INTEGER NOT NULL DEFAULT (unixepoch())
> );
> ```
>
> 全部建表语句都是 `IF NOT EXISTS`，所以直接重跑整个 `schema.sql` 也安全，不会丢失已有数据。
> 执行完再部署新代码。顺序：**先建表 → 后部署**，不要反过来。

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

## 四、使用

1. 打开 Pages 分配的 `https://<项目名>.pages.dev`；
2. 注册教师账号（用户名 + 至少 6 位密码）；
3. 创建班级（可创建 6 个班），在「名单管理」为每个班导入名单（支持从 Excel 复制粘贴）；
4. 顶部下拉框切换当前班级，点名 / 分组 / 积分均只针对当前班级；
5. 换电脑登录同一账号即可看到全部班级数据。

## 五、本地开发与调试

```bash
npx wrangler d1 execute dianming --local --file=schema.sql   # 初始化本地 D1
npx wrangler pages dev .                                      # 启动本地服务
# 打开 http://localhost:8788
```

不带后端直接打开 index.html 会进入"离线演示模式"，数据仅存本机浏览器。

## 数据说明

- 密码使用 PBKDF2-SHA256（10 万次迭代）加盐哈希存储，比较时用常量时间算法；
- 登录会话有效期 **7 天**，登录成功时会顺手清理过期会话；
- 登录连续失败 5 次锁定 15 分钟，注册同一 IP 每小时最多 10 次；
- 点名记录（"点名记录"列表）保存在浏览器本地，不跨设备同步；
- 姓名最多 20 字、单次导入最多 200 人、班级名最多 30 字；
- 所有用户输入的姓名在页面渲染时都走 `textContent`，不会当作 HTML 执行。
