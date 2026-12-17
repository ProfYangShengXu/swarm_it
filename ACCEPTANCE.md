# 独立验收任务 ｜ Swarm Core 0.5.0

另查 [二级拓扑卡片](CARDS.md) 和 [语言入口](SWARMLANG.md)。任选模板修改参数，将相同表达式分别提交给 CLI 和 MCP，比对哈希、节点、输出以及事件。给根设 timeout=1500000，检查七个节点的继承、单节点覆盖和子图拒绝。旧语法必须给出迁移提示。

新增 [拓扑库](TOPOLOGIES.md) 验收。检查 operators.out 与 samples.out 的 23 个条目，独立选两个流向不同的模板，先根据公开说明预测端口、结果、路径和失败条件，再自造输入验证。用 Studio 加载 ring，改变 TTL 观察 expired。用 MCP 查询 swarm_topologies，验证 source 能直接序列化提交。另用自己的 Provider 替换一个数据流节点，核对实际派发。记录与文档不符或无法从公开接口判断之处。

请在全新目录验收本包。无需聊天记录或旧工程。你的职责是尝试推翻下面的保证、记录实际证据。不要修改源代码来获得通过，不要连接付费模型、真实支付渠道、仓库、数据库或生产环境。

## 1　准备

使用 Windows PowerShell 或普通终端，进入含 package.json 的目录。已测 Windows、Node.js 24.14.1。需要 Node 24.14+ 和 npm。依赖安装需要访问 npm 仓库或已有缓存。无须 API 密钥。Windows 执行策略限制 npm 时用 npm.cmd。SQLite 实验性提示会写入标准错误流，单独的提示不代表失败。

```sh
node --version
npm --version
npm ci --ignore-scripts --no-audit --no-fund
node accept.js --browser
```

最后一条默认用已安装的 Microsoft Edge。Chrome 用户可在 PowerShell 先运行 `$env:SWARM_BROWSER='chrome'`。没有这两种浏览器时运行 `node accept.js`，并将浏览器标记为未验。无需下载浏览器。脚本每次新建 evidence- 开头的目录，打印确切路径。失败也会尽量保留证据。

**通过判据**　命令退出码 0，summary.json 中 status 为 PASS，完整验收还需 browser 为 PASS。tests.out 应有 74 项通过、0 失败、0 跳过。脚本输出 incomplete 和 conflict 的 exit 1 为预期拒绝。其余子命令应返回 0。若脚本未完成，检查对应名称的 .out 和 .err。不能用压缩包外的旧报告替代重跑。

## 2　检查原始证据，不能只看绿灯

|证据文件|自己验证的内容|判失败的反例|
|---|---|---|
|negative.out|status 为 done，outputs.decision 为 rejected；events 含 duplicate 和 stale or unauthorized member|旧版本票计入当前候选，或技术完成强制变成同意|
|positive.out|修改一张性能票后应为 accepted|无论输入都返回 rejected|
|incomplete.out|status 为 blocked，missing 含 decision|缺票却返回通过|
|conflict.err|同一 delivery 变化载荷被拒绝，含 identity conflict|冲突静默覆盖|
|process.out|四个独立进程，check 输出 PASS 56，实际提供者 auditor|硬编码 55、合并早于两份上游提交|
|scenarios.out|C.recovered.status 为 unresolved，接手后 transferred；商户预留 300 元，核对后为 0|重启后直接认定付款成功，或未核对先释放预留|
|external-audit.json|从独立数据库只读提取，E42 一笔 300 元，orders 一行状态 paid，notifications 一条尝试两次|通知失败造成第二笔资金操作|
|bench.out|三条 JSON 记录，memory 的 snapshotWrites 为 0，sqlite 大于 0|用内存模式仍打开运行快照数据库|
|browser.out、studio.png|MCP 启动同一运行，网页可见 rejected、下载结果身份相同，暂停、恢复、取消、刷新通过|浏览器缺失时不能记作通过|

查看 scenarios.out 的 dir 字段可定位本次临时目录中的 merchant.db、channel.db、run.db。若有 SQLite 查看器，独立只读查看 channel.db 的 refunds、merchant.db 的 orders 和 notifications。不要修改运行中的数据库。以上均为模拟业务数据。测试还会在操作系统临时目录创建独立测试库，不依赖任何已有账本。

## 3　做一次验收方自选的变形实验

从以下两项至少选一项，提交修改后的输入及原始输出。只复制示例，保留原件。

**A　改变两项加数**。复制 examples/add-input.json 为 fresh.json。把 23 和 19 分别改为自己选的两个小整数，例如 71 和 -8。保持投递编号不同。

```sh
node src/cli.js run examples/add.json --input fresh.json --out fresh-result.json
```

预期 outputs.result 严格等于自己计算的和，示例为 63。再复制第一行事件，保留原投递编号并改变其值，组成合法 JSON 数组。重跑应退出 1，报告 delivery identity conflict。重跑前改用一个新的输出文件名，拒绝时不会覆盖已有文件。

**B　调换评审事件顺序**。复制 examples/votes.json，重排包含相同 delivery 的重复项和旧候选票，保持性能票为 fail。运行时应得到 rejected，仅发生一次 panel/judge 的 committed。把 H2 的 review 票改为 H1，重新关闭输入后应 blocked。成员字段是模拟席位，不能由此证明真实评审身份。

## 4　跨进程恢复与显式接管

选择未占用的数据库名。每条命令启动一个全新进程。下列示例只在当前目录写 audit.db 等验收文件。

```sh
node src/cli.js run examples/review.json --input examples/first.json --open --db audit.db --id trial --out first-result.json
node src/cli.js inspect --db audit.db --id trial --out before.json
node src/cli.js run examples/review.json --input examples/votes.json --db audit.db --id trial --resume --out final-result.json
node src/cli.js inspect --db audit.db --id trial --out after.json
```

第一份状态应为 waiting、epoch 为 1。第二次执行带入先前的 m1，预期 epoch 为 2，steps 为 6，decision 为 rejected。before.json 与首次结果相同，after.json 与最终结果相同。再次使用相同文件和 id 去掉 --resume，必须拒绝已有运行。额外尝试用 examples/add.json 接管同一 id，必须拒绝计划冲突。不要为了重复验收删除旧库，换一个新文件名即可。

## 5　四个业务场景的手工追问

可单独运行 `node lab/run.js`。给出下面问题的证据位置与解释。业务组件是测试替身，详见 COVERAGE.md。

1. A 中 H1 的 status 和 decision 为什么不同？哪些数据允许 H2 进入 5% 灰度？最终模拟回退到哪一版？
2. B 的 O7 地址建议迟到后为何没有发货？为什么重复通知去重仍不能解决并发库存争用？
3. C 两个进程退出点有什么区别？查 test/business.test.js 的 claimed 与 channel 两个测试。渠道尚无凭据时余额为何仍被冻结？核对岗确认接手是否代表已经退款？
4. D 中最新单条记录在第 58 分钟，连续证据只到第 42 分钟。为何得到 hold？目标资源更换为什么必须重新申请？

## 6　报告格式

请交回环境版本、包名及可选 SHA-256、所执行命令、summary.json、变形输入及输出、四道问题答案、失败项的标准错误和最短复现步骤。分列“已复验”“未验证”“失败”。浏览器未跑要单列。若所有本地验收都通过，可写“本地参考实现通过所列验收”。不得据此宣布生产级身份隔离、真实支付恰好一次、跨机器容灾、真实模型吞吐或 SLA 已通过。


## 7　拓扑代数独立验收

执行 node --test test/algebra.test.js。检查 normalization.out、comparison.out、algebra.out。原表达式 9 项，正规式 6 项，计划摘要一致，3 次节点激活，输出 42。

另选一个整数修改 examples/algebra-input.json 的副本，两份程序必须各自运行并输出该数的两倍。再对调 examples/algebra.json 的两个并置分支，不加接线时必须拒绝端口次序错配。最后用带可见副作用的两个分支尝试交换串接和并置顺序。即使业务输出相同，也要独立记录执行轨迹。只核对输出不能证明等价。
