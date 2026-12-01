# 课堂点名系统 · 部署说明

技术栈：Cloudflare Pages（静态前端 + Pages Functions API）+ D1 数据库。

## 一、创建 D1 数据库并初始化表

在 Cloudflare 控制台：**Workers & Pages → D1 → Create Database**，名称填 `dianming`。
创建后在数据库页面选择 **Console**，粘贴 `schema.sql` 的全部内容并执行。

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

- 密码使用 PBKDF2-SHA256（10 万次迭代）加盐哈希存储；
- 登录会话有效期 30 天；
- 点名记录（"点名记录"列表）保存在浏览器本地，不跨设备同步。
