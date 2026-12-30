# 微信公众号管理（DSH 插件）

从 DeepSeek Harness（DSH）左侧栏管理微信公众号：素材、草稿、发布与账号状态。所有能力同时注册为 Agent 工具（`wechat_*`），面板与对话共用同一套 Host 服务。

## 功能

- **素材管理**：图片/语音/视频/缩略图等永久素材上传（含视频描述）、列表、分页、配额查询、删除（≤10MB 图片 / ≤2MB 语音，请求体上限 20MB）。
- **草稿箱**：所见即所得富文本编辑、多图文（1–8 篇，可增删排序）、正文内图片上传（`/media/uploadimg`，不占素材库配额）、封面从永久图片素材选择、原文链接 / 显示封面 / 评论开关等完整微信字段；草稿新建、编辑、删除、发布。
- **发布管理**：已发布文章列表与删除（需公众号开通「发布」权限）。
- **账号设置**：可一键从侧边栏「凭据保险箱」**加密读取** AppID/AppSecret（无需手动抄写），也可手动填写；测试连接、清除凭据。
- **Agent 工具**：17 个 `wechat_*` 工具，供智能体在对话中调用（含素材/草稿/发布配额统计与草稿正文读取）。

## 安装

在 DSH 中通过插件管理器安装本地 Bundle：

1. DSH → 插件 → 安装本地插件（Bundle）。
2. 选择本仓库目录（含 `package.json` / `index.js` / `client.js`）。
3. 安装后左侧栏出现 **微信公众号** 入口，点击打开面板。

或：

```text
install_bundle target=<本目录绝对路径>
```

## 使用前提

1. 不同公众号类型的接口权限不同：素材与草稿可先验证；发布能力默认停用，需在插件配置中明确启用。取得 access_token 只证明 AppID/AppSecret 与出口 IP 白名单可用，不代表发布权限。
2. 在「设置」页点击「从保险箱选择」加密读取 AppID / AppSecret，或手动填写。凭据由插件加密存入自身凭据库供接口与 Agent 工具使用；明文不会进入模型上下文，也不会外发到微信以外的服务。
   - 保险箱读取前提：已安装「凭据保险箱」插件（≥1.8.6），且对应凭据的「可访问插件」已勾选「微信公众号」。未安装时该入口自动隐藏，不影响手动填写。
3. 把 DSH 运行机器的出口 IP 加入公众号「IP 白名单」（`开发 → 基本配置 → IP 白名单`）。
4. 封面图必须是**永久图片素材**的 media_id：先在「素材」页上传图片，再在草稿里选用。
5. 发布接口（`freepublish`）需公众号开通群发/发布能力；未开通时仅「已发布」列表不可用，素材与草稿不受影响。

## 安全约定

- AppID / AppSecret 由插件加密存入自身凭据库（非代码配置、不随代码分发）；如需从侧边栏「凭据保险箱」读取，走一次性 ECDH + AES-GCM 加密桥，真实密钥仅存保险箱 localStorage，Host 侧只拿到脱敏元数据。首次使用需在保险箱凭据的「可访问插件」中勾选「微信公众号」授权。
- 所有写操作（删除、发布、上传）在 UI 中均需二次确认。
- Host HTTP 写接口校验同源 Origin 与 `Content-Type: application/json`，防 CSRF。
- Agent 工具的危险操作（`wechat_material_delete`、`wechat_draft_delete`、`wechat_publish`、`wechat_publish_delete`）要求显式 `confirm: true`，否则直接拒绝。
- 保险箱调用方标识（callerId）固定为 `dsh-wechat-official-account`，与已发布版本保持一致；修改它会导致用户已授权的凭据失配。`npm run check` 会校验包名一致性与该标识。

## 目录结构

```text
index.js            Host 端：微信 API 服务、HTTP 路由、Agent 工具、凭据读取
wechat-api.js       微信公众平台 API 客户端（token 缓存、multipart 上传、错误处理）
client.js           Web 端：侧栏图标 + 主面板 + 素材/草稿/发布/设置四个 Tab
cordis.patch.yml    静态 Bundle 注入声明
locale/zh.json      中文文案
locale/en.json      英文文案
icon.svg            侧栏图标
```

## 已知限制

- 草稿默认原位更新指定文章并保留 media_id；调整篇数或顺序时使用显式整份替换（新建草稿并尝试删除旧稿），media_id 会变化，旧稿清理失败会返回警告。
- 正文富文本基于 `document.execCommand`（浏览器已废弃 API，但仍被广泛支持）；粘贴的外部 HTML 会经白名单清洗（移除脚本、事件属性与危险链接），发布前仍建议用「预览」确认排版。
- 面板改动后需刷新 DSH 界面才能加载新的 client 代码。

## 开发校验

```bash
npm run check   # 发布前一致性校验（prepublishOnly 自动执行）
```

## 许可

MIT
