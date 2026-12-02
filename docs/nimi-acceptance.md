# Prompt Optimizer 2.17.3 接入验收

2026-12-01，macOS arm64。验收对象为 `io.github.nimiplatform.prompt-optimizer`，Hosted Web slug 为 `prompt-optimizer`。应用保留上游 Vue 编辑器、提示词模板、历史、收藏与比较工作区。以下记录区分公开依赖的发布预检与候选平台的真实运行结果。

## 1. 已实测通过（Verified Now）

| 环境 | 精确版本 | 用途 |
| --- | --- | --- |
| 公开 npm 基线 | App Tools 0.16.0-rc.21、SDK 0.24.0-rc.14、Kit 和 macOS 原生包 0.24.0-rc.23、nimi-coding 0.7.1 | 独立副本冻结安装，Desktop、Hosted Web、Storefront 生产预检 |
| 本地多图候选 | 同版 App Tools 与 nimi-coding，SDK 0.24.0-rc.15、Kit 和 macOS 原生包 0.24.0-rc.24 | 项目保留 npm 依赖声明，以完整 tarball 和工作区 overrides 实测 |
| 工具链 | Node 24.22.3、pnpm 10.34.7、Vite 8.4.0 | 两套矩阵使用同一 Node 与 pnpm；Vite 由声明的兼容范围与冻结锁解析 |

| 业务边界 | 实际接线及约束 |
| --- | --- |
| 文本优化、评估、A/B 对比、图片与视频提示词 | `text.generate` 单轮或流式文本，按 App AIConfig 记录选择模型。工具声明上限为每轮 64 个，工具处理仍由上游应用负责。图像、视频理解还要求所选文本模型支持该输入。 |
| 图片生成与参考图 | `image.generate` 异步作业。多张本地图片按选择顺序上传为属于本 App 的 artifact，再由支持该组合的 Driver 消费。 |
| 视频 | `video.generate` 异步作业。通过作业状态跟踪生成，完成后将视频转入 App 的私有资产分区。 |
| 工作区、历史、收藏、媒体 | 复用上游存储接口。Nimi 入口将业务数据写入 Runtime 按账号及应用限定的私有存储。不同注册、安装来源和账号需要各自验收。 |
| Desktop 与 Web | Desktop 使用 `managed-web-pnpm-vite` 和独立受管窗口。Web 使用官方 Kit 会话和同源 cookie 配置。两个产物的入口都不注册上游 PWA Service Worker。上游未依赖 Vercel AI SDK，Vue 直接使用 Kit 和 SDK。 |

**脚手架与工程检查**。从 App 根目录运行项目本地 CLI。使用 `pnpm exec nimi-app create` 生成 Desktop（managed-web、studio-create 与 studio-media）和 Web（studio-create）两份参考，位于忽略入库的 `.nimi/local/ref-desktop` 和 `.nimi/local/ref-web`。分别审阅并执行 `nimi-app init --adopt` 和 `nimi-app sync` 后，生成 Desktop、Web、Storefront 三条工作流。上游桌面发布工作流保留为禁用的历史参考，避免同一个 tag 启动两套发布。项目没有自有 canonical authority。以下检查均通过。

```sh
pnpm exec nimicoding doctor
pnpm exec nimicoding sync --check
pnpm exec nimi-app check
pnpm run typecheck:nimi
pnpm exec nimi-app test
```

**生产预检**。App 根的 `.nimi/local/public-preflight/` 为公开基线的独立副本。其公开锁可用 `pnpm install --frozen-lockfile` 安装。以下命令均已执行；ZIP 的根入口、归档清单、版本化资源和校验和均已核查。Desktop 包保留上游 LICENSE 完整字节。Storefront revision 1 含英中介绍、7 份媒体和 2 张海报，包含真实桌面截图；素材检查无警告。

```sh
pnpm exec nimi-app check --production
pnpm exec nimi-app test
pnpm exec nimi-app build --target desktop-universal --production
pnpm exec nimi-app pack --target desktop-universal --production
NIMI_WEB_VERSION=2.17.3 NIMI_WEB_ARCHIVE=nimi-web-2.17.3.zip pnpm run build:web:release
pnpm exec nimi-app check --storefront --production
pnpm exec nimi-app pack --storefront --rev 1 --production --json
```

**监管 Desktop**。复用本机 local Realm 与原数据根。经确认重启源码 Runtime 后，执行 `pnpm exec nimi-app dev --shell electron`，由 Home 启动受管 Electron；后续先用 `--list-registrations` 获取当前选择器，再以 `--resume <selector>` 连接该 App 的临时 loopback CDP，保留原生窗口尺寸。在通用优化模板中输入社区图书馆春季阅读活动需求，观察到分段生成和保存的 V1。另用本机 Gemma 4 2B 与云端 Gemini 2.5 Flash-Lite 完成同题对比并看到两份不同文案。使用注册列表选择原注册后重启，草稿与同一条 V1 历史均可重新打开。

**真实双图**。在图片工作区选择 Gemini 3.1 Flash Image，分别上传两张图。提示词没有说出颜色及形状。结果面板显示 1024 × 1024 输出；实际图像左侧为红圆，右侧为蓝三角，与两张独立输入及指定顺序一致。

**真实视频与持久化**。使用 Gemini Omni 1.1 Flash 发起 3 秒、720p 的云视频任务，界面经历排队、生成中、成功。原作业“刷新”后读到已采纳的私有资产。播放器达到 readyState 4，点击播放后进度推进并正常结束。下载得到 1,499,804 字节 MP4，SHA-256 为 `5de6dc42747d44089a9916eafb74dfb32c8cab53a61e795803c8a4ea7b8bff6c`。ffprobe 实际解码 H.264、1280 × 720、72 帧、视频轨长 3.000 秒；播放器显示容器时长约 3.03 秒。退出再进入工作区、停止 App 并恢复同一注册后，双图输入、生成图以及视频均可重新打开。原生窗口的模型列表可滚到末项 o4-mini 并返回首项 gpt-4o-mini，关闭后能继续原工作。

**本地安装**。在 Home 的 Apps → Add App → Import local package 选择通过 production pack 生成的候选包。该次安装字节的 SHA-256 为 `2699a097b44f32b6c5c5ed00f885c542063b58a1823a629015bb93be669d55ce`。完成预览、安装与 Launch 后，窗口为 `nimi-app://io.github.nimiplatform.prompt-optimizer/index.html#/basic/system`。安装版从空白草稿开始，针对一项新的读书会邀请需求生成 V1，标题为“Role: 社区读书会邀请撰写者”。Home 拒绝用同版本直接覆盖。经用户授权，仅移除本轮早期测试安装；Home 提示保留项目与存档。重新从本地导入下表中的最终候选包后，Home 显示 Completed，启动进入同一 `nimi-app://` 产品入口。使用本机 Gemma 输入“给图书馆的春日阅读会取名。”，界面进入流式生成，最终显示“春日书香会”，45 tokens。最终安装版独立实测文本；图片和视频的生成与冷启动恢复实测来自受监管开发端。

**官方 Web**。实际运行 `pnpm exec nimi-app dev --platform web`，在独立 Chrome 验收配置中固定该开发证书的公钥，打开 `https://prompt-optimizer.localhost:4483`。用户在官方账号网站完成登录，来源核验结果见第 3 栏。

**最终归档**。两套矩阵均完成 3310 项 App 测试（core 1362、UI 1912、Web 36），另有 20 项按上游条件跳过。完整校验和如下。

| 归档 | SHA-256 |
| --- | --- |
| 最终本地候选 .nimiapp | `a32025954cc7d8514a27747b5cafc98e2adbf915d9a7fcc6a2f217b8d8199b06` |
| 最终本地候选 Web ZIP | `b5ab20d52778edb96495c8228bf92499825f9df8e4cae85f0fb67d1462282693` |
| 公开对照 .nimiapp | `457f8027d6e18884beb244d03b94578ff3600cf2256ab917410a36fc3704dccb` |
| 公开对照 Web ZIP | `b3d5beb05dac6ff18d9f0420cce62d477c00c7df76c634086544961be84f4fe6` |
| Storefront rev 1 清单 | `207add0b931998fc2a9370fd0991b819eae07e2a32fcf592fdc8b23ac5fcf79c` |
| Storefront rev 1 素材 ZIP | `7d4005f7111d98319141e0ade00c9bfab8b08085ea5c847d5c59092c545e014f` |

## 2. 沿用的有效证据（Reused Prior Evidence）

- 上游 `linshenkx/prompt-optimizer` 的 `develop`、Fork 的远端 `nimi` 和开始接入时的本地提交同为 `7cca05a8f90ebc4be9bba4c06cf6133bbbc8ca7a`。许可证为 AGPL-3.0-only，根 LICENSE 的 SHA-256 为 `df4a73ed8aed69f82268d976f5ee66a7fda5824bbe1e725b42e5407bc4daf7fd`，已补 `LICENSE -text`。
- 采用上游 512 × 512 PNG 图标、同包参考的双端会话接线和时镜示例的 desktop-universal 构建布局。业务生成结果取自本 App 实际运行。

## 3. 未验证或阻塞项（NOT-VERIFIED）

- **官方 Web 来源准入**。从同一 App 重新发起两次，官方页面均显示“应用来源不可用或暂时无法核实，请稍后从应用重新发起”。对应 client ID 为 `io.github.nimiplatform.prompt-optimizer.web.dev`，回调为 `https://prompt-optimizer.localhost:4483/`。公开 Registry 的完整 main 文件树没有该 App 的来源记录。主 PC 首次确认、Web 的真实 AI 生成及断连后恢复仍待对这一开发来源的独立准入。未来 hosted 域名也有自己的来源记录。
- **公开发行**。GitHub API 返回此 Fork 默认分支为 `nimi`，Immutable Releases 关闭，含继承项的规则集列表为空。已读到 `NIMI_REPOSITORY_ADMIN_TOKEN` 仓库 Secret 名称，现有证据不能证明其 Administration 权限。Desktop 的 `v*`、Web 的 `web-v*`、Storefront 的 `storefront-v*` 三类 tag 保护尚待配置。远端发布和 Registry 提交均待审阅授权。
- **可发布的多图依赖**。公开 SDK rc.14 在发送前拒绝多张受管图片。公开基线上的构建和归档已通过。当前 App 声明最低 SDK rc.15、Kit rc.24，以本机 tarball overrides 和冻结锁供审阅。该工作区直接运行 `check --production` 会被工具拒绝。正式发行需要兼容的 Runtime 和桌面载体，且下列候选包须先在公开 npm 可用，再移除 overrides、更新冻结锁并重新预检。
- 修复前另有一笔视频提交已获 provider 接受。当时 App 丢失了返回的任务标识；用户界面无法查回终态，最终产物及费用未确认。未重发这一笔。
- 此轮使用 macOS arm64。本机没有执行 Windows 原生载体验收。上游扩展、独立 MCP 服务和所有云模型组合均不计入双端验收。

## 4. Nimi 预发布缺陷与改进清单（Pre-Release Feedback）

| Owner | 发现、修复和回归 |
| --- | --- |
| Runtime、SDK、Kit | 原本的公开 App 入口只接受一个受管图片 artifact。按本次确认的扩展，把有序 artifact 列表贯穿 protobuf、SDK、桌面原生桥、Runtime 作业持久化与 Gemini Driver。Runtime 在创建作业前验证每张图片的所属账号、App、MIME、摘要及总量，恢复仍使用同一组捕获内容。单图目标和不支持的 Driver 显式拒绝多图。平台本地提交 `e08f22c8a6900cfa8cffadc2f4de487bc32c1943`。 |
| 校验及投影 | Authority 检查、编译和变更影响分析完成，38 个文件、2518 个单元、零诊断。执行 protobuf lint、breaking、生成与漂移检查、SDK 生成检查、typed-core conformance、SDK 与 Kit 套件、Rust 原生回归及 Runtime 的 capabilitydriver、nimillm、services/ai 三个 Go 包测试。新增回归覆盖有序字节、外来 artifact 拒绝、原文件删除后的恢复、篡改顺序拒绝、精确模型的数量限制及原生桥。 |
| Prompt Optimizer | 真实工作区暴露的接线问题均在原入口复验。图像适配保留上游默认输出 MIME，在需要时按实际编码转换；视频提交保存 Runtime 返回的 job ID，通过本地持久 run ID 关联后续查询，播放器保存采纳 API 返回的实际带后缀路径；同一账号、App 与文件的并发读共用在途读取，避免模板打开时耗尽 Kit 的 8 个打开资产流。回归以 80 路并发验证一次实际读取，并保留独立写事务。 |
| App Tools / pnpm | 原根 package.json 的 pnpm.overrides 会遮蔽 pnpm-workspace.yaml 的同名映射。将原有上游规则等值迁到工作区配置，冻结安装后核对磁盘包与锁文件。App Tools 能识别不一致。 |
| Kit / Vue | 实际安装未出现 React peer 告警。公开 Kit 的 React peer 为必选，react-dom 为可选；该工程的自动安装解析出 React 和 React DOM 19.3.1。Vue 使用 Kit 的框架无关会话入口。 |

App 工作树保留在独立 Fork 的 `nimi` 分支供本地审阅。Nimi 平台变更已本地提交。

本次 macOS 候选从 App 的 `.nimi/local/packages/` 通过工作区覆盖安装。下表 SHA-256 可核对完整 tarball。原生包采用 source-local-development 信任配置。

| 完整包 | SHA-256 |
| --- | --- |
| SDK 0.24.0-rc.15 | `6417618594bf09799e499ab5d5f57e09052736056d8bbfab93c49837b9b0457b` |
| Kit 0.24.0-rc.24 | `be42226f627fcab92f1abc47b4232ad13f54044533b540615331f29a18add30a` |
| Kit protected-local-darwin-arm64 0.24.0-rc.24 | `be69c7e33c5ea41012b852b5b543ea177ade28c51167dc2a9afc86f428df3496` |
