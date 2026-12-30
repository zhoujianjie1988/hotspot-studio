import React, { useMemo } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { openExternalUrl } from "./bridge";

interface MarkdownViewProps {
  markdown: string;
  className?: string;
}

marked.setOptions({
  gfm: true,
  breaks: true,
});

function renderSafeMarkdown(md: string): string {
  const rawHtml = marked.parse(md || "", { async: false }) as string;
  const clean =
    typeof window !== "undefined" && typeof DOMPurify?.sanitize === "function"
      ? DOMPurify.sanitize(rawHtml, {
          USE_PROFILES: { html: true },
          FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input"],
          FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "style"],
        })
      : rawHtml.replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1>/gi, "");
  // Wrap tables so wide GFM tables scroll cleanly inside their own box
  return clean
    .replace(/<table>/g, '<div class="md-table-wrap"><table>')
    .replace(/<\/table>/g, "</table></div>");
}

export function MarkdownView({ markdown, className }: MarkdownViewProps) {
  const html = useMemo(() => renderSafeMarkdown(markdown), [markdown]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const anchor = target?.closest?.("a") as HTMLAnchorElement | null;
    if (!anchor) return;
    const href = anchor.getAttribute("href")?.trim();
    if (!href) return;
    if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
      e.preventDefault();
      void openExternalUrl(href);
    }
  };

  return (
    <div
      className={`md-rendered ${className ?? ""}`.trim()}
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
