# DSH 升级适配与验收

插件按“公开接口适配、运行前探测、逐版检查、真实宿主验收”维护。不能提前保证尚未发布的 DSH 一定兼容，也不根据版本号猜测新接口。

## 当前范围

- 声明范围：`0.2.1-rc.5`、`0.2.2-rc.1`，以及 `>=0.3.0-rc.5 <1.0.0`（`0.3.0-rc.5` 及以后的 0.x 版本）。宿主用 SemVer 范围和 `includePrerelease: true` 校验 `engines.dsh`，所以这条范围同时覆盖 `0.3.0-rc.5`、`0.3.0` 正式版和其后的预发布版本。
- 完整验收基线：`0.2.1-rc.5`（`1.1.x`）。`0.2.2-rc.1` 的十二条完整验收记录属于插件 `1.2.0`，原样保留在该版本的证据文件 `history` 中。
- `compatibility/policy.json` 的 `supportedRange` 是唯一范围来源：`engines.dsh` 必须与它逐字一致，`verifiedDsh` 必须与 `package.json` 的 `dsh.verifiedDsh` 一致；发布检查禁止悄悄放宽范围，并要求范围覆盖每个已验收版本、同时不放行任何未验收的既有版本。
- `compatibility/verifiedRuntimeVersions` 列出已做过真实宿主检查的确切版本；每个非基线版本都需要 `compatibility/runtime-<version>.json` 证据。
- npm 声明扫描、隔离安装校验和真实宿主检查分别记录。扫描通过不自动修改版本约束，不自动发布 npm 包，也不自动改用户 profile。

## 本次验证（2026-12-24，插件 1.3.0）

## 本次验证（2026-12-24，插件 1.4.0）

| 检查 | 结果与范围 |
| --- | --- |
| 公开声明 | `0.3.0-rc.5`、`0.4.0-alpha.1` 的十一个组件包均通过；`stateOf`、`workingDirectory.get`、`agent.model.current()`、会话创建/提示/选模型、客户端插槽均仍在声明中 |
| 发布格式 | `npm run check:release` 通过（预构建客户端、双语元数据、PNG、截图索引、目录投稿文件） |
| 发布包 | `1.4.0` 实际 tgz 隔离安装、服务端导出、预构建客户端和 73 项发布资源通过（`npm run check:package`） |
| 中断恢复自检 | `npm run check:recovery` 十组内存夹具通过：补注入、只补改名、建卷前中断、新卷消失、用户已发言、用户改名、已提交、恢复失败、正常日志顺序、正常失败清理 |
| 真实宿主装载 | `0.3.0-rc.5` 与 `0.2.2-rc.1` 隔离 home / profile 中装载成功，能力报告 `compatible: true`，路由注册，匿名请求 401、owner 请求 404/200 |
| 恢复启动钩子 | 两个宿主各投放一份 `active-transition.json` 指向不存在的来源会话：均记录 `recovery-dropped` 并删除日志，说明启动恢复在真机接线生效 |
| 未覆盖 | 无模型夹具与凭据，未复验十条用户消息分卷、模型/工作区继承、待办交接、来源导航、归档只读、真实事务中途崩溃后的接续与浏览器渲染 |

真实宿主记录见 [runtime-0.3.0-rc.5.json](../compatibility/runtime-0.3.0-rc.5.json) 与 [runtime-0.2.2-rc.1.json](../compatibility/runtime-0.2.2-rc.1.json)；两份证据的 `acceptance` 均为 `host-load`，不声称完整验收。

本轮在 `0.3.0-rc.5` 实机发现并修复一个真实不兼容：面板接口访问 `ctx.connection.admit` 时，宿主返回 `500 cannot get property "connection.authentication" without inject`。原因是 0.3 起 `Connection` 需要 `connection.authentication` 子服务声明才能读取认证面。插件改为在 `ctx.inject(['connection.authentication'], …)` 子作用域里取一次连接实例，旧宿主没有该子服务时回退 `ctx.connection`；认证面不可用时返回 503 而不是放行请求。修复前后各做一次真实宿主请求验证。

## 运行保护

服务端集中在 `src/server/compatibility.mjs` 检查会话存储、标题、创建/提示/模型选择、投影、工作区接口，以及同步读取的返回结构。关键能力不满足时，自动与手动分卷在创建会话、改名、保存重试之前停止；HTTP 建卷操作返回 `503 host-incompatible`，面板显示更新提示。

已有的交接快照与只读状态仍可读取；已注册的服务端归档写入拦截不因分卷暂停而关闭。方法存在不证明事件语义仍相同；如果升级导致插件本身无法加载，这些插件内保护也无法运行，所以仍需遵守宿主版本约束。

新版宿主优先通过 `workingDirectory.get(session)` 和活动 Agent 的 `model.current()` 读取领域状态。缺少这些可选服务时，回退到 `sessionProjections.stateOf`。后者在较新源码中已弃用并在首次读取时打印一次警告，仍纳入声明检查；将来移除时明确失败，由维护者适配，而不是静默换成空目录或默认模型。

基线 `0.2.1-rc.5` 的 Agent 声明尚无 `current()`，检查策略对此确切版本保留显式例外，运行时使用投影回退；后续版本继续检查领域服务接口。未知模型结构会暂停分卷，合法的空选择保持可用。

浏览器针对插槽、导航与输入阻塞服务做能力检查。缺少可选界面能力时记录带插件名的警告，并在可用的面板中提示；不让缺失服务直接导致 React 渲染错误。服务端诊断可通过 `ctx.sessionRollover.compatibility()` 获取；每个会话状态的 `compatibility` 还包含返回结构检查。

## 自动检查

仓库工作流 `.github/workflows/compatibility.yml` 包含：

1. Windows / Linux、Node.js 22 / 24 上运行完整回归、发布格式检查和 tgz 隔离安装校验。
2. 从官方 npm 注册表枚举基线发布时刻之后的每个 DSH 版本，包含 alpha、rc 与后续补丁；不只检查 `latest`，避免遗漏中间版本。
3. 下载各版本的十一个公开组件包，核对 SHA512 后只读扫描类型声明，检查插件使用的方法、事件名及界面插槽，并保存报告。不会执行上游安装脚本。

工作流在代码推送、PR、手动触发和每六小时的定时任务中运行；需要提交到 GitHub 默认分支并启用 Actions 才会生效。本地创建文件不等于已启用远程任务。注册表请求或归档校验失败均使任务失败，不视为兼容通过。版本数超过 200 时要求维护基线，不静默截断。

```powershell
npm test                 # 完整回归，需要仓库内 test/ 目录
npm run check:release
npm run check:package
npm run check:dsh -- all
npm run check:dsh -- 0.3.0-rc.5
node scripts/check-dsh-compatibility.mjs --list
```

需要网络与系统 `tar`；Windows 自带的 tar 可用。报告默认写入忽略提交的 `out/dsh-compatibility.json`，也可用 `DSH_COMPATIBILITY_REPORT` 指定位置。`level: public-declaration-smoke`、`runtimeVerified: false` 明确说明证据边界。声明扫描不会证明方法签名、授权、事件顺序或视觉渲染完全兼容。

`check:package` 在自有临时目录安装实际 tgz，复核导出、预构建客户端和全部发布资源，结束后清理隔离目录；包与报告保存在 `out/`。此检查也不代表真实 DSH 宿主验收。

## 每次 DSH 发布后的维护步骤

1. 查看每个新版本的声明扫描和回归结果；发现方法、事件或插槽变化时更新集中适配层，保留旧宿主路径的测试。
2. 用该版本的真实 DSH，在隔离 home / profile 和本地模型夹具中验证：插件装载、十条真实用户消息只分一次、模型与工作区继承、待办交接、来源导航、重启恢复、归档只读及恢复写入、HTTP owner 授权。不得使用生产会话验收。
3. 记录 DSH 与插件版本、平台、结果及证据位置，写进 `compatibility/runtime-<version>.json` 并填写 `acceptance`：完整验收用 `full`（`runtimeVerified: true`），只做装载与接口冒烟用 `host-load`（`runtimeVerified: false`）；两者不得互相冒充。通过后才向 `verifiedRuntimeVersions` 添加确切版本。
4. 插件版本号与 `dsh.verifiedDsh` 同步更新，构建预生成客户端、完成打包与隔离安装验证，再发布新 npm 版本。用户通过正常插件升级获得适配；不得覆盖同一 npm 版本。

宿主升级后遇到兼容提示时，应保留数据目录，使用已验收版本组合或更新插件；不要删除快照、绕过宿主版本检查或同时加载两份插件。
