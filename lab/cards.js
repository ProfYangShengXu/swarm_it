import { catalog, describe } from "../src/index.js";
const groups = {
  dataflow: "固定输入 · 我要加工材料",
  network: "消息网络 · 我要决定消息怎么走",
  events: "事件协调 · 我要控制谁接单和何时发布",
};
const out = [
  "# 18 个二级拓扑怎么选",
  "二级拓扑可以看作一张已经接好线的工作图。下面每张卡的第一行都是可直接运行的 SwarmLang，第二行粘贴到 Studio 的输入事件框。默认结果只针对给出的样例。",
  "只想处理一份材料时，从 chain、fanOut、forkJoin 里选。已经有多份材料时，先看 fanIn、treeReduce、mapReduce。要让模型真正工作，参见 [绑定角色](SWARMLANG.md)。",
];
for (const [family, title] of Object.entries(groups)) {
  out.push("## " + title);
  for (const { name } of catalog().filter((i) => i.family === family)) {
    const d = describe(name);
    out.push(
      "### " + d.title + " · " + name,
      d.when,
      "**" + d.flow + "**",
      d.effect + " " + d.behavior,
      "```text\n" + d.swarmlang + "\n" + JSON.stringify(d.events) + "\n```",
      "**运行后**　" +
        d.defaultExample +
        " 图中有 " +
        d.actors +
        " 个节点，" +
        d.channels +
        " 条含边界的连线。",
      "**怎么区分**　" + d.alternative + " " + d.limit,
    );
  }
}
console.log(out.join("\n\n"));
