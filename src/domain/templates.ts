import type { TemplateId } from "../types.js";

export interface ReportTemplateSpec {
  id: TemplateId;
  name: string;
  description: string;
  sections: string[];
  guidance: string;
}

export const BUILTIN_TEMPLATES: Record<TemplateId, ReportTemplateSpec> = {
  brief_3min: {
    id: "brief_3min",
    name: "3 分钟速览早报",
    description: "结论先行、3 秒扫完核心变化，适合每日早/晚报与飞书互动卡片推送。",
    sections: [
      "3 行核心速览",
      "跨源高同频热点（按新冒头/升温排序）",
      "单源关注信号与局限说明",
      "建议下一步动作",
    ],
    guidance:
      "每条热点控制在 2–3 句大白话：发生什么 + 为什么值得关注 + 原始信号 ID 与链接；严禁长篇大论。",
  },
  deep_weekly: {
    id: "deep_weekly",
    name: "跨赛道深度周报",
    description: "聚合多源证据、对比一周演变趋势、剖析正反观点与产业机会/风险。",
    sections: [
      "本周宏观与主线综述（3 行）",
      "核心热点深度拆解（背景 / 多源证据 / 正反观点 / 机会与风险）",
      "生命周期演进（新冒头 vs 持续升温 vs 退潮）",
      "数据覆盖口径与盲区说明",
    ],
    guidance:
      "突出跨平台证据交叉验证，明确区分一手官方/论文信号与社区口碑信号，所有关键结论附信号 ID。",
  },
  hotspot_script: {
    id: "hotspot_script",
    name: "72h 爆款选题与口播脚本（吸收 hot-spot 精华）",
    description:
      "面向内容创作者：按 72 小时时效 + 实操性/新颖性/视觉潜力筛选 Top 选题，输出去标题党、极致口语化的黄金 3 秒口播结构。",
    sections: [
      "72h 高潜选题 Top 3 评分（实操性 / 新颖性 / 传播力）",
      "首选话题口播逐字稿（黄金 3 秒钩子 → 核心干货 → 场景演示 → 价值升华）",
      "备选标题（克制专业、拒绝恐吓标题党）与原始出处清单",
    ],
    guidance:
      "极度口语化、拒绝 AI 套话与标题党，每条事实断言必须锚定真实 signal_id，严禁编造案例。",
  },
  comparison_matrix: {
    id: "comparison_matrix",
    name: "横向对比矩阵",
    description: "适合竞品/产品评测/技术路线横向盘点，结构化表格呈现核心差异。",
    sections: [
      "核心结论（3 行）",
      "横向对比矩阵表（主体 / 亮点 / 争议短板 / 热度同频 / 出处）",
      "分歧点与待核实项",
    ],
    guidance:
      "统一对比维度，证据不足的单元格明确标注「待核实」，严禁脑补填表。",
  },
};

export function listTemplates(): ReportTemplateSpec[] {
  return Object.values(BUILTIN_TEMPLATES);
}
