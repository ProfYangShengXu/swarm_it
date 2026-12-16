# Swarm Core 0.3 ｜ 拓扑代数

图作者可以把已定义的图当作有类型的模块，用串接、并置、恒等和接线拼出新的结构。表达式在编译时展开，执行仍使用原有 Actor、Channel 和 Run。旧 JSON 图、旧版文本 .swarm 与 /swarm 入口仍可用。代数程序使用 JSON 或 JavaScript SDK，旧文本语法没有增加新的关键字。

## 先跑一个可验证的例子

```sh
node src/cli.js explain examples/algebra.json
node src/cli.js compare examples/algebra.json examples/normal.json
node src/cli.js run examples/algebra.json --input examples/algebra-input.json
```

示例把 21 先从 x 改名到 y，再复制到 a、b 两个端口。两条分支各执行一次 echo，汇合到 sum 得到 42。观察以下三点。

1. explain 中 before 为 9，after 为 6。trace 显示连续接线合并与恒等消去。统计单位是表达式树中的项，包含组合符和叶子。
2. 比较器返回 samePlan 为 true，两个计划摘要相同。不同计划返回 false 并列出差异字段。比较成功时 CLI 退出码均为 0，判定请读取 JSON。
3. Run 的 steps 为 3。两次 echo 仍然执行。化简没有删除 Actor，也不意味着减少了模型调用或已经取得速度提升。

## SDK 组合

下面在项目根目录的 ESM 脚本中可运行。两个恒等分支只转发值，求和是唯一的实际计算。

```js
import { readFileSync } from "node:fs"
import { block, identity, wire, seq, par, program, explain, Run, capabilities } from "./src/index.js"

const num = "value:number"
const sum = block(JSON.parse(readFileSync("examples/add.json", "utf8")))
const duplicate = wire({ x: num }, { a: "x", b: "x" })
const lanes = par(identity({ a: num }), identity({ b: num }))
const source = program(seq(duplicate, lanes, sum), { name: "Double" })
const report = explain(source)
console.log(report.trace, report.before, report.after)
const r = new Run(source, capabilities(source))
r.send("x", 21, "request-1")
r.closeInputs()
console.log((await r.drain()).outputs)
```

SDK 构造器返回普通 JSON。program 在根对象的 algebra 字段保存表达式。可以用 JSON.stringify 直接交给 MCP 的 swarm_plan、swarm_run，或粘贴到 Studio。swarm_plan 传 explain 为 true 可请求正规化结果；传 compareTo 为第二份源码字符串可比较两个执行计划，比较优先。

|构造器|表达式 JSON 字段|接口规则|
|---|---|---|
|block(g)|op 为 block，graph 为原生图|把 g 的公开端口引入表达式，内部端口仍私有。每次出现建立独立实例|
|seq(a,b,...)|op 为 seq，parts 为有序数组|前项输出与后项输入的名称、顺序、种类、类型必须完全一致。按端口连接，不增加全局完成屏障|
|par(a,b,...)|op 为 par，parts 为有序数组|各分支的输入名互斥、输出名互斥，保留从左到右的接口顺序。实际并发由就绪条件和资源决定|
|identity(ports)|op 为 id，ports 为端口表|原样传递，不创建 Actor、队列、状态或独立交付确认|
|wire(inputs,map)|op 为 wire，inputs 为端口表，map 为输出名到输入名的映射|显式改名、交换、扇出。同一输入可映射多次。每个输入必须被使用，类型原样保留|
|program(term,options)|algebra 加根参数|只允许 name、parallel、budget、capacity、maxSteps。资源上限由整张图共享|

顺序按 JavaScript 读到的端口名称枚举顺序定义。不要让中间工具自动排序端口表。相同名字顺序不同也需显式 wire 重排。例如 wire({a:t,b:t},{b:"b",a:"a"}) 保持各自的值，只重排输出接口。wire({a:t,b:t},{a:"b",b:"a"}) 则交换两个值。分支有重名时，先用两端的接线为模块输入输出分别引入唯一名称。空组合没有可推断的接口，使用显式 identity({})。

## 允许的代数律

记 A ; B 为先连接 A 再连接 B，A ⊗ B 为有序并置，I(X) 为接口 X 的恒等接线，∅ 为空接口。仅对通过检查的有类型表达式应用。

|规律|允许的改写|依据|
|---|---|---|
|串接结合律|(A ; B) ; C 与 A ; (B ; C) 都展开成 A ; B ; C|叶子顺序、命名和端口连接保持不变|
|并置结合律|(A ⊗ B) ⊗ C 与 A ⊗ (B ⊗ C) 都展开成 A ⊗ B ⊗ C|没有交换任何分支|
|串接单位律|I(X) ; A ; I(Y) 化为 A，其中 A 从 X 到 Y|只有纯接线可以消去|
|并置单位律|A ⊗ I(∅) 化为 A，左侧同理|空接口没有 Actor 和外部行为|
|连续接线|按输出逐项回溯来源，两个相反的置换可合成恒等|保留端口类型、次序和扇出目标数|
|并列接线|不相交的两份接线合成有序映射|保持接口顺序，不合并重复的执行者|

先检查原表达式的接口与作用域，再对组合树做正规化。每一次图叶子出现按从左到右编号 g0、g1 等，接线和括号不占编号。普通 Core 图仍按原路径命名。表达式最多 2048 项，深度从 0 到 64，展开后仍受原生图和路由上限限制。

原始表达式和正规式分别生成原生图并编译，计划哈希不一致则拒绝。哈希包括名称、节点顺序和配置、通道目的地顺序、效果声明及资源参数。它没有覆盖 Provider 二进制、外部环境或运行时输入。samePlan 只说明这两份计划的序列化摘要一致。false 表示出现结构差异，不能推出业务上必然不同。compatible 仍仅检查替换的部分必要条件，不能替代 compare。

## 一条故意不成立的等式

把 (A ⊗ B) ; (C ⊗ D) 改为 (A ; C) ⊗ (B ; D) 看起来只是换括号。实际叶子顺序从 A B C D 变成 A C B D。Actor 可读自己的实例名，任务还可能受限于同一个执行槽。test/algebra.test.js 在单槽、两个输入分别为 1 和 2 时观察到两张图最终输出相同，写入轨迹分别为 [1,2,1,2] 和 [1,1,2,2]。因此不自动使用交换律或上述互换律。

编译器也不合并相同 Agent、不删除看似无用的节点、不重排事件、不中和审批或失败、不把回路化为有限串接。反馈、持续服务和业务汇合仍在 block 中用普通图表达。当前正规化属于保守的结构优化。它依赖同一底层编译器的双路径比对，未建立任意程序的等价证明。
