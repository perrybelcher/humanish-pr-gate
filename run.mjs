#!/usr/bin/env node
/**
 * Humanish™ GitHub Action PR Gate
 * Launches a parallel Modal Humanish audit against the PR preview URL,
 * posts/updates a formatted Markdown PR comment with Score + FixPackets + Heatmap/Replay link,
 * and exits non-zero when P0 blockers exist or composite score < min-score.
 */
import fs from "node:fs";

const API_URL = (process.env.HUMANISH_API_URL || "https://humanishapp.com").replace(/\/+$/, "");
const API_KEY = (process.env.HUMANISH_API_KEY || "").trim();
const TARGET_URL = (process.env.HUMANISH_TARGET_URL || "").trim();
const MIN_SCORE = Number(process.env.HUMANISH_MIN_SCORE || 85);
const AD_HOOK = (process.env.HUMANISH_AD_HOOK || "").trim();
const USER_GOAL = (process.env.HUMANISH_USER_GOAL || "").trim();
const CUSTOM_PERSONA = (process.env.HUMANISH_CUSTOM_PERSONA || "").trim();
const AUTH_PROFILE_ID = (process.env.HUMANISH_AUTH_PROFILE_ID || "").trim();
const GH_TOKEN = (process.env.GITHUB_TOKEN || "").trim();
const COMMENT_MARKER = "<!-- humanish-pr-gate-comment -->";

async function apiJson(path, opts = {}) {
  const h = { "Content-Type": "application/json", Accept: "application/json", ...(opts.headers || {}) };
  if (API_KEY) {
    h["X-API-Key"] = API_KEY;
    h["Authorization"] = `Bearer ${API_KEY}`;
  }
  const res = await fetch(`${API_URL}${path}`, { ...opts, headers: h });
  const text = await res.text();
  if (!res.ok) throw new Error(`Humanish API HTTP ${res.status}: ${text.slice(0, 240)}`);
  return JSON.parse(text);
}

function buildCommentMarkdown(report, reportUrl, passed) {
  const sc = report.scorecard || {};
  const badge = passed ? "PASS — SHIP READY" : "BLOCKED — FIXES REQUIRED";
  const lines = [
    COMMENT_MARKER,
    `## Humanish™ UX & CRO Gate — **${Math.round(sc.composite_score || 0)}/100** (${badge})`,
    "",
    `**Target:** ${report.target_url}  `,
    `**Runtime:** ${report.duration_seconds || "?"}s | **P0:** ${sc.p0_count || 0} | **P1:** ${sc.p1_count || 0} | **P2:** ${sc.p2_count || 0} | **Rage Bounces:** ${sc.rage_bounce_count || 0}`,
    "",
    "| Functional | Human Feel | Dwell Gravity | CRO Flow |",
    "| :---: | :---: | :---: | :---: |",
    `| **${(sc.axes?.functional ?? 0).toFixed(1)}/25** | **${(sc.axes?.human_feel ?? 0).toFixed(1)}/25** | **${(sc.axes?.dwell_gravity ?? 0).toFixed(1)}/25** | **${(sc.axes?.cro_flow ?? 0).toFixed(1)}/25** |`,
    "",
  ];

  const fps = report.fix_packets || [];
  if (fps.length > 0) {
    lines.push("### Top Prioritized FixPackets (Drop-In Solutions)");
    for (const fp of fps.slice(0, 5)) {
      const mins = fp.effort_minutes ?? 5;
      lines.push(`- **[${fp.severity}]** (${fp.viewport} · ~${mins}m fix) **${fp.title}**`);
      if (fp.surgical_prescription) {
        lines.push(`  - *Fix:* ${fp.surgical_prescription}`);
      }
      if (fp.code_patch) {
        const fence = "```";
        lines.push(
          `  <details><summary>Drop-In Fix (${(fp.code_language || "code").toUpperCase()})</summary>\n\n${fence}${fp.code_language || ""}\n${fp.code_patch}\n${fence}\n</details>`
        );
      }
    }
    lines.push("");
  }

  lines.push(`[Open Full Thermal Heatmaps, 6 Video Replays, Before/After Diff & Cursor Prompts →](${reportUrl})`);
  return lines.join("\n");
}

async function postOrUpdatePrComment(body) {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!GH_TOKEN || !eventPath || !repo || !fs.existsSync(eventPath)) return;

  const ev = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  const prNumber = ev.pull_request?.number || ev.issue?.number;
  if (!prNumber) return;

  const ghHeaders = {
    Authorization: `Bearer ${GH_TOKEN}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const listRes = await fetch(`https://api.github.com/repos/${repo}/issues/${prNumber}/comments?per_page=50`, {
    headers: ghHeaders,
  });
  let existingId = null;
  if (listRes.ok) {
    const comments = await listRes.json();
    const match = comments.find((c) => typeof c.body === "string" && c.body.includes(COMMENT_MARKER));
    if (match) existingId = match.id;
  }

  const endpoint = existingId
    ? `https://api.github.com/repos/${repo}/issues/comments/${existingId}`
    : `https://api.github.com/repos/${repo}/issues/${prNumber}/comments`;
  await fetch(endpoint, {
    method: existingId ? "PATCH" : "POST",
    headers: ghHeaders,
    body: JSON.stringify({ body }),
  });
}

async function main() {
  if (!TARGET_URL) throw new Error("Missing HUMANISH_TARGET_URL");
  const launched = await apiJson("/api/runs/launch", {
    method: "POST",
    body: JSON.stringify({
      target_url: TARGET_URL,
      mode: "report_only",
      ad_hook: AD_HOOK,
      user_goal: USER_GOAL,
      custom_persona: CUSTOM_PERSONA,
      auth_profile_id: AUTH_PROFILE_ID || null,
      include_benchmark: false,
      include_icp: true,
      allow_mutations: false,
      max_steps: 5,
    }),
  });
  console.log(`Queued Humanish PR Gate job ${launched.job_id} for ${TARGET_URL}`);

  let runId = null;
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 3500));
    const st = await apiJson(`/api/jobs/${encodeURIComponent(launched.job_id)}`);
    console.log(`  [${st.progress_pct}%] ${st.stage}: ${st.message}`);
    if (st.status === "completed" && st.run_id) {
      runId = st.run_id;
      break;
    }
    if (st.status === "failed") throw new Error(st.error || st.message || "Audit failed");
  }
  if (!runId) throw new Error("Timed out waiting for Humanish audit");

  const report = await apiJson(`/api/runs/${encodeURIComponent(runId)}`);
  const sc = report.scorecard || {};
  const passed = (sc.p0_count || 0) === 0 && Number(sc.composite_score || 0) >= MIN_SCORE;
  const reportUrl = report.share_token
    ? `${API_URL}/runs/${runId}?share=${encodeURIComponent(report.share_token)}`
    : `${API_URL}/runs/${runId}`;

  await postOrUpdatePrComment(buildCommentMarkdown(report, reportUrl, passed));
  console.log(`Humanish Score: ${sc.composite_score}/100 | P0=${sc.p0_count} | Report: ${reportUrl}`);

  if (!passed) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`Humanish PR Gate Error: ${err.message}`);
  process.exit(1);
});
