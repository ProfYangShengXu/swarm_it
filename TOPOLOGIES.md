# 拓扑选择与执行手册 · 0.5

先按数据如何到达、谁必须等待谁、何时可以发布结果来选。5 个代数算子负责组合，18 个标准模板生成普通 Actor 和 Channel。在 [选型卡](CARDS.md) 中查看可直接执行的 SwarmLang 和配套投递。

## 先查语义，再拿例子试跑

```sh
node src/cli.js topologies
node src/cli.js topologies quorum
node src/cli.js topologies mapReduce --out sample.json
node -e "const x=require('./sample.json'),fs=require('node:fs'); for(const k of ['source','events']) fs.writeFileSync(k+'.json',JSON.stringify(x[k]))"
node src/cli.js explain source.json
node src/cli.js run source.json --input events.json
node lab/catalog.js
```

最后一条实际执行 23 个默认例子，打印输入、固定结果和公开事件。CLI 可在名称后追加参数文件，如内容为 `{"width":5}` 的 params.json。详情中 effect 表示连接或执行效果，limit 给出代价与限制，source 是可编译源码，events 是示例投递。模板还返回 behavior、参数范围、实际端口、节点数、含边界的通道数及展开图。代数算子的接口取决于操作数，用 explain 看具体计划。查目录和编译均不会调用 Provider。

- **MCP** 调 `swarm_topologies({})`，再传 `{"name":"quorum","params":{"width":5,"threshold":3}}`。取返回体的 swarmlang 原文，或将 source 进行 JSON.stringify，交给 swarm_plan 或 swarm_run 的 source 字段。逐条用 swarm_send 投递 events 的 [port,value,delivery]，携带此次 run 的 id。用 swarm_control 的 close 结束输入，轮询 swarm_status 并用 swarm_result 读取 outputs 和 events。
- **Studio** 运行 `node src/cli.js studio --port 0`，在“加载拓扑示例”中选择算子，查看说明和连线，展开“输入事件 JSON”后可改值再执行。改模板宽度时同步更新投递端口。
- **SDK** 从 src/index.js 导入 catalog、describe、topology。前两者与 CLI 同名查询对应，topology(name,params) 只返回原生图。参数错误在构图阶段抛出。用 capabilities(source) 获取内置处理器，交给 Run。需要自己的行为时在展开图上替换目标 Actor 的 use，再绑定同端口契约的处理器。外部副作用和重试按 [运行契约](CONTRACT.md) 声明。

## 组合算子

|算子|实际作用|用错时会怎样|
|---|---|---|
|block(graph)|封装一次图实例，复用两次有两份状态|嵌套声明预算或并发上限会被拒绝|
|seq(a,b)|把 a 的输出逐个连接到 b 的输入，事件可边到边处理|名称、类型、顺序有一项不匹配即拒绝，不自动插入屏障|
|par(a,b)|并置子图，合并两侧接口，共享运行资源限额|同侧端口重名直接报错，并发度受槽位限制|
|id，SDK 用 identity|原端口透传，作为组合单位元|没有 Actor、队列和持久化边界|
|wire(inputs,map)|用 输出名 → 输入名 做重命名、重排、复制|不能丢弃输入、隐式转型或做归并|

```js
import {block, seq, topology, program, compile} from "./src/index.js"
const source = program(seq(
  block(topology("fanOut", {width: 3})),
  block({template: "fanIn", params: {width: 3}})
))
console.log(compile(source).routes)
```

这里 x=7 会产生三个 7，再合成 21。改为 par 会使两个子图独立取数。完整代数规则见 [ALGEBRA.md](ALGEBRA.md)。

## 固定值数据流

默认各节点对全部输入求和，单输入透传。下表沿用示例的 x=1 或 p0=1、p1=2、p2=3。所有固定输入必须到齐，关闭后仍缺必要值会 blocked。

|模板|适合的工作与连线|默认效果|主要代价|
|---|---|---|---|
|chain|逐次翻译、校对、定稿|3 级后 x=1|串行等待|
|fanOut|同一稿件分给多个独立专家|p0…p2 各为 1|每位收到全文|
|fanIn|一次汇总三份已有意见|x=6|单次合并需要容纳全部输入|
|forkJoin|同题分发，再等所有专家交卷|x=3|最慢分支影响完成时间|
|mapReduce|每个分片先处理一次，相邻两两归并|5 节点，x=6|宽度 w 需要 2w−1 次调用|
|treeReduce|已有分片仅做两两归并|2 节点，x=6|w−1 次调用，奇数尾项直通，分组影响非结合运算|
|tree|逐层向下拆分并保留叶子|2 层二叉，4 个 1|叶子数随层数指数增长|
|bipartite|三份材料独立加工，两位评审各读全部材料|两份 6|左右数量相乘条跨层边|
|layered|多轮交叉复核，下一层各读完整上一层|3 层，每个末端为 9|相邻层 w² 条边，重复证据会放大|

**接入外部 Agent**　在 params.roles 指定角色会将整个数据流切换为字符串输入输出。优先匹配展开图节点名 n0、n1 等，其次 worker 或 combine，最后 default。每项包含 skill 和 prompt。先查看 graph.actors 的编号和 config.kind，结构变化时重新核对编号。每个节点获得自己的指令和有序上游结果，分派由执行池按技能和容量决定。未配置池时为模拟。

```sh
node src/cli.js run examples/experts.json --input examples/brief.json --agents examples/local.json
```

这个可离线复验的例子用本地子进程按各自指令计算 3 和 12，合并得到字符串 15。换成业务任务时需要同时替换技能、指令和执行池。默认数值行为不具备业务判断能力。

## 事件网络

各入口 n0、n1 等接收 `{"to":"n4","ttl":2,"payload":"hello"}`。按最短路径单播，同长路径优先按邻居编号遍历。起点不消耗 TTL，每跳减一，恰好归零到达也成功。received 和 expired 事件均带实际 path。未知目标或非法 TTL 会使处理失败。没有自动广播、故障绕行、身份认证或模型会话。默认中继只搬运 JSON。

|模板|连接和取舍|从 n1 发往 n4，TTL 为 2|
|---|---|---|
|ring|单向环，连接少，最远 size−1 跳|n1 → n2 → n3 过期|
|star|叶子之间经 n0，中心易拥堵|n1 → n0 → n4|
|mesh|全互联，size×(size−1) 条内部有向边|n1 → n4|
|grid|按行编号，四邻接，限制局部通信|默认 2×3，n1 → n4|
|cluster|组内全连，组首之间互联|默认每组 3 个成员，n1 → n0 → n3 过期|

## 协调与循环

|模板|触发与可观察结果|约束|
|---|---|---|
|race|首个被 gate 处理的提案进入 result.votes，其他发 ignored|不启动或取消竞争者，外部负责提供提案|
|quorum|默认三个端口取两个不同入口的首次提案，按接收顺序给出 votes|重复、迟到均发 ignored。缺票阻塞，两个相反意见也能满足数量条件|
|roundRobin|依次把 0、1、2、3 分给 n0、n1、n2、n0，result 事件带 lane 与 data|无动态负载均衡，返回可能乱序|
|feedback|固定种子 1 启动，逐轮 +1，trace 依次为 2、3、4，最后 x=4|内置步进器仅演示有界回路。启动加轮数受 maxSteps 限制|

事件入口不提供可信身份。若要做审批，应在上游鉴权和校验意见，在下游单独实现业务决策。事件输出可在关闭前产生，有事件输入的 Run 需要关闭入口并排空工作，固定输入图可能自动完成。展开图节点数不等于模型调用数，单个事件 Actor 可多次激活。
