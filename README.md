# Swarm Core 0.5.0 ｜ 单机参考实现

先看 [18 个二级拓扑怎么选](CARDS.md) 和 [SwarmLang 与 MCP 共用语法](SWARMLANG.md)。旧文本迁移见语法文档末尾。

再看 [拓扑选择与执行手册](TOPOLOGIES.md)。运行 `node src/cli.js topologies` 查询 5 个代数算子和 18 个标准模板。运行 `node src/cli.js topologies ring` 查看说明、限制、示例与实际连线。MCP 提供 swarm_topologies，Studio 提供拓扑示例菜单。组合与正规化见 [拓扑代数](ALGEBRA.md)。

从 [独立验收任务](ACCEPTANCE.md) 开始。无需了解原始聊天。开发接入见 [运行契约](CONTRACT.md)，设计对照与未覆盖项见 [证据矩阵](COVERAGE.md)。

## 快速运行

在 package.json 所在目录使用 Node.js 24.14 或更新的兼容版本。Windows 若 npm 脚本受限，使用 npm.cmd。以下命令不会调用外部模型。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node accept.js
node src/cli.js run examples/review.json --input examples/votes.json
node src/cli.js studio --port 0
```

用浏览器打开终端显示的本机地址，点“评审示例”再点“执行”。两个节点显示实际评审处理，预期公开结果为 rejected。点“协作示例”可观察较慢的模拟模型。CLI、Studio、SDK 使用 Node 内置能力。MCP 和自动验收需安装锁定依赖。内存计算不打开数据库，持久运行使用 node:sqlite，Node 24 可能在 stderr 提示实验性 API。

## 最值得先读的三个例子

- **examples/sdk.js** 同一个 Actor 先收到订单事件，等待固定费率，去重后再计算。输出 waiting 和 done [30,60]。
- **examples/review.json** 一个子图内的收集器接收事件，固定条件满足后向裁决节点提交一次值。公开事件和业务结论分开交付。
- **lab/refund-worker.js** 子进程在两个断点之一主动退出。下一进程接管，未决外部操作先移交，商户再独立查模拟渠道核对。

## 入口

|文件|用途|
|---|---|
|src/graph.js|类型、端口、子图展开、依赖检查、替换预检|
|src/run.js|Run、任务尝试、原子提交、取消、暂停、接管与责任移交|
|src/store.js|SQLite 快照、版本比较写入、只读检查|
|src/library.js、resources.js|收集与决策、进程适配、独立席位示例、可撤销内存读取句柄|
|src/language.js、providers.js|SwarmLang 表达式和模型、进程 Provider 适配|
|src/mcp.js、studio.js、studio.html|stdio MCP、本机运行视图、导出|
|lab、test、accept.js|业务替身、故障注入、微基准和外部验收入口|

## MCP

配置 stdio 命令 node，参数使用本包中 src/cli.js 的绝对路径和 mcp。可追加 --agents 和受信任的执行池配置绝对路径。不要把密钥放进图或导出物。

1. swarm_plan 接收 source 字符串，内容为SwarmLang 表达式或图、模板、代数 JSON。可先用 swarm_topologies 查询算子再提交 source。
2. swarm_run 接收 source 和可选 id，返回运行身份和本地 Studio 链接。相同 id 与计划摘要复用当前进程内运行，异图冲突。没有指定外部池时，agent 角色默认 DEMO。
3. swarm_send 传 id、port、value、delivery。重试须复用同一 delivery 和相同载荷。
4. swarm_control 传 id 与 action。pause 暂停新派发，resume 恢复，close 关闭输入，cancel 撤销未完成提交资格。
5. swarm_status 传 id 和可选 after 事件序号。swarm_result 查看公开输出、事件和未决项。实际结果是否被业务接受请读输出字段。
6. swarm 提示模板接收 goal。客户端如何展示由宿主决定。

MCP 和 Studio 使用进程内运行，关闭服务后相应链接失效。需要跨进程恢复时使用 CLI 或 SDK 的 SQLiteStore。仅限受信本机单用户；Studio 仅监听回环地址。访问本机服务的程序可能发起任务，不要转发端口。运行记录及导出含输入、工作状态和产物，按业务敏感程度保护。

## 明确边界

这是可复验的本地内核。没有生产权限系统、远程分布式调度、跨机故障恢复或通用模型会话迁移。外部执行器以当前用户权限运行。配置执行池意味着信任其程序、端点和能力声明。examples/openai.json 是可选的付费文本适配配置，本次验收不需要它，未验证真实云端推理。

## 许可证

MIT，见 [LICENSE](LICENSE)。
