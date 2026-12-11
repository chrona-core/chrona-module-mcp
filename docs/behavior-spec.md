# `mcp` 预期表现表

> **规范依据**：本文件遵循 `Chrona/docs/specs/README.md` 中的预期表现表规范。
> 只描述外部可观测行为；测试请在标题中引用 `[MCP-NNN]`。

- **模块 / 子系统**：`mcp`
- **仓库位置**：`chrona-module-mcp`
- **ID 前缀**：`MCP`
- **最近核对**：`2026-12-05`（commit: `b7c11a9`，含当前未提交源码变更）

本次静态核查源码与测试断言，未运行测试。`tested` 表示已有明确自动化断言，本次通过情况未核实。跳过的测试仅作为待补验收依据。路径相对本仓。

---

## 1. 职责范围与非目标

- **职责范围**：监听 `/api/mcp`，提供所有者 MCP JSON-RPC 工具、已登记接口查询及调用、MCP 自有会话与执行结果读取。
- **明确非目标（Out of Scope）**：内核执行、审批决定管理、Provider 实现、Web 页面渲染由各自拥有者负责。本模块没有独立 UI。

---

## 2. 核心功能预期表现表

| ID | 场景 / 前置条件 (Given) | 触发动作 (When) | 预期表现 (Then) | 异常 / 边界表现 | 验证层级与用例 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `MCP-001` | MCP 客户端访问 HTTP 入口 | 请求 `/api/mcp` | 已配置且通过鉴权时可进入 JSON-RPC 处理 | 未配置返回 503；凭据缺失或无效返回 401，均无工具调用 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP distinguishes host, MCP client and unconfigured identities before dispatch，断言 503/401、空调用记录及合法模块列表) | `tested` |
| `MCP-002` | 已鉴权 | `initialize`、`ping`、`tools/list`、`tools/call` | 初始化返回协议版本 `2025-06-18`、工具能力；ping 返回空对象；工具清单包含输入 schema，回答工具带 destructiveHint；调用返回文本内容和对应的 `structuredContent` | 非 POST 返回 405；非 JSON 返回 415；无 ID 通知返回 202；非法请求、解析失败、未知方法、参数错误分别返回相应 JSON-RPC 错误 | `Integration` `runtime.bun.test.ts`（`[MCP-002]`，通过 `test.ts` 验证真实 SDK HTTP 入口） | `tested` |
| `MCP-003` | HTTP 收到 UTF-8 数据 | `chrona_activity` 携带文本参数 | 返回内核有界审计事实，文本精确传递 | 截断 JSON 返回 HTTP 400 / -32700，不分派 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP round-trips generated UTF-8 fragments and rejects truncated JSON without dispatch，断言原文本及调用次数) | `tested` |
| `MCP-004` | 存在应用及公开合同 | `chrona_modules`、`chrona_module_tools`、`chrona_module_reference`、`chrona_system_apps` | 返回已安装应用、当前 user 合同、接口索引或精确目标文档；系统入口仅列当前有合同的内核域 | 未知目标或内核域报错；元数据不授予调用权限 | `Integration` `runtime.bun.test.ts`（`[MCP-004]`，`test.ts` 覆盖模块清单、精确 reference、内核域清单及元数据权限边界） | `tested` |
| `MCP-005` | 已安装应用 | `chrona_app` | 返回应用身份、至多 50 条匹配合同、观察到的诊断；超过 50 标 `truncated:true` | 诊断读取失败传播错误；不存在的应用报工具错误 | `Unit` / `Integration` (`runtime.bun.test.ts`: MCP app overview limits contracts and preserves discovered read failures，断言 50 条、truncated 及异常传播；MCP current source passes its real SDK HTTP harness offline in temporary data，`test.ts` 断言缺失应用 isError) | `tested` |
| `MCP-006` | 目标应用提供精确 user 工具 | `chrona_today`、`chrona_notifications`、`chrona_module_diagnostics` | 读取 Web 当日概览、Notify 近期通知、模块故障摘要或指定模块历史 | 目标不可用时返回工具错误；诊断不以连接状态证明恢复 | `Integration` `runtime.bun.test.ts`（`[MCP-006]`，`test.ts` 覆盖 Today、通知、不可用目标及诊断历史） | `tested` |
| `MCP-007` | 已发现当前精确 user 合同 | `chrona_module_call` | 合法参数原样传递；应用调用绑定已发现的应用身份及合同 | 参数无效不调用目标，错误文本中凭据脱敏 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP rejects invalid discovered arguments and redacts a routed error，断言无非法分派、合法 Unicode、身份绑定及脱敏错误) | `tested` |
| `MCP-008` | 调用涉及确认或未知结果 | `chrona_module_call` | 仅允许当前 `allow` 工具，输出由实际调用返回 | 需批准的动作被拒绝；结果未知时持原请求标识核对；缺失合同绑定报 unavailable | `Integration`（`integration/mcp-http.bun.test.ts` 的 `[MCP-008]` 验证丢回执时保持未知、以原 key、原参数和版本显式恢复、拒绝需批准或未绑定合同；`runtime.bun.test.ts` 驱动 `test.ts` 验证合同歧义及撤下） | `tested` |
| `MCP-009` | 新会话或已有活动会话 | `chrona_chat` | 返回会话、消息及执行身份；同 key 复用活动会话，不同 key 隔离上下文；已完成返回回复及状态 | 并发相同请求复用同一身份；同请求不同内容冲突 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP serializes same-key requests and exposes only the owned conversation projections，断言一次接纳、相同结果身份、冲突及隔离上下文) | `tested` |
| `MCP-010` | 接纳回复丢失 | 重启后按原请求核对 `chrona_chat` | 保持原消息及执行身份，已有接纳只产生一次效果 | 不同内容拒绝，读取历史不触发接纳 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP retries the same admission after disconnect and restart，断言相同参数、唯一接纳及持久历史) | `tested` |
| `MCP-011` | 执行仍进行中 | `chrona_chat` 等待回复 | 最多等待约 120 秒，未结束返回 `pending`；停止结果未知返回 `unknown` | 失去停止证据不开始新工作；不能用过程文字冒充完成 | `Integration` `integration/mcp-http.bun.test.ts`（`[MCP-011]`，受控子进程时钟验证 HTTP 等待时限及 pending；停止未知保持原执行，过程文本不作为回复） | `tested` |
| `MCP-012` | 存在 MCP 会话、已完成多轮 | `chrona_sessions`、`chrona_session`、`chrona_session_messages`、`chrona_session_transcript`、`chrona_runs` | 返回会话摘要、分页历史、最近轮转录及所属执行；历史每页 1–100 条，沿 nextCursor 读取更早内容 | 非本会话游标及越界 limit 返回 invalid；无历史为空列表 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP serializes same-key requests and exposes only the owned conversation projections，断言摘要、转录、执行、逐条翻页及非法游标/limit；空列表另见 rejects real fixture identities belonging to other entry directories) | `tested` |
| `MCP-013` | 活动 MCP 会话 | `chrona_session_update`、`chrona_session_new` | 可改标题或结束会话，结束后下一条按 key 创建新会话 | 无活动会话返回 `no_active_session`；活动执行尚未确定结束时不得结束会话，已结束会话拒绝继续发送 | `Integration` `integration/mcp-http.bun.test.ts`（`[MCP-013]`，重命名、按 key 结束、未知停止拒绝、无活动会话及下一轮新会话） | `tested` |
| `MCP-014` | 本会话有执行或交互 | `chrona_run_answer`、`chrona_run_cancel` | 回答用户决定或中断该执行，保留已完成的结果 | 不属于本入口的执行或交互返回 not_found，无外部调用 | `Integration` `integration/mcp-http.bun.test.ts`（`[MCP-014]`，通过实际 HTTP 入口验证回答、取消、原记录保留、未知停止及外部身份拒绝且无调用） | `tested` |
| `MCP-015` | 执行产生应用交付事实 | 读取会话历史 | 显示真实交付回执、当前核对情况，重复页只对应一份交付事实 | 未核对浏览器标记 `unknown`；不以文本声明替代回执 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP projects one delivery receipt across duplicate cursor pages，断言单一回执、两页游标、真实目标、browser unknown) | `tested` |
| `MCP-016` | 会话属于其他入口 | 通过 MCP 读取或修改会话 | 独立入口数据中的其他会话不可见 | 返回 `not_found`，无调用、列表为空 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP rejects real fixture identities belonging to other entry directories，断言各读取/写入拒绝、空列表、无调用) | `tested` |
| `MCP-017` | 读取会话的持久数据 | 查看或修改 MCP 会话 | 所有可见会话保持入口归属 | 非 MCP 记录应排除；当前有跳过的回归测试，待修复和验收 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP excludes persisted Web and QQ conversations from a mixed journal，skip) | `planned` |
| `MCP-018` | 原消息已完成，后续轮也已完成 | 查询同一原始请求 | 返回原请求对应回复 | 后续新回复不得替代旧请求的回复；当前回归用例跳过 | `Integration` (`integration/mcp-http.bun.test.ts`: MCP U/I11 HTTP replays the original reply after a later same-key turn，skip) | `planned` |
| `MCP-019` | 鉴权配置读取异常、后台会话刷新失败 | 启动或轮询 | 配置有效时提供服务；后台刷新失败保留结构化诊断原因 | 无配置记录 authentication_unconfigured；损坏配置或读取失败明确失败；轮询日志脱敏并截断 | `Unit` `authentication.bun.test.ts`（`[MCP-019]`，区分读取失败和损坏配置）；`Integration` `integration/mcp-http.bun.test.ts`（`[MCP-019]`，实际 HTTP 启动、无配置诊断、后台读取失败的结构化日志脱敏和截断，以及修复后恢复读取） | `tested` |
| `MCP-020` | 发现的输入合同包含约束 | 验证调用参数 | 合法 JSON 保持原值，支持本地引用、数组/数字/字符串边界及组合约束 | 无法解析或不支持的 schema 返回 invalid_schema；不满足约束返回 invalid，不隐式转换输入 | `Unit` (`validation.bun.test.ts`: MCP U/I11 validation preserves generated legal JSON arguments；MCP U/I11 validation rejects generated invalid arguments；MCP U/I11 validation rejects unresolvable schemas and checks exact nested values，断言原值、不合法及不支持的 schema) | `tested` |
| `MCP-021` | 诊断原因包含敏感文本 | 返回有界错误文本 | 保留可读原因并脱敏常见凭据、URL 中的身份和敏感查询值 | 长文本在脱敏后截断；已脱敏文本重复处理保持一致 | `Unit` (`redaction.bun.test.ts`: MCP U/I11 redaction removes URL identity and repeated sensitive query values；MCP U/I11 redaction removes credentials before bounding visible diagnostics；MCP U/I11 redaction is idempotent and removes generated synthetic credentials，断言脱敏、截断及幂等) | `tested` |
| `MCP-022` | MCP 存有未结束的 Run | 查进度或重启后后台核对 | 活跃时读取独立的事件游标；结束后获取一次标准转录和持久回复 | 已完成时停止 Run 轮询；游标不混用 | `Integration` [conversation-run-read.bun.test.ts](../conversation-run-read.bun.test.ts)（真实内核和离线 Provider） | `tested` |

---

## 3. 模块级不变量与状态转换

- **`MCP-090`**：已接纳的消息身份固定；结果未知保留原请求待核对，后续操作不得猜测替代。参见 `MCP-009`–`MCP-011`。
- **`MCP-091`**：交付状态由真实回执及当前观察建立；未知浏览器结果保持未知。参见 `MCP-015`。
- **关联全局不变量**：`INV-001`、`INV-002`、`INV-003`、`INV-010`、`INV-012`、`INV-022`（见主仓 `docs/specs/invariants.md`）。

---

## 5. 变更记录（仅记录行为级变更）

| 日期 | 涉及 ID | 变更说明 |
| :--- | :--- | :--- |
| `2026-12-05` | `MCP-001`–`MCP-021`、`MCP-090`–`MCP-091` | 初版建立；待补标记含跳过的回归用例，HTTP 等待和接口边界未完整覆盖。 |
