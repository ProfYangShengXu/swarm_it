# SwarmLang 0.5 · 写一份图，在各入口运行

先读 [18 个二级拓扑的选型卡](CARDS.md)。二级拓扑是预先接好线的一组节点。选它时先回答三个问题。

1. **输入有几份**？同一份分给三人叫 fanOut。三份不同的原稿分别加工再合并叫 mapReduce。连续三张工单每人一张叫 roundRobin。
2. **谁要读谁的结果**？下一位只读上一位用 chain。每位评审都读全部作者用 bipartite。只负责跨节点传递消息才需要 ring、mesh 等网络。
3. **什么时候可以交卷**？只取首份用 race，凑够不同入口的 k 份用 quorum，全员交齐后一次合并用 fanIn。quorum 收到两份相反意见也会完成，业务裁决要自己写。

## 第一个程序

```text
seq(fanOut(width=3), fanIn(width=3))
```

先把这行粘贴到 Studio 的源码框，在输入事件框写 `[["x",7,"job-1"]]`。编译会看到三个处理节点和一个合并节点，执行得到 x=21。默认行为是对数值求和，所以每个只收到 7 的节点都原样交出 7。将同一份数据复制三次再做加法会重复计数。若三笔订单金额各为 7，改用 `fanIn(width=3)` 并分别向 p0、p1、p2 投递三笔订单。

要让三个角色分别检查需求、维护成本和测试覆盖，请打开 [panel.swarm](examples/panel.swarm)。它和上例的连接方式一致，增加 roles 后输入输出均为字符串。角色名称是执行池技能，n0 等编号只在对应模板内生效。调用者把真实方案放进 x，主编接收的三份意见按端口顺序排列。未绑定外部执行池时只产生模拟结果。

```sh
node src/cli.js language
node src/cli.js topologies forkJoin
node src/cli.js explain examples/panel.swarm
node src/cli.js run examples/panel.swarm --input examples/brief.json
node src/cli.js run examples/report.swarm --agents examples/local.json
```

最后一个例子会启动四次本地进程，得到 PASS 55。模型池的选择、授权与凭据由宿主负责。

## 语言速查

|要做的事|写法|规则|
|---|---|---|
|使用模板| `mapReduce(width=5)` |参数写作 名称=JSON 值。默认值见查询结果 parameters|
|连接| `seq(fanOut(),fanIn())` |内部模板自动封装为 block，同名同类型同顺序连线|
|并置| `par(id({"a":"value:number"}),id({"b":"value:number"}))` |两侧分别不能重名|
|透传| `id({"x":"value:number"})` |保留接口，不调用节点|
|改名或复制| `wire({"x":"value:number"},{"a":"x","b":"x"})` |第二个对象从输出名指向输入名|
|显式实例| `block(chain(depth=2))` |为模板或原生图分配独立实例路径|
|完整原生图| `graph({"actors":{},"inputs":{"x":"value:number"},"outputs":{"x":"value:number"},"channels":[["in.x","out.x"]]})` |可以组合任意合法原生图，保留 effects、needs、retry 等设置|
|根级运行选项| `with({"timeout":1500000,"parallel":2},seq(chain(depth=3),chain(depth=4)))` |只允许根使用，支持 name、parallel、budget、capacity、maxSteps、timeout|

一个文件是一条表达式，可跨行。JSON 内部遵循 JSON 语法，外层可用 # 写行注释。没有动态求值。SwarmLang 表达式长至 64000 个字符，MCP 的 source 字符串也受此限制。根 timeout 为一次 Actor 尝试的默认时限，整数 1 至 3600000 毫秒，默认 30000。Actor 自己的设置优先。超时不会自动终止远程服务或孙进程。

## 给 MCP 调用者

1. 调 swarm_topologies，参数为 `{}`。结合 when、flow、alternative 理解任务和邻近选项。传 `{"guide":true}` 读取语法。
2. 用 `{"name":"quorum","params":{"width":5,"threshold":3}}` 查询具体签名与成本。swarmlang 为 `quorum(width=5, threshold=3)`，source 为等价 JSON 对象。自定义参数时以实际展开图、输入和输出为准。示例的 events 只用于演练。
3. 把 swarmlang 字符串直接赋给 swarm_plan 的 source。需要查重写时传 explain=true。要比对 JSON 路径，传 compareTo=JSON.stringify(item.source)，检查 samePlan。不要把 swarmlang 再编码成带引号的字符串。
4. 将同一字符串交给 swarm_run。用返回的 id 调 swarm_send，分别向 n0、n1、n2 提交三个不同 delivery 的提案。按同一 delivery 重试要求载荷一致。读取 swarm_result 可见 result.votes。若继续向 n3 交第四份，会看到 ignored。
5. 调 swarm_control 关闭入口，轮询 swarm_status，再读 swarm_result。固定输入图可能提前完成，重复 close 安全。程序只定义结构与运行选项。送入数据、暂停、取消和查询是宿主操作。CLI 的 SQLite 跨进程恢复仍由 CLI 或 SDK 提供。

SDK 直接调用 compile(text)、explain(text)、compare(text, doc) 和 new Run(text, capabilities(text))。parseSwarm 负责解析表达式，合法性由 compile 校验。formatSwarm 将有效 JSON 图、模板或代数程序转为表达式。归一化会保留运行计划，源码格式和注释不保证保留。

## 从 0.4 迁移

- 移除了自动猜图、旧的 swarm Name 声明、task/after 行语法、/swarm 文本命令和 SDK lower。MCP 的 swarm 提示模板仍接收 goal，引导调用者查目录、选图和验证。
- 原生图 JSON、模板 JSON、代数 JSON 和 SDK 构造器可继续使用。旧程序中逐节点的 task、skill 和依赖可改成 graph 中的 actors、config.skill、config.prompt 和 channels，完整迁移例子见 report.swarm。旧 tokens 对应根 budget。重试与权限应在具体 Actor 上声明。
- 原 pipeline 可用 chain 表达串接，parallel 要先确定是同题分发还是独立并置。辩论、批评、锦标赛等需要按实际循环、淘汰和裁决规则建图，不提供自动替代映射。
- 从未包含超时继承补丁的旧发行包升级时，计划中的有效 timeout 可能改变摘要。先在原版本完成未决运行，再建立新运行。不要绕过计划校验。
