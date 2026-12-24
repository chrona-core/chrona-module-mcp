# mcp 源码与检查

本仓库维护应用源码及应用私有测试。Chrona 主仓只提供通用 kernel、宿主、CLI、SDK 与合同；不再保存应用源码、应用共享业务包或固定应用副本。应用间组合测试放在拥有者的 `integration/`，使用同级 `chrona-module-*` checkout；通用 kernel/宿主测试依赖使用同级 `Chrona/` checkout。这些路径用于开发组合，不是自动安装或运行应用的入口。

`agent-conversations.ts`、`delivery.ts` 及会话/交付测试属于本应用私有源码，可按本应用需求修改；`applicationCall` 与 `readItems` 由宿主 `chrona` SDK 提供。

构建离线运行包以供测试。客户端令牌由内核密钥 `mcp_client` 的 `apiKey` 提供，宿主须授权当前版本读取。每个 HTTP 请求在处理 JSON-RPC 前重新核验，密钥不可用返回 503，客户端凭据不匹配返回 401。测试只使用内存中的合成值。

```sh
chrona package prepare . --cache ../build-cache
chrona package build . ../release/mcp --cache ../build-cache
```
