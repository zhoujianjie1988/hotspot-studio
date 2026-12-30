import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { HotspotError } from "../errors.js";
import {
  DEFAULT_OUTPUT_STYLE,
  OutputDensitySchema,
  OutputToneSchema,
  type OutputDensity,
  type OutputTone,
  type TemplateId,
} from "../types.js";

export interface EditorialGuidelines {
  version: string;
  core_principles: string[];
  summary_3lines_rules: string[];
  body_format_rules: string[];
  forbidden_patterns: string[];
  source_health_policy: string;
}

export const EDITORIAL_GUIDELINES: EditorialGuidelines = {
  version: "v2-human-first",
  core_principles: [
    "面向对象是时间紧迫的决策者与读者，而不是系统日志或数据库。",
    "人话优先、结论先行：先说发生了什么、再说为什么重要或影响谁，少用「边际扰动」「跨源共振」「原生搜索降级」等生硬术语。",
    "一卡一事：每条热点只讲 1 个明确事件；不要把美股、A股、关税、房价等不相关话题硬揉在同一条里。",
  ],
  summary_3lines_rules: [
    "必须给 3 条简短结论，每条严格 1 句话（建议 25–45 字，系统硬上限 90 字），禁止写成长段落或用多个分号串联一堆事件。",
    "推荐格式：`主题词：一句话核心结论`（例如：`国补调整：2027 年手机、家电、燃油车退出国补，新能源车与清洁机器人入围。`）。",
    "严禁在 3 行核心速览中写「源健康披露」、失败信源、采集条数或任何爬虫/Skill 技术名称（如 builtin-rss-hotlist、last30days-cn、horizon-radar）。",
  ],
  body_format_rules: [
    "按中文分析方向分节（如 `## 股市热点`、`## 科技与 AI`），不要在标题后附加 `（stock-market@v1）` 等内部代号。",
    "每条重点热点用 `### 1. 大白话结论标题` 独立展开（每方向精选 3–5 条最值得看的事件，其余次要快讯可收在文末 `## 其他快讯` 各用 1 句带过）。",
    "不要在标题里用 `|` 硬拼 `| 跨源共振 7+ | 🆕新冒头`，若需说明热度直接自然融入正文或用极简中文短语（如「多平台热议」）。",
    "每条重点热点固定采用清晰的三段结构：\n  - **发生了什么**：2–3 句大白话事实与关键数字。\n  - **有什么影响**：1–2 句直说利好谁、利空谁或值得关注什么。\n  - **参考来源**：统一收在条目最后一行，精选 2–4 个权威/一手链接，用 `[平台名](url)` 并以 ` · ` 分隔；严禁在正文句子中间挨个点名平台报菜名。",
  ],
  forbidden_patterns: [
    "严禁在标题、3 行速览或正文 Markdown 中出现 `sig_xxxxxxxxxxxx` 信号 ID（所有引用 ID 只需放进 `cited_signal_ids` 参数供系统核验，工作台底部证据区会自动展示）。",
    "严禁出现内部方向代号（如 `stock-market@v1`、`ai-tech@v2`）。",
    "严禁出现英文内部状态标签（如 `(steady)`、`(new)`、`(rising)`、`(cooling)`），请用中文自然表达或省略。",
    "严禁在速览或正文开头堆砌采集器报错日志与技术插件名（如 `horizon-radar(error)`、`builtin-rss-hotlist`、`last30days-cn`）。",
  ],
  source_health_policy:
    "信源采集覆盖率与异常详情已由工作台顶部状态条自动展示，无需写入「3 行核心速览」；仅当缺失关键信源且明显影响判断时，在文末「数据说明」用 1 句大白话轻描淡写说明即可。",
};

export interface ReportTemplateSpec {
  id: TemplateId;
  name: string;
  description: string;
  tone: OutputTone;
  density: OutputDensity;
  required_blocks: string[];
  sections: string[];
  guidance: string;
  markdown_skeleton: string;
  is_builtin?: boolean;
  created_at?: string;
  updated_at?: string;
}

export const BUILTIN_TEMPLATES: Record<TemplateId, ReportTemplateSpec> = {
  brief_3min: {
    id: "brief_3min",
    name: "3 分钟速览早报",
    description: "结论先行、一卡一事、大白话呈现，适合每日早/晚报与飞书卡片推送。",
    tone: "plain",
    density: "standard",
    required_blocks: ["发生了什么", "有什么影响", "参考来源收底"],
    sections: [
      "今日 3 句速览（每句 ≤45 字，仅写核心结论，严禁写源健康日志）",
      "核心热点分方向拆解（每条只讲 1 件事：发生了什么 / 有什么影响 / 参考来源收底）",
      "其他值得扫一眼的快讯（1 句 1 条，可选）",
      "数据说明（仅在关键信源缺失影响判断时用 1 句简述，可选）",
    ],
    guidance:
      "一卡一事、大白话、每条热点 3 段（发生了什么 / 有什么影响 / 参考来源收底）。严禁在正文写入 sig_xxx 编号、内部 slug@vN 或英文标签；证据 ID 仅通过 cited_signal_ids 传参校验。",
    markdown_skeleton: [
      "## 股市与宏观",
      "",
      "### 1. 用一句大白话写出最核心的变化",
      "",
      "- **发生了什么**：2–3 句讲清核心事实和关键数字，不堆砌平台名称。",
      "- **有什么影响**：1–2 句直说利好谁、利空谁或接下来看什么。",
      "- **参考来源**：[第一来源](https://example.com) · [第二来源](https://example.com)",
      "",
      "## 其他快讯",
      "",
      "- **事件关键词**：一句话说清动态与影响（[来源](https://example.com)）。",
    ].join("\n"),
  },
  deep_weekly: {
    id: "deep_weekly",
    name: "跨赛道深度周报",
    description: "聚合多源证据、对比一周演变趋势、剖析正反观点与产业机会/风险。",
    tone: "executive",
    density: "deep",
    required_blocks: ["发生了什么", "正反观点", "有什么影响", "下一步关注", "参考来源收底"],
    sections: [
      "本周 3 句主线综述（每句 ≤45 字，不含运维日志）",
      "核心议题深度拆解（事件脉络 / 各方分歧 / 机会与风险 / 参考来源收底）",
      "本周热度演进（新冒头 vs 持续升温 vs 退潮）",
      "数据盲区与待核实项（可选，1–2 句人话）",
    ],
    guidance:
      "突出跨平台证据交叉验证，明确区分一手官方/论文与社区讨论，语言克制清晰。严禁在正文裸露 sig_xxx、slug@vN 或英文状态标签，所有证据 ID 通过 cited_signal_ids 传参校验。",
    markdown_skeleton: [
      "## 核心议题拆解",
      "",
      "### 1. 本周头号主线标题",
      "",
      "- **事件脉络**：简明还原过去一周的关键转折。",
      "- **正反观点**：支持方看重什么，质疑方担心什么。",
      "- **机会与风险**：对业务、投资或技术选型的直接启发。",
      "- **参考来源**：[一手来源](https://example.com) · [深度解读](https://example.com)",
    ].join("\n"),
  },
  hotspot_script: {
    id: "hotspot_script",
    name: "72h 爆款选题与口播脚本（吸收 hot-spot 精华）",
    description:
      "面向内容创作者：按 72 小时时效 + 实操性/新颖性/视觉潜力筛选 Top 选题，输出去标题党、极致口语化的黄金 3 秒口播结构。",
    tone: "spoken",
    density: "compact",
    required_blocks: ["发生了什么", "有什么影响", "参考来源收底"],
    sections: [
      "72h 高潜选题 Top 3 评分（实操性 / 新颖性 / 传播力）",
      "首选话题口播逐字稿（黄金 3 秒钩子 → 核心干货 → 场景演示 → 价值升华）",
      "备选标题（克制专业、拒绝恐吓标题党）与参考出处清单",
    ],
    guidance:
      "极度口语化、拒绝 AI 套话与标题党；所有事实必须源自白名单证据（通过 cited_signal_ids 提交），正文绝不出现 sig_xxx 机器编号。",
    markdown_skeleton: [
      "## 72h 高潜选题 Top 3",
      "",
      "| 选题 | 实操性 | 新颖性 | 传播力 | 一句话切入点 |",
      "| :--- | :---: | :---: | :---: | :--- |",
      "| 选题一 | 5/5 | 4/5 | 5/5 | 观众最关心的具体痛点 |",
      "",
      "## 首选口播逐字稿",
      "",
      "- **黄金 3 秒钩子**：直接抛反常识结论或切身变化。",
      "- **核心干货**：用大白话拆成 2–3 个可复述要点。",
      "- **参考来源**：[原文出处](https://example.com)",
    ].join("\n"),
  },
  comparison_matrix: {
    id: "comparison_matrix",
    name: "横向对比矩阵",
    description: "适合竞品/产品评测/技术路线横向盘点，结构化表格呈现核心差异。",
    tone: "executive",
    density: "standard",
    required_blocks: ["发生了什么", "正反观点", "参考来源收底"],
    sections: [
      "核心结论（3 句，每句 ≤45 字）",
      "横向对比矩阵表（主体 / 核心亮点 / 争议短板 / 热度变化 / 出处）",
      "分歧点与待核实项",
    ],
    guidance:
      "统一对比维度，证据不足的单元格明确标注「待核实」，严禁脑补填表，正文不出现 sig_xxx 等机器编号（全部放 cited_signal_ids）。",
    markdown_skeleton: [
      "## 横向对比矩阵",
      "",
      "| 主体 | 核心亮点 | 争议或短板 | 热度变化 | 参考来源 |",
      "| :--- | :--- | :--- | :--- | :--- |",
      "| 方案 A | 关键能力或数据 | 已知限制 | 持续升温 | [链接](https://example.com) |",
      "",
      "## 分歧点与待核实",
      "",
      "- 说明目前各方结论不一致或证据不足之处。",
    ].join("\n"),
  },
};

export function listTemplates(): ReportTemplateSpec[] {
  return Object.values(BUILTIN_TEMPLATES).map((t) => ({ ...t, is_builtin: true }));
}

export class TemplateService {
  constructor(private readonly db: DatabaseSync) {}

  private mapRow(row: Record<string, unknown>): ReportTemplateSpec {
    let sections: string[] = [];
    try {
      const parsed = JSON.parse(String(row.sections_json ?? "[]"));
      if (Array.isArray(parsed)) {
        sections = parsed.map((x) => String(x)).filter(Boolean);
      }
    } catch {
      sections = [];
    }
    let requiredBlocks: string[] = [...DEFAULT_OUTPUT_STYLE.required_blocks];
    try {
      const parsed = JSON.parse(String(row.required_blocks_json ?? "[]"));
      if (Array.isArray(parsed) && parsed.length > 0) {
        requiredBlocks = parsed.map((x) => String(x)).filter(Boolean);
      }
    } catch {
      requiredBlocks = [...DEFAULT_OUTPUT_STYLE.required_blocks];
    }
    const toneParsed = OutputToneSchema.safeParse(row.tone ?? "plain");
    const densityParsed = OutputDensitySchema.safeParse(row.density ?? "standard");
    return {
      id: String(row.id),
      name: String(row.name),
      description: String(row.description ?? ""),
      tone: toneParsed.success ? toneParsed.data : "plain",
      density: densityParsed.success ? densityParsed.data : "standard",
      required_blocks: requiredBlocks,
      sections,
      guidance: String(row.guidance ?? ""),
      markdown_skeleton: String(row.markdown_skeleton ?? ""),
      is_builtin: false,
      created_at: String(row.created_at ?? ""),
      updated_at: String(row.updated_at ?? ""),
    };
  }

  list(): ReportTemplateSpec[] {
    const builtins = listTemplates();
    const rows = this.db
      .prepare(`SELECT * FROM report_templates ORDER BY updated_at DESC`)
      .all() as Array<Record<string, unknown>>;
    return [...builtins, ...rows.map((r) => this.mapRow(r))];
  }

  get(id: string): ReportTemplateSpec | null {
    const key = String(id ?? "").trim();
    if (!key) return null;
    if (Object.prototype.hasOwnProperty.call(BUILTIN_TEMPLATES, key)) {
      return { ...BUILTIN_TEMPLATES[key]!, is_builtin: true };
    }
    const row = this.db
      .prepare(`SELECT * FROM report_templates WHERE id = ?`)
      .get(key) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  save(input: {
    id?: string;
    name: string;
    description?: string;
    tone?: OutputTone;
    density?: OutputDensity;
    required_blocks?: string[];
    sections?: string[];
    guidance?: string;
    markdown_skeleton?: string;
  }): { template: ReportTemplateSpec; created: boolean } {
    const name = String(input.name ?? "").trim();
    if (!name) {
      throw new HotspotError({
        code: "INVALID_TEMPLATE",
        message: "模板名称不能为空。",
        recovery: "agent",
        fix: "请填写有效的中文或英文模板名称。",
      });
    }

    const reqId = input.id?.trim();
    if (reqId && Object.prototype.hasOwnProperty.call(BUILTIN_TEMPLATES, reqId)) {
      throw new HotspotError({
        code: "BUILTIN_TEMPLATE_READONLY",
        message: `内置模板 ${reqId} 不可直接覆盖，请复制后另存为自定义模板。`,
        recovery: "agent",
        fix: "省略 id 或传入新名称以创建自定义模板。",
      });
    }

    const tone = OutputToneSchema.parse(input.tone ?? "plain");
    const density = OutputDensitySchema.parse(input.density ?? "standard");
    const requiredBlocks =
      Array.isArray(input.required_blocks) && input.required_blocks.length > 0
        ? input.required_blocks.map((s) => String(s).trim()).filter(Boolean)
        : [...DEFAULT_OUTPUT_STYLE.required_blocks];
    const sections = (input.sections ?? []).map((s) => String(s).trim()).filter(Boolean);
    const description = String(input.description ?? "").trim();
    const guidance = String(input.guidance ?? "").trim();
    const skeleton = String(input.markdown_skeleton ?? "").trim();
    const now = new Date().toISOString();

    const existing = reqId ? this.get(reqId) : null;
    if (!existing || existing.is_builtin) {
      const id = reqId || `tpl_${crypto.randomBytes(6).toString("hex")}`;
      try {
        this.db
          .prepare(
            `INSERT INTO report_templates (
              id, name, description, tone, density, required_blocks_json,
              sections_json, guidance, markdown_skeleton, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            name,
            description,
            tone,
            density,
            JSON.stringify(requiredBlocks),
            JSON.stringify(sections),
            guidance,
            skeleton,
            now,
            now
          );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HotspotError({
          code: "TEMPLATE_SAVE_FAILED",
          message: msg.includes("UNIQUE") ? `已存在同名模板「${name}」` : msg,
          recovery: "agent",
          fix: "请更换模板名称或传入已有自定义模板 id 进行更新。",
        });
      }
      return { template: this.get(id)!, created: true };
    }

    try {
      this.db
        .prepare(
          `UPDATE report_templates
           SET name = ?, description = ?, tone = ?, density = ?, required_blocks_json = ?,
               sections_json = ?, guidance = ?, markdown_skeleton = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          name,
          description,
          tone,
          density,
          JSON.stringify(requiredBlocks),
          JSON.stringify(sections),
          guidance,
          skeleton,
          now,
          existing.id
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HotspotError({
        code: "TEMPLATE_SAVE_FAILED",
        message: msg.includes("UNIQUE") ? `已存在同名模板「${name}」` : msg,
        recovery: "agent",
        fix: "请更换模板名称。",
      });
    }
    return { template: this.get(existing.id)!, created: false };
  }

  delete(id: string): boolean {
    const key = String(id ?? "").trim();
    if (Object.prototype.hasOwnProperty.call(BUILTIN_TEMPLATES, key)) {
      throw new HotspotError({
        code: "BUILTIN_TEMPLATE_READONLY",
        message: `内置模板 ${key} 不允许删除。`,
        recovery: "agent",
        fix: "仅可删除自定义模板。",
      });
    }
    const res = this.db.prepare(`DELETE FROM report_templates WHERE id = ?`).run(key);
    return Number(res.changes ?? 0) > 0;
  }
}
