# Swarm Core

用带类型的端口把多个 Actor 连成协作图，在单机上运行、观察和恢复任务。

![Node.js 24.14+](https://img.shields.io/badge/Node.js-24.14%2B-43853d)
[![version 0.5.0](https://img.shields.io/badge/version-0.5.0-2563eb)](package.json)
[![tests 74 passing](https://img.shields.io/badge/tests-74%20passing-16803c)](ACCEPTANCE.md)
[![license MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

## 目录

[亮点](#亮点) · [快速开始](#快速开始) · [核心概念](#核心概念) · [三个例子](#三个例子) · [MCP 工具](#mcp-工具) · [文档导航](#文档导航) · [明确边界](#明确边界) · [许可证](#许可证)

## 亮点

- **从协作方式选模板。** 用 5 个代数算子组合 18 个拓扑模板，CLI 和 MCP 共用 SwarmLang 表达式。
- **运行前检查连线。** 编译时检查端口类型、必需输入、多写入者和固定输入循环，运行时再次检查交付的值。
- **分开看执行状态和业务结果。** 在 Studio 观察节点处理过程，从公开输出读取裁决，从审计事件追查哪些票被排除。
- **进程中断后可以接管。** CLI 和 SDK 可用 SQLite 保存快照，结果不明的外部操作可移交给业务方核对。

## 快速开始

需要 **Node.js 24.14+** 和 **npm**。在包含 [package.json](package.json) 的仓库根目录运行以下命令。安装依赖需要访问 npm 仓库或已有缓存。示例无需 API 密钥，也不会调用外部模型。

### 1. 安装依赖并验收

```sh
npm ci --ignore-scripts --no-audit --no-fund
node accept.js
```

看到 `Core acceptance: PASS` 即表示核心验收通过。脚本将证据写入新建的 `evidence-*` 目录，默认跳过浏览器。已安装 Edge 时可运行 `node accept.js --browser`，单独跑测试可用 `node --test test/*.test.js`。

> [!TIP]
> Windows 执行策略限制 npm 时可用 `npm.cmd`。CLI、Studio 和 SDK 使用 Node 内置能力，MCP 和自动验收需要安装锁定依赖。持久化使用 `node:sqlite`，Node 24 可能输出实验性 API 提示。

### 2. 运行一次评审

```sh
node src/cli.js run examples/review.json --input examples/votes.json
```

**为什么运行完成了，评审却没通过？** 在输出中找这三个字段。

| 字段 | 示例结果 | 含义 |
| --- | --- | --- |
| `status` | `done` | 图已执行完成 |
| `outputs.decision` | `rejected` | 性能评审投了 `fail`，业务未通过 |
| `events` | `duplicate`、`stale or unauthorized member` | 审计事件记录了重复投票和旧版本票 |

### 3. 在 Studio 中观察执行

```sh
node src/cli.js studio --port 0
```

端口由系统分配。打开终端打印的本机地址，点击 **评审示例 → 执行**，观察收集和裁决两个节点。切换到 **协作示例** 可以观察模拟模型的处理过程。

## 核心概念

下图对应 [review.json](examples/review.json)。沿实线看三张有效票如何产生一次裁决，沿虚线看审计事件如何单独送出。

```mermaid
flowchart LR
    subgraph panel["panel 子图"]
        J["join · 收集有效票"] -->|ready → rows| D["judge · 裁决"]
    end
    V["vote · 投票事件"] -->|ballot| J
    D -->|result| R["decision · 固定值"]
    J -. notice .-> A["audit · 审计事件"]
```

| 概念 | 在评审中如何工作 |
| --- | --- |
| 图与通道 | 图声明 `inputs`、`outputs`、`actors` 和 `channels`。每条通道连接一个来源端口和一个目的端口。 |
| 端口 | `event:object` 可逐次接收投票，`value:string` 固定一次裁决。从事件得到固定值需要显式收集。 |
| 子图 | 父图只连接 `panel` 的公开端口。内部节点按实例路径隔离，如 `panel/join` 和 `panel/judge`。 |
| 原子提交 | 一次 Actor 提交同时记录消费进度、公开状态、全部输出和内部派生待办。后续节点失败时，先前提交的局部结果仍可保留。 |

### SwarmLang 与拓扑选择

用 SwarmLang 把同一份输入分给三路，等结果全部到齐后合并，只需一条表达式。

```text
seq(fanOut(width=3), fanIn(width=3))
```

[完整示例](examples/panel.swarm) 还为三位评审和一位主编指定了角色与提示词。以下命令分别列出全部 **23 项**，以及环形网络的使用条件、示例和实际连线。

```sh
node src/cli.js topologies
node src/cli.js topologies ring
```

| 分类 | 算子或模板 |
| --- | --- |
| 代数算子（5） | `block` 封装、`seq` 串接、`par` 并置、`id` 透传、`wire` 改名、重排或复制端口 |
| 数据流模板（9） | `chain`、`fanOut`、`fanIn`、`forkJoin`、`mapReduce`、`treeReduce`、`tree`、`bipartite`、`layered` |
| 网络模板（5） | `ring`、`star`、`mesh`、`grid`、`cluster` |
| 事件模板（4） | `race`、`quorum`、`roundRobin`、`feedback` |

选型时先看完成条件。例如，必须等所有分支返回时用 `fanIn`，只需收齐指定数量的不同入口提案时用 `quorum`。更多对照见 [拓扑选择卡片](CARDS.md)。

## 三个例子

### 订单先到，费率后到

运行 [SDK 示例](examples/sdk.js) 的命令是 `node examples/sdk.js`。订单到达时缺少费率，先输出 `waiting`。补齐费率后，重复交付的订单 A 只计算一次，最终输出 `done [30,60]`。

### 同一张票重试，还是同一个人重复投票？

对照 [投票输入](examples/votes.json) 和 [评审图](examples/review.json)。前两条输入复用交付键 `m1`，内核复用受理凭据。第三条换成 `m2`，收集器识别出同一成员再次投票，发出 `duplicate`。

### 退款进程中断后由谁核对？

[退款子进程](lab/refund-worker.js) 在指定断点主动退出。下一进程接管并移交未决操作，商户再独立查询模拟渠道。按 [独立验收任务](ACCEPTANCE.md) 检查故障注入证据和业务结果。

## MCP 工具

在 MCP 客户端中选择 stdio，命令填 `node`，依次传入 [src/cli.js](src/cli.js) 的绝对路径和 `mcp`。可追加 `--agents` 和受信任的执行池配置绝对路径。未配置外部池时，`agent` 角色默认使用 DEMO。

| 工具 | 参数 | 用途 |
| --- | --- | --- |
| `swarm_topologies` | 可选 `name`、`params`，或单独传 `guide=true` | 列出目录、查看指定拓扑的示例与连线，或查询语法 |
| `swarm_plan` | `source`，可选 `explain`、`compareTo` | 编译计划、解释正规化或比较计划 |
| `swarm_run` | `source`，可选 `id` | 启动内存运行，返回运行标识和 Studio 链接 |
| `swarm_send` | `id`、`port`、`value`、`delivery` | 投递输入。重试时复用同一交付键和相同载荷 |
| `swarm_control` | `id`、`action` | `pause` 暂停新派发、`resume` 恢复、`close` 关闭输入、`cancel` 撤销未完成提交资格 |
| `swarm_status` | `id`，可选 `after` | 查看状态、未决项和分页运行日志 |
| `swarm_result` | `id` | 读取状态、公开输出、公开事件和未决项 |

`source` 是 SwarmLang 表达式或图、模板、代数 JSON 的**字符串**。规划和运行时可传入相同文本。同一进程内，重复使用相同 `id` 和计划摘要会复用运行，摘要不同则冲突。

另有提示模板 `swarm`，接收 `goal`，展示方式由客户端决定。

## 文档导航

| 想解决的问题 | 从这里开始 |
| --- | --- |
| 该选哪个模板？ | [18 个拓扑选择卡片](CARDS.md) |
| 如何写表达式、迁移旧语法？ | [SwarmLang 与 MCP 共用语法](SWARMLANG.md) |
| 模板怎样连线、执行，有哪些限制？ | [拓扑选择与执行手册](TOPOLOGIES.md) |
| 怎样组合子图、理解正规化？ | [拓扑代数](ALGEBRA.md) |
| 如何接入 SDK、扩展执行器或恢复运行？ | [运行契约与扩展](CONTRACT.md) |
| 哪些能力有证据，哪些尚未覆盖？ | [证据矩阵](COVERAGE.md) |
| 如何复验测试、浏览器交互和故障场景？ | [独立验收任务](ACCEPTANCE.md) |

<details>
<summary>按源码入口查找实现</summary>

- [graph.js](src/graph.js) 负责类型、端口、子图展开、依赖检查与替换预检。
- [run.js](src/run.js) 管理任务尝试、提交、取消、暂停、接管与移交。[store.js](src/store.js) 管理 SQLite 快照和版本比较写入。
- [library.js](src/library.js) 与 [resources.js](src/resources.js) 提供收集、决策和资源访问示例。
- [language.js](src/language.js) 与 [providers.js](src/providers.js) 处理表达式及模型、进程适配。
- [mcp.js](src/mcp.js)、[studio.js](src/studio.js) 和 [studio.html](src/studio.html) 提供 MCP 服务、本机运行视图与导出。
- [lab](lab)、[test](test) 和 [accept.js](accept.js) 包含业务替身、故障注入、测试和验收入口。

</details>

## 明确边界

- **部署范围**仅限受信任的本机单用户。Studio 只监听回环地址，本机程序可能发起任务，请勿转发端口。本项目不提供生产权限系统、远程分布式调度、跨机故障恢复或通用模型会话迁移。
- **运行寿命**取决于入口。MCP 和 Studio 的运行保存在进程内，服务关闭后链接失效。跨进程恢复需通过 CLI 或 SDK 使用 `SQLiteStore`。
- **外部操作**需要业务方核对。内核的原子提交无法保证外部退款成功。遇到 `unresolved` 时应核实未决项，移交完成也不能据此推断业务成功。
- **执行权限与数据**由使用者管理。外部执行器以当前用户权限运行，只配置可信程序、端点和能力声明。不要把密钥放入图或导出物，妥善保护含输入、工作状态和产物的记录。
- **模型接入**可参考 [examples/openai.json](examples/openai.json)。该文本适配配置可能产生费用，本地验收未验证真实云端推理。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。
