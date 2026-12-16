# 运行契约与扩展

## 图和端口

输入为 JSON 对象、JSON 字符串或旧版 .swarm 程序。原生格式示例见 examples/add.json、provider.json、review.json。逻辑图声明 inputs、outputs、actors、channels。名字以英文字母开头，只接受字母、数字、下划线、连字符，最长 64 个字符。in 与 out 保留给图边界，禁止 Object 原型上的成员名。子图实例只有 graph 一项，内部路径按实例名隔离。父图无法直接绑定内部端口。

端口是 value 或 event 加冒号及 number、string、boolean、object、json。object 不含数组，json 接受任意 JSON 值。通道是从 in.端口或节点.输出到节点.输入或 out.端口的有向二元组。固定值可通知事件接收者；事件要转换成固定值须经过显式收集 Actor。禁止事件直接填充固定值、必需端口悬空、多写入者、重复连线和固定输入硬环。运行时再次检查值类型。

图可设 parallel、capacity、budget、maxSteps，仅根图设置，所有子实例共享。默认每个 Run 至多 8 并发，每个接收 Actor 邮箱 128 条消息，合计最多 4096 次派发。--slots 进一步限制每个 Run。不同 Run 没有共享的全局额度调度器。maxSteps 防止纯消息无限循环。子图深度最多 16，图和节点合计最多 1024，展开后路由目的地合计最多 65536。旧语法另有自身限制。

## 执行与交付

- 纯值节点在所有必需输入到齐后激活一次。含事件端口的节点在固定输入齐备后，每次从自己的队列取一个事件运行；同一节点的激活串行。通道广播按收件人展开。单个事件通过 from 标明直接来源端口。内部消息的提交顺序取决于调度，不能用它推断业务顺序。
- send(port,value,delivery) 返回本运行受理哈希和事件序号。重复键同内容复用原凭据，不同内容拒绝。摘要基于 JSON 序列化，字段顺序变化算不同内容。入站邮箱满时整次交付拒绝，待消费后用相同身份重投。内部发送失败会使当前尝试整体退回，是否重试受 retry 和可重算声明约束，没有无限缓冲。
- 同一次提交包含消费进度、Actor 公开状态、全部输出和内部派生待办。正式单值位置按运行、实例、端口固定；后续不同值报冲突。业务修订用新调用或应用层版本。运行快照可包含前面已提交的局部结果，失败时不会把它们伪装成整图成功。
- drain() 推进到当前无法继续的状态。SDK 在新输入后再次调用 drain。closeInputs() 表示没有新外部输入。事件流未关闭、输入待补时可见 waiting。关闭后缺少必需结果为 blocked，missing 列出未交付固定输出。活动的业务请求另需应用协议记录。没有通用持久定时唤醒，长期等待由宿主负责超时升级。
- done 是图的执行结果。failed 表示失败，cancelled 表示已停止正式推进，unresolved 表示有结果需要核对。宿主核实外部接手凭据后用 handoff 移交，全部移交后 transferred。此时外部操作仍可能失败，业务核对不由内核推断。

## SDK

从 src/index.js 导入 Run、compile、compatible、SQLiteStore、Artifacts。Run 构造参数为源图、按 use 命名的提供者表和运行选项。运行选项包括 id、store、allow、takeover、slots。参考 examples/sdk.js 和 test/core.test.js。compatible 只做公开端口相等、无新增外部效果和显式预算不放宽的必要条件预检，不能证明业务、时间、数据去向等行为等价。

Actor 的 use 指向一个受信实现。普通函数视为可重复、零计费的纯计算。执行器接收 run、name、attempt、values、origins、message、state、config，第二参数为 AbortSignal。返回 JSON 对象，可含 emit（每项为输出端口与值的二元组）、state（下轮状态）、cost（本次计量）。不应依赖未提交的闭包状态来恢复。不得将有现实效果的动作注册成纯函数。

显式提供者对象需要 execute，可声明 id、capacity、features、effects、reserve、replaySafe。Actor 的 needs 必须包含在提供者 features 内。提供者的 effects 必须在节点 effects 中声明，后者还须获宿主 allow。缺能力、越界、带效果的自动重试都拒绝。timeout 以毫秒计，默认 30000，上限 3600000。根图的 timeout 字段是全体 actor 的默认值（子图不得另设），actor 自己的 timeout 优先，未写的继承根图默认。retry 是 0 至 3 次额外尝试，仅显式允许重复计算且没有声明效果的任务可用。执行者必须配合中止，运行时只保证迟到的结果不能正式提交，无法强制中止任意 JS 或远端服务。

budget 是运行内的预留控制。提供者 reserve 必须存在并覆盖用量。失败、失联或撤销按预留上界记账。若提供者违反预留，运行会拒绝其提交，但无法保证供应商真实收费。宿主必须单独查账。不要把应用层预算当作供应商硬上限。

## 外部进程与旧语言

examples/local.json 声明 process 类型、唯一 id、skills、command、args、可选 cwd、env、capacity、reserve 和 replaySafe。cwd 默认配置文件所在目录。每次调用启动进程，stdin 接收一行 JSON，stdout 只返回一个 JSON 对象，退出码 0。输入包含 run、task、role、instruction、objective、deliver、attempt、inputs。inputs 每项有 id、from、output。from 为来源端口。输出为非空字符串 output 和可选 tokens，正文上限 262144 字节。示例见 worker.js。

原生图使用 use 为 agent、config.skill 和 config.prompt，输出端口名 result，类型为字符串，见 provider.json。旧输入 examples/report.swarm 经转换后使用同一运行时，支持原有模板与 /swarm 快捷入口（未写 timeout 时默认与原生一致）。固定输入按声明顺序交付。旧语言的 retry 现在需要整池都允许安全重算。默认模拟器只演示调度。不要运行不可信池配置。

## 恢复、篡改和保管范围

SQLiteStore 将单个 Run 的状态快照与版本写进本机 SQLite，按先前版本比较更新。显式接管递增 epoch。旧实例即使继续执行，正式写入也会因旧版本被拒绝。重开时用同一源码与同一 id，不能更换计划。旧尝试和新 Provider 均允许重算、且无外部效果时才可重新派发。其他在途工作进入未决。inspect 只读查询，不运行提供者。运行摘要不包含 Provider 二进制或环境配置，宿主须自行锁定。

持久提交仅覆盖本机这一个运行快照。存储与工作状态按整份快照复制，历史及去重索引随事件量增长。适合有界本机任务；大产物宜传引用。没有跨主机复制、通用外部事务、自动清理或长时守护。Artifacts 是宿主内存授权句柄示例，撤销只能阻止后续读取。已经交出的数据不会消失。消息中的业务身份示例不提供密码学认证。
