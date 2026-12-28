import { HotspotStudio } from "../studio.js";

export interface InitWorkspaceOptions {
  dataHome?: string;
  secretsHome?: string;
  demo?: boolean;
}

export interface InitWorkspaceResult {
  initialized: boolean;
  already_has_data: boolean;
  demo_seeded: boolean;
  data_home: string;
  secrets_home: string;
  skipped_reason: string | null;
  created: {
    skill_slug: string;
    channel_id: string | null;
    direction_id: string | null;
    task_id: string | null;
  };
  summary: {
    directions: number;
    tasks: number;
    channels: number;
    skills: number;
  };
  next_steps: string[];
}

export function initWorkspace(options: InitWorkspaceOptions = {}): InitWorkspaceResult {
  const studio = new HotspotStudio({
    dataHome: options.dataHome,
    secretsHome: options.secretsHome,
    seedDefaults: true,
  });

  try {
    // Ensure zero-dependency built-in RSS skill exists and is enabled
    const rssSkill = studio.skills.getByIdOrSlug("builtin-rss-hotlist");
    if (rssSkill && !rssSkill.enabled) {
      studio.skills.setEnabled(rssSkill.slug, true);
    }

    const existingDirections = studio.directions.list(true);
    const existingTasks = studio.taskRuns.listTasks();
    const existingChannels = studio.delivery.listChannels();
    const existingSkills = studio.skills.list();

    const hasExistingData =
      existingDirections.length > 0 ||
      existingTasks.length > 0 ||
      existingChannels.length > 0;

    if (hasExistingData) {
      return {
        initialized: false,
        already_has_data: true,
        demo_seeded: false,
        data_home: studio.homes.dataHome,
        secrets_home: studio.homes.secretsHome,
        skipped_reason:
          "检测到数据目录已存在用户配置（方向/任务/通道），已严格跳过初始化以避免覆盖现有数据。",
        created: {
          skill_slug: "builtin-rss-hotlist",
          channel_id: null,
          direction_id: null,
          task_id: null,
        },
        summary: {
          directions: existingDirections.length,
          tasks: existingTasks.length,
          channels: existingChannels.length,
          skills: existingSkills.length,
        },
        next_steps: [
          "hotspot-studio ui --open",
          "hotspot-studio overview --json",
        ],
      };
    }

    const channelRes = studio.delivery.saveChannel({
      name: "本地 Markdown 归档（Local Archive）",
      channel_type: "local_markdown",
      enabled: true,
    });

    const directionRes = studio.directions.save({
      slug: "ai-tech-demo",
      name: "AI 与开源科技热点（示例方向）",
      description: "免登录公开 RSS 示例方向，可直接采集 Hacker News、GitHub Blog 与 Lobsters 最新热点。",
      config: {
        domain: "ai-tech",
        keywords: ["AI", "Agent", "LLM", "MCP", "Open Source", "Model"],
        exclude_keywords: ["sponsored", "hiring"],
        skill_slugs: ["builtin-rss-hotlist"],
        max_items_per_topic: 3,
        default_template: "brief_3min",
        rss_feeds: [
          { name: "Hacker News Frontpage", url: "https://hnrss.org/frontpage" },
          { name: "GitHub Blog", url: "https://github.blog/feed/" },
          { name: "Lobsters", url: "https://lobste.rs/rss" },
        ],
      },
      change_note: options.demo ? "init --demo 默认示例方向" : "init 初始化免登录公开 RSS 示例方向",
    });

    const taskRes = studio.taskRuns.saveTask({
      name: "每日 AI 科技热点速览（示例任务）",
      direction_bindings: [
        {
          direction_id: directionRes.direction.id,
          version_mode: "latest",
        },
      ],
      schedule_type: "cron",
      cron_expr: "30 8 * * *",
      template_id: "brief_3min",
      channel_ids: [channelRes.channel.id],
      push_mode: "review_required",
      min_score_threshold: 0,
      min_item_count: 1,
      enabled: true,
    });

    return {
      initialized: true,
      already_has_data: false,
      demo_seeded: true,
      data_home: studio.homes.dataHome,
      secrets_home: studio.homes.secretsHome,
      skipped_reason: null,
      created: {
        skill_slug: "builtin-rss-hotlist",
        channel_id: channelRes.channel.id,
        direction_id: directionRes.direction.id,
        task_id: taskRes.task.id,
      },
      summary: {
        directions: studio.directions.list().length,
        tasks: studio.taskRuns.listTasks().length,
        channels: studio.delivery.listChannels().length,
        skills: studio.skills.list().length,
      },
      next_steps: [
        `hotspot-studio ui --open${options.dataHome ? ` --data-home "${studio.homes.dataHome}"` : ""}`,
        `hotspot-studio task trigger ${taskRes.task.id} --json`,
      ],
    };
  } finally {
    studio.close();
  }
}
