import {
  App,
  ButtonComponent,
  ItemView,
  Menu,
  Modal,
  Notice,
  Platform,
  Plugin,
  PluginSettingTab,
  Setting,
  setIcon,
  TFile,
  TFolder,
  WorkspaceLeaf
} from "obsidian";
import { THEME_CSS } from "./theme-data.gen";
// THEME_CSS is now a single string (payview-saas), not a Record

const VIEW_TYPE = "act-workspace-view";

const RENDER_DEBOUNCE_MS = 350;
// Terminal 插件（polyipseity/obsidian-terminal）的视图类型 = `${manifest.id}:${view.id}`
const TERMINAL_VIEW_TYPE = "terminal:terminal";
const TERMINAL_READY_TIMEOUT_MS = 8000;
const TERMINAL_POLL_INTERVAL_MS = 150;
const TERMINAL_NEW_LEAF_GRACE_MS = 2000;

const STARTUP_RENDER_DELAY_MS = 1600;
const STARTUP_AUTO_OPEN_DELAY_MS = 1800;
// 手机端 Obsidian 布局就绪更晚，开屏需要多等一会儿，否则视图会被挤掉
const MOBILE_STARTUP_AUTO_OPEN_DELAY_MS = 2400;

type MainTab = "focus" | "action" | "time";

interface WeekTask { text: string; done: boolean; }
interface ActionTask {
  title: string;
  aiNote: string;
  personalNote: string;
  deadline: string;
  priority: string;
  tags: string[];
  todos: string[];
  filePath: string;
  folder: "11" | "12";
  latestProgressAt: number | null;
  lastActivityAt: number;
  latestProgressText: string;
  progressCount: number;
}

interface ProgressSection {
  start: number;
  end: number;
  level: number;
}

interface ProgressEntry {
  marker: string;
  text: string;
}
interface SkillShortcut {
  label: string;
  skill: string;
}

type TerminalMode = "terminal" | "system" | "copy";
type NoteOpenMode = "split" | "tab";
type ProgressLogFormat = "heading-time" | "bullet-time";
type CompletedLogTarget = "weekly" | "daily" | "custom";

const QUICK_SKILLS: SkillShortcut[] = [];
const FLOMO_IMPORT_SKILL = "-ACT-flomo待办导入";

/* ========= THEME ========= */

type CycleMode = "monthly" | "weekly" | "weekly13";

interface CycleInfo {
  cycle: string;
  weekOfCycle: number;
  totalWeeks: number;
}

interface FolderPaths {
  inbox: string;
  focusAction: string;
  activeAction: string;
  maybeAction: string;
  daily: string;
  weekly: string;
  cycle: string;
  vision: string;
}

// 完成账本：行动勾选、日志打勾两条来源统一汇入此处，工作台只读此处
interface CompletedLogSettings {
  target: CompletedLogTarget;
  pathTemplate: string;
  heading: string;
  dailyLookbackDays: number;
}

interface ProgressLogSettings {
  heading: string;
  format: ProgressLogFormat;
}

interface TemplatePaths {
  taskNote: string;
  cycle: string;
  weekly: string;
  daily: string;
}

interface ActWorkspaceSettings {
  promptDrafts: Record<string, NotePromptValue>;
  progressDrafts: Record<string, { text: string; type: string }>;
  progressLog: ProgressLogSettings;
  recentProgressLimit: 3 | 7 | 14;
  skillItems: SkillShortcut[];
  skillCommandTemplate: string;
  terminalMode: TerminalMode;
  noteOpenMode: NoteOpenMode;
  cycleMode: CycleMode;
  folders: FolderPaths;
  completedLog: CompletedLogSettings;
  hideCompletedNotes: boolean;
  hideCompletedTaskItems: boolean;
  autoStampDoneDate: boolean;
  openOnMobileStartup: boolean;
  openOnDesktopStartup: boolean;
  templates: TemplatePaths;
  refreshInterval: number;
}

const DEFAULT_FOLDERS: FolderPaths = {
  inbox: "+",
  focusAction: "10-Action/11-Focus-聚焦承诺",
  activeAction: "10-Action/12-Active-活跃跟进",
  maybeAction: "10-Action/13-Maybe-将来也许",
  daily: "30-Time/34-Daily-日志",
  weekly: "30-Time/33-Weekly-每周",
  cycle: "30-Time/32-12Week-十二周",
  vision: "30-Time/31-Vision-愿景"
};

const DEFAULT_COMPLETED_LOG: CompletedLogSettings = {
  target: "weekly",
  pathTemplate: "{weeklyFolder}/{weekId}.md",
  heading: "## 每日记录",
  dailyLookbackDays: 14
};

const DEFAULT_PROGRESS_LOG: ProgressLogSettings = {
  heading: "## 进展记录",
  format: "heading-time"
};

const DEFAULT_SETTINGS: ActWorkspaceSettings = {
  promptDrafts: {},
  progressDrafts: {},
  progressLog: { ...DEFAULT_PROGRESS_LOG },
  recentProgressLimit: 3,
  skillItems: QUICK_SKILLS.map((s) => ({ ...s })),
  skillCommandTemplate: "cd {{vault}} && codex -- '{{skill}}'",
  terminalMode: "terminal",
  noteOpenMode: "split",
  cycleMode: "monthly",
  folders: { ...DEFAULT_FOLDERS },
  completedLog: { ...DEFAULT_COMPLETED_LOG },
  hideCompletedNotes: false,
  hideCompletedTaskItems: false,
  autoStampDoneDate: true,
  // 两端都默认开启，保持 0.3.5 及以前「启动即打开工作台」的既有行为
  openOnMobileStartup: true,
  openOnDesktopStartup: true,
  templates: { taskNote: "", cycle: "", weekly: "", daily: "" },
  refreshInterval: 30
};

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDateOnly(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatDateTime(date: Date): string {
  return `${formatDateOnly(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getWeekdayShortName(date: Date): string {
  return ["日", "一", "二", "三", "四", "五", "六"][date.getDay()];
}

function formatDailyDate(date: Date): string {
  return `${formatDateOnly(date)}（${getWeekdayShortName(date)}）`;
}

function formatWeeklyLogHeading(date: Date): string {
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} 周${getWeekdayShortName(date)}`;
}

function getWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
}

function formatWeekId(date: Date): string {
  return `${date.getFullYear()}-W${pad(getWeekNumber(date))}`;
}

function weekIdToDate(weekId: string): Date {
  const [yearStr, weekStr] = weekId.split("-W");
  const year = parseInt(yearStr);
  const week = parseInt(weekStr);
  const jan4 = new Date(year, 0, 4);
  const dayOfWeek = jan4.getDay() || 7;
  const week1Monday = new Date(jan4);
  week1Monday.setDate(jan4.getDate() - (dayOfWeek - 1));
  const target = new Date(week1Monday);
  target.setDate(week1Monday.getDate() + (week - 1) * 7);
  return target;
}

function getWeekBounds(date: Date): { monday: Date; sunday: Date } {
  const d = new Date(date);
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  const monday = new Date(d.setDate(diff));
  monday.setHours(0, 0, 0, 0);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { monday, sunday };
}

function getCycleInfo(date: Date, mode: CycleMode): CycleInfo {
  if (mode === "monthly") {
    const month = date.getMonth();
    const quarter = Math.floor(month / 3);
    const cycle = `Y${quarter + 1}`;
    const qStart = new Date(date.getFullYear(), quarter * 3, 1);
    const qEnd = new Date(date.getFullYear(), (quarter + 1) * 3, 0);
    const dayOfQ = Math.floor((date.getTime() - qStart.getTime()) / 86400000);
    const weekOfCycle = Math.floor(dayOfQ / 7) + 1;
    const totalDays = Math.floor((qEnd.getTime() - qStart.getTime()) / 86400000) + 1;
    const totalWeeks = Math.ceil(totalDays / 7);
    return { cycle, weekOfCycle, totalWeeks };
  }
  const weekNum = getWeekNumber(date);
  if (mode === "weekly13") {
    const cycle = weekNum <= 13 ? "Y1" : weekNum <= 26 ? "Y2" : weekNum <= 39 ? "Y3" : "Y4";
    return { cycle, weekOfCycle: ((weekNum - 1) % 13) + 1, totalWeeks: 13 };
  }
  const cycle = weekNum <= 12 ? "Y1" : weekNum <= 24 ? "Y2" : weekNum <= 36 ? "Y3" : "Y4";
  return { cycle, weekOfCycle: ((weekNum - 1) % 12) + 1, totalWeeks: 12 };
}


function safeFileName(input: string): string {
  return input.trim().replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, "-").slice(0, 48) || "未命名";
}

// 对比编辑前后的内容，给「刚从 [ ] 翻转成 [x] 且没有完成日期」的行补上 ✅ 日期。
// 按行文本匹配而非行号，这样用户在同一次保存里增删了别的行也不会错标。
// 跳过已有日期的行 —— 那是 Tasks 插件或工作台面板已经写好的。
function stampNewlyCompleted(prev: string, next: string, dateStr: string): { content: string; stamped: number } {
  const openBefore = new Set<string>();
  for (const line of prev.split("\n")) {
    const m = line.match(/^\s*[-*]\s*\[ \]\s*(.*)$/);
    if (m) openBefore.add(normalizeInlineText(m[1]));
  }
  if (openBefore.size === 0) return { content: next, stamped: 0 };

  const lines = next.split("\n");
  let stamped = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/✅\s*\d{4}-\d{2}-\d{2}/.test(lines[i])) continue;
    const m = lines[i].match(/^(\s*[-*]\s*\[[xX]\]\s*)(.*)$/);
    if (!m) continue;
    const body = m[2].replace(/\s+$/, "");
    if (!body) continue;
    // 编辑前它是未完成状态 → 这次刚被勾上
    if (!openBefore.has(normalizeInlineText(body))) continue;
    lines[i] = `${m[1]}${body} ✅ ${dateStr}`;
    stamped++;
  }
  return { content: lines.join("\n"), stamped };
}
function isMobileRuntime(): boolean {
  return Platform.isMobileApp || Platform.isMobile;
}
function isUnderFolder(path: string, folderPath: string): boolean {
  const folder = folderPath.replace(/\/+$/, "");
  if (!folder) return false;
  return path === folder || path.startsWith(`${folder}/`);
}
function collectMarkdownFiles(folder: TFolder): TFile[] {
  const files: TFile[] = [];
  for (const child of folder.children) {
    if (child instanceof TFile && child.extension === "md") files.push(child);
    else if (child instanceof TFolder) files.push(...collectMarkdownFiles(child));
  }
  return files;
}
function normalizeInlineText(input: string): string {
  return input.replace(/-->/g, "").replace(/\s+/g, " ").trim();
}

function normalizeHeadingLine(input: string): string {
  return input
    .trim()
    .replace(/^(?:>\s*)+/, "")
    .replace(/^\[![^\]]+\][+-]?\s*/, "")
    .trim();
}

function parseGoalHeading(input: string): { id: string; title: string } | null {
  const line = normalizeHeadingLine(input);
  const match = line.match(/^#{1,6}\s+(G\s*\d+)(?:\s*[-–—：:]\s*|\s+)(.+?)\s*$/i);
  if (!match) return null;
  return {
    id: match[1].replace(/\s+/g, "").toUpperCase(),
    title: match[2].trim()
  };
}

function shellQuote(input: string): string {
  return `'${input.replace(/'/g, "'\\''")}'`;
}

function getRuntimePlatform(): string | undefined {
  return (globalThis as unknown as { process?: { platform?: string } }).process?.platform;
}

function windowsCmdQuote(input: string): string {
  return `"${input.replace(/["^&|<>()]/g, "^$&").replace(/%/g, "%%")}"`;
}

function toAppleScriptString(input: string): string {
  return `"${input.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function formatWeekRange(weekId: string): string {
  if (!/^\d{4}-W\d{2}$/.test(weekId)) return "";
  const monday = weekIdToDate(weekId);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return `${pad(monday.getMonth() + 1)}.${pad(monday.getDate())} - ${pad(sunday.getMonth() + 1)}.${pad(sunday.getDate())}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseCheckboxes(content: string): WeekTask[] {
  const tasks: WeekTask[] = [];
  for (const line of content.split("\n")) {
    const m = line.match(/^[-*]\s*\[([ xX])\]\s*(.+)/);
    if (m) tasks.push({ done: m[1].toLowerCase() === "x", text: m[2].trim() });
  }
  return tasks;
}

function parseConfigHeading(input: string, fallbackLevel: 1 | 2 | 3, fallbackTitle: string): { level: 1 | 2 | 3; title: string } {
  const trimmed = input.trim();
  if (!trimmed) return { level: fallbackLevel, title: fallbackTitle };
  const match = trimmed.match(/^(#{1,3})\s+(.+)$/);
  if (!match) return { level: fallbackLevel, title: trimmed };
  return { level: match[1].length as 1 | 2 | 3, title: match[2].trim() || fallbackTitle };
}

function findProgressSection(content: string, headingSetting = DEFAULT_PROGRESS_LOG.heading): ProgressSection | null {
  const target = parseConfigHeading(headingSetting, 2, "进展记录");
  const lines = content.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(#{1,6})\s+(.+?)\s*$/);
    if (!match || match[1].length !== target.level || match[2].trim() !== target.title) continue;
    const level = target.level;
    let end = lines.length;
    for (let next = index + 1; next < lines.length; next += 1) {
      const nextHeading = lines[next].match(/^(#{1,6})\s+/);
      if (nextHeading && nextHeading[1].length <= level) {
        end = next;
        break;
      }
    }
    return { start: index + 1, end, level };
  }
  return null;
}

function findTaskSection(content: string, matchHeading: (heading: string) => boolean): { start: number; end: number; level: number } | null {
  const lines = content.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(#{1,6})\s+(.+?)\s*$/);
    if (!match || !matchHeading(match[2].trim())) continue;
    const level = match[1].length;
    let end = lines.length;
    for (let next = index + 1; next < lines.length; next += 1) {
      const nextHeading = lines[next].match(/^(#{1,6})\s+/);
      if (nextHeading && nextHeading[1].length <= level) {
        end = next;
        break;
      }
    }
    return { start: index + 1, end, level };
  }
  return null;
}

function getNextActionSection(content: string): { start: number; end: number; level: number } | null {
  return findTaskSection(content, (heading) => heading === "下步行动" || heading === "下一步行动" || heading === "行动清单");
}

function extractProgressEntries(content: string, headingSetting = DEFAULT_PROGRESS_LOG.heading): ProgressEntry[] {
  const section = findProgressSection(content, headingSetting);
  if (!section) return [];
  const lines = content.split("\n").slice(section.start, section.end);
  const entries: ProgressEntry[] = [];
  let current: ProgressEntry | null = null;

  const pushCurrent = () => {
    if (current && current.text.trim()) entries.push({ marker: current.marker, text: current.text.trim() });
    current = null;
  };

  for (const line of lines) {
    const normalizedLine = normalizeHeadingLine(line);
    const heading = normalizedLine.match(/^#{3,6}\s+(.+)/);
    if (heading) {
      pushCurrent();
      current = { marker: heading[1].trim(), text: "" };
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.+)/);
    if (bullet) {
      const marker = extractProgressMarker(bullet[1]);
      if (marker) {
        pushCurrent();
        current = { marker, text: bullet[1].trim() };
        continue;
      }
    }
    const bodyLine = line.replace(/^(?:>\s?)+/, "").trim();
    if (current && bodyLine) {
      current.text = current.text ? `${current.text}\n${bodyLine}` : bodyLine;
    }
  }
  pushCurrent();
  return entries.sort((a, b) => {
    const aTime = parseProgressMarkerTime(a.marker);
    const bTime = parseProgressMarkerTime(b.marker);
    if (!Number.isNaN(aTime) && !Number.isNaN(bTime)) return bTime - aTime;
    if (!Number.isNaN(aTime)) return -1;
    if (!Number.isNaN(bTime)) return 1;
    return 0;
  });
}

function extractProgressMarker(text: string): string {
  return text.match(/^(\[\[\d{4}[-/]\d{1,2}[-/]\d{1,2}[^\]]*\]\]|\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:\s+\d{1,2}:\d{2})?)/)?.[1] ?? "";
}

function parseProgressMarkerTime(marker: string): number {
  const match = marker.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!match) return Number.NaN;
  return new Date(
    parseInt(match[1]),
    parseInt(match[2]) - 1,
    parseInt(match[3]),
    match[4] ? parseInt(match[4]) : 0,
    match[5] ? parseInt(match[5]) : 0
  ).getTime();
}

function extractProgressTypeTag(text: string): { tag: string; body: string } {
  const match = text.match(/^【(判断|卡点|情绪|下步行动|下一步)】\s*/);
  if (match) return { tag: match[1], body: text.slice(match[0].length).trim() };
  return { tag: "", body: text };
}

function buildProgressEntry(text: string, format: ProgressLogFormat, headingLevel = 3): string {
  const time = formatDateTime(new Date());
  const body = text.trim();
  if (format === "bullet-time") return `- ${time} ${body}`;
  return `${"#".repeat(headingLevel)} ${time}\n\n${body}`;
}

function appendProgressEntry(content: string, text: string, progressLog: ProgressLogSettings = DEFAULT_PROGRESS_LOG): string {
  const target = parseConfigHeading(progressLog.heading, 2, "进展记录");
  const entryHeadingLevel = target.level >= 3 ? Math.min(6, target.level + 1) : 3;
  const entry = buildProgressEntry(text, progressLog.format, entryHeadingLevel);
  const section = findProgressSection(content, progressLog.heading);
  if (!section) {
    const trimmed = content.replace(/\s*$/, "");
    return `${trimmed}\n\n${"#".repeat(target.level)} ${target.title}\n\n${entry}\n`;
  }

  const lines = content.split("\n");
  let insertAt = section.start;
  while (insertAt < section.end && lines[insertAt].trim() === "") insertAt += 1;
  lines.splice(insertAt, 0, entry, "");
  return lines.join("\n").replace(/\s*$/, "\n");
}

function parseCheckboxesInSection(content: string, heading: string): WeekTask[] {
  const sectionLines: string[] = [];
  let inSection = false;
  let sectionLevel = 0;
  for (const line of content.split("\n")) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      if (title === heading) {
        inSection = true;
        sectionLevel = level;
        continue;
      }
      if (inSection && level <= sectionLevel) break;
    }
    if (inSection) sectionLines.push(line);
  }
  return parseCheckboxes(sectionLines.join("\n"));
}

interface MarkedAction {
  text: string;
  priority: number;
  done: boolean;
  doneDate: string;
  lineIndex: number;
}

function parseMarkedActions(content: string): MarkedAction[] {
  const items: MarkedAction[] = [];
  const lines = content.split("\n");
  const section = getNextActionSection(content);
  if (!section) return items;
  for (let lineIndex = section.start; lineIndex < section.end; lineIndex += 1) {
    const line = lines[lineIndex];
    const m = line.match(/^\s*[-*]\s*\[([ xX])\]\s*(.+)/);
    if (!m) {
      const plain = line.match(/^\s*[-*]\s+([!！]{1,3})\s+(.+)/);
      if (plain) {
        items.push({ text: plain[2].trim(), priority: plain[1].length, done: false, doneDate: "", lineIndex });
      }
      continue;
    }
    const done = m[1].toLowerCase() === "x";
    const rawText = m[2].trim();
    const leadingMatch = rawText.match(/^([!！]{1,3})\s+/);
    const trailingMatch = rawText.match(/\s*([!！]{1,3})\s*(?:✅.*)?$/);
    const priority = leadingMatch ? leadingMatch[1].length : (trailingMatch ? trailingMatch[1].length : 0);
    // priority 为 0 的行动项（不带 !）也保留：显示时排在带 ! 的后面
    const doneDateMatch = rawText.match(/✅\s*(\d{4}-\d{2}-\d{2})/);
    const doneDate = doneDateMatch ? doneDateMatch[1] : "";
    const text = rawText.replace(/^[!！]{1,3}\s+/, "").replace(/\s*[!！]{1,3}\s*(?:✅.*)?$/, "").replace(/\s*✅.*$/, "").trim();
    items.push({ text, priority, done, doneDate, lineIndex });
  }
  // Array.prototype.sort 是稳定排序：同优先级保持笔记里的原顺序
  items.sort((a, b) => b.priority - a.priority);
  return items;
}

// 重复检测用的规范化：去掉 !、➕/📅/✅ 日期、链接语法、空白后比较
function normalizeActionKey(input: string): string {
  return input
    .replace(/<!--.*?-->/g, "")
    .replace(/\s*✅.*$/, "")
    .replace(/[➕📅⏳🛫]\s*\d{4}-\d{2}-\d{2}/g, "")
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[!！]+/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

// 任务笔记「最近一次有动静」的时间：进展记录里最新一条 → 文件最后修改时间
function getLatestActivityTime(content: string, progressHeading: string, fallbackMtime: number): number {
  // 进展记录有的笔记从旧往新追加、有的从新往旧，取最大值，不依赖顺序
  let latest = NaN;
  for (const entry of extractProgressEntries(content, progressHeading)) {
    const time = parseProgressMarkerTime(entry.marker);
    if (!Number.isNaN(time) && (Number.isNaN(latest) || time > latest)) latest = time;
  }
  if (!Number.isNaN(latest)) return latest;
  // 没有进展记录（如 工作事项 / 生活事项 这类清单）→ 用文件最后修改时间，勾一条也算有动静
  return fallbackMtime;
}

function daysSince(time: number, now = new Date()): number {
  const a = new Date(time);
  a.setHours(0, 0, 0, 0);
  const b = new Date(now);
  b.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86400000));
}

// 读取日志里「## 今日重点」段：到下一个 --- 或下一个标题为止
function extractDailyFocus(content: string): string {
  const lines = content.split("\n");
  const start = lines.findIndex((line) => /^##\s+今日重点\s*$/.test(line));
  if (start === -1) return "";
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*---+\s*$/.test(lines[i]) || /^#{1,6}\s+/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join("\n").replace(/<!--[\s\S]*?-->/g, "").trim();
}

function completeTaskActionLine(content: string, lineIndex: number, completedDate: string): string {
  const lines = content.split("\n");
  const line = lines[lineIndex];
  if (!line) return content;
  if (/^\s*[-*]\s*\[x\]/i.test(line)) {
    if (/✅\s*\d{4}-\d{2}-\d{2}/.test(line)) return content;
    lines[lineIndex] = `${line.trimEnd()} ✅ ${completedDate}`;
    return lines.join("\n");
  }

  const openCheckbox = line.match(/^(\s*[-*]\s*)\[ \](\s*.+)$/);
  if (openCheckbox) {
    const nextLine = `${openCheckbox[1]}[x]${openCheckbox[2].trimEnd()}`;
    lines[lineIndex] = /✅\s*\d{4}-\d{2}-\d{2}/.test(nextLine) ? nextLine : `${nextLine} ✅ ${completedDate}`;
    return lines.join("\n");
  }

  const plain = line.match(/^(\s*[-*]\s+)(.+)$/);
  if (plain) {
    const nextLine = `${plain[1]}[x] ${plain[2].trimEnd()}`;
    lines[lineIndex] = /✅\s*\d{4}-\d{2}-\d{2}/.test(nextLine) ? nextLine : `${nextLine} ✅ ${completedDate}`;
    return lines.join("\n");
  }

  return content;
}

function readFrontmatterLine(fm: string, pattern: string): string {
  return fm.match(new RegExp(`^${pattern}:[^\\S\\r\\n]*(.*)$`, "m"))?.[1]?.trim() ?? "";
}

function parseFrontmatterAction(content: string): { tags: string[]; aiNote: string; personalNote: string; deadline: string; priority: string } {
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  if (!fmMatch) return { tags: [], aiNote: "", personalNote: "", deadline: "", priority: "" };
  const fm = fmMatch[1];
  const tags: string[] = [];
  const tagsBlock = fm.match(/^tags:\s*\n((?:[ \t]+-[^\n]*\n?)*)/m);
  if (tagsBlock) {
    const tagRe = /[ \t]+-\s*(.+)/g;
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = tagRe.exec(tagsBlock[1])) !== null) tags.push(tagMatch[1].trim());
  }
  const aiNote = readFrontmatterLine(fm, "AI[ \\t]?备注");
  const personalNote = readFrontmatterLine(fm, "个人备注");
  const deadlineRaw = readFrontmatterLine(fm, "(?:t-deadline|截止日期)").replace(/^["'](.*)["']$/, "$1");
  const priority = readFrontmatterLine(fm, "(?:priority|优先级)");
  return { tags, aiNote, personalNote, deadline: /\d/.test(deadlineRaw) ? deadlineRaw : "", priority };
}

function parseLogHeading(input: string): { level: 1 | 2 | 3; title: string } {
  const trimmed = input.trim() || "## 每日记录";
  const match = trimmed.match(/^(#{1,3})\s+(.+)$/);
  if (!match) return { level: 2, title: trimmed };
  return { level: match[1].length as 1 | 2 | 3, title: match[2].trim() || "每日记录" };
}

function renderLogTemplate(template: string, date: Date): string {
  const weekId = formatWeekId(date);
  const dateKey = formatDateOnly(date);
  return template
    .replace(/\{weekId\}/g, weekId)
    .replace(/\{date\}/g, dateKey)
    .replace(/\{dailyDate\}/g, formatDailyDate(date))
    .replace(/\{dateHeading\}/g, formatWeeklyLogHeading(date))
    .replace(/\{year\}/g, String(date.getFullYear()))
    .replace(/\{month\}/g, pad(date.getMonth() + 1))
    .replace(/\{day\}/g, pad(date.getDate()));
}

function findHeadingIndex(lines: string[], level: number, title: string, start = 0, end = lines.length): number {
  const headingRe = new RegExp(`^#{${level}}\\s+${escapeRegExp(title)}\\s*$`);
  for (let i = start; i < end; i++) {
    if (headingRe.test(lines[i])) return i;
  }
  return -1;
}

function findSectionEnd(lines: string[], headingIndex: number, level: number, limit = lines.length): number {
  for (let i = headingIndex + 1; i < limit; i++) {
    const match = lines[i].match(/^(#{1,6})\s+/);
    if (match && match[1].length <= level) return i;
  }
  return limit;
}

function ensureHeading(lines: string[], level: number, title: string): number {
  let index = findHeadingIndex(lines, level, title);
  if (index !== -1) return index;
  if (lines.length > 0 && lines[lines.length - 1].trim() !== "") lines.push("");
  lines.push(`${"#".repeat(level)} ${title}`, "");
  index = lines.length - 2;
  return index;
}

function insertLinesAtSectionEnd(lines: string[], sectionEnd: number, newLines: string[]) {
  const prefixBlank = lines[sectionEnd - 1]?.trim() === "" ? [] : [""];
  lines.splice(sectionEnd, 0, ...prefixBlank, ...newLines, "");
}

function insertCompletedLines(content: string, date: Date, linesToAdd: string[], headingSetting: string): { content: string; added: number } {
  const newLines = linesToAdd.filter((line) => !content.includes(line.match(/<!--\s*(?:dida|action|daily):[^>]+-->/)?.[0] ?? line));
  if (newLines.length === 0) return { content, added: 0 };

  const lines = content.split("\n");
  const target = parseLogHeading(renderLogTemplate(headingSetting, date));
  const targetIndex = ensureHeading(lines, target.level, target.title);
  const targetEnd = findSectionEnd(lines, targetIndex, target.level);

  if (target.level >= 3) {
    insertLinesAtSectionEnd(lines, targetEnd, newLines);
    return { content: lines.join("\n"), added: newLines.length };
  }

  const dayLevel = target.level + 1;
  const dayHeading = formatWeeklyLogHeading(date);
  let dayIndex = findHeadingIndex(lines, dayLevel, dayHeading, targetIndex + 1, targetEnd);
  if (dayIndex === -1) {
    const prefixBlank = lines[targetEnd - 1]?.trim() === "" ? [] : [""];
    lines.splice(targetEnd, 0, ...prefixBlank, `${"#".repeat(dayLevel)} ${dayHeading}`, ...newLines, "");
    return { content: lines.join("\n"), added: newLines.length };
  }

  const dayEnd = findSectionEnd(lines, dayIndex, dayLevel, targetEnd);
  insertLinesAtSectionEnd(lines, dayEnd, newLines);
  return { content: lines.join("\n"), added: newLines.length };
}

function formatDeadline(dateStr: string): { text: string; cls: string } {
  const m = dateStr.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (!m) return { text: dateStr, cls: "act-deadline-normal" };
  const target = new Date(parseInt(m[1]), parseInt(m[2]) - 1, parseInt(m[3]));
  target.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.ceil((target.getTime() - today.getTime()) / 86400000);
  if (diff < 0) return { text: "已过期", cls: "act-deadline-overdue" };
  if (diff === 0) return { text: "今天截止", cls: "act-deadline-today" };
  if (diff <= 3) return { text: `剩 ${diff} 天`, cls: "act-deadline-urgent" };
  if (diff <= 7) return { text: `剩 ${diff} 天`, cls: "act-deadline-soon" };
  return { text: `${target.getMonth() + 1}月${target.getDate()}日`, cls: "act-deadline-normal" };
}

function parseDeadlineDate(dateStr: string): Date | null {
  const m = dateStr.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (!m) return null;
  const target = new Date(parseInt(m[1]), parseInt(m[2]) - 1, parseInt(m[3]));
  target.setHours(0, 0, 0, 0);
  return target;
}

function countOpenTasks(tasks: WeekTask[]): number {
  return tasks.filter((task) => !task.done).length;
}

type TerminalPluginFailure = "no-command-api" | "terminal-not-opened" | "emulator-timeout";
interface TerminalPluginResult {
  ok: boolean;
  reason?: TerminalPluginFailure;
}

interface ChildProcessLike {
  execFile(file: string, args: string[], callback: (error: unknown, stdout: string, stderr: string) => void): void;
}

// 从命令模板里识别所选 CLI。用词边界匹配，这样模板中带不带 `--` 都能正确识别
function detectSkillCli(template: string): { bin: "claude" | "codex"; label: string } {
  return /(^|\s)(claude|ca)(\s|$)/.test(template)
    ? { bin: "claude", label: "Claude Code" }
    : { bin: "codex", label: "Codex" };
}

function describeTerminalPluginFailure(reason?: TerminalPluginFailure): string {
  if (reason === "no-command-api") return "无法调用 Terminal 插件命令，请确认 Terminal 插件已启用。";
  if (reason === "terminal-not-opened") {
    return "Terminal 插件没有打开新终端。请检查该插件设置中「Add to command」是否开启。";
  }
  // Windows 上最常见：Terminal 插件的 pythonExecutable 默认是 python3，而 Windows 没有这个命令，
  // resizer 以 9009（命令未找到）退出，终端起不来。
  // 注意：该插件的设置界面并没有「Python 可执行文件」这个字段，只能改原始 JSON，所以首选建议是换终端模式
  if (getRuntimePlatform() === "win32") {
    return "终端已打开但未能就绪。Windows 上通常是 Terminal 插件依赖的 Python 找不到（表现为「终端缩放器意外退出：9009」）。最快的解决办法：把上方「终端模式」改为「系统终端」，该模式不需要 Python。";
  }
  return "终端已打开但未能就绪，请稍后重试，或改用「系统终端」模式。";
}

function getNodeRequire(): ((name: string) => unknown) | null {
  try {
    const globalRequire = (globalThis as unknown as { require?: (name: string) => unknown }).require;
    return globalRequire ?? (eval("require") as (name: string) => unknown);
  } catch {
    return null;
  }
}

function getNodeChildProcess(): ChildProcessLike | null {
  const req = getNodeRequire();
  if (!req) return null;
  try {
    return req("child_process") as ChildProcessLike;
  } catch {
    return null;
  }
}

interface NotePromptValue {
  title: string;
  body: string;
}

// 一条待写入完成账本的候选记录。采集阶段产出，确认后才落盘
interface LedgerCandidate {
  source: string;        // 聚焦 / 跟进 / 也许 / 日志
  text: string;
  dateKey: string;       // 完成日期
  fromLabel: string;     // 来源展示名
  fromPath: string;      // 来源文件路径
  targetPath: string;    // 将写入的账本文件
  line: string;          // 最终写入的整行（含去重标记）
  legacyTags: string[];  // 兼容旧版去重标记
}

// 同步确认清单：写入完成账本前，先让用户逐条过一遍
class SyncPreviewModal extends Modal {
  private candidates: LedgerCandidate[];
  private selected: Set<number>;
  private onConfirm: (chosen: LedgerCandidate[]) => void | Promise<void>;
  private onOpenSource: (path: string) => void | Promise<void>;
  private confirmBtn!: HTMLButtonElement;

  constructor(
    app: App,
    candidates: LedgerCandidate[],
    onConfirm: (chosen: LedgerCandidate[]) => void | Promise<void>,
    onOpenSource: (path: string) => void | Promise<void>
  ) {
    super(app);
    this.candidates = candidates;
    this.selected = new Set(candidates.map((_, i) => i)); // 默认全选
    this.onConfirm = onConfirm;
    this.onOpenSource = onOpenSource;
  }

  onOpen() {
    this.modalEl.addClass("act-sync-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("act-modal");
    contentEl.createEl("h2", { text: `待同步 ${this.candidates.length} 条完成记录` });

    const targets = [...new Set(this.candidates.map((c) => c.targetPath))];
    contentEl.createDiv({
      cls: "act-modal-helper",
      text: targets.length === 1
        ? `将写入：${targets[0]}`
        : `将写入 ${targets.length} 个账本文件：${targets.join("、")}`
    });

    const toolbar = contentEl.createDiv({ cls: "act-sync-toolbar" });
    const selectAll = toolbar.createEl("button", { text: "全选", cls: "act-sync-btn", attr: { type: "button" } });
    const selectNone = toolbar.createEl("button", { text: "全不选", cls: "act-sync-btn", attr: { type: "button" } });

    const listEl = contentEl.createDiv({ cls: "act-sync-list" });
    const rowChecks: HTMLInputElement[] = [];

    // 按来源分组展示，同组内按完成日期升序
    const groups = new Map<string, number[]>();
    this.candidates.forEach((c, i) => {
      const bucket = groups.get(c.source) ?? [];
      bucket.push(i);
      groups.set(c.source, bucket);
    });

    for (const [source, indexes] of groups) {
      const groupEl = listEl.createDiv({ cls: "act-sync-group" });
      groupEl.createDiv({ cls: "act-sync-group-title", text: `${source}  ·  ${indexes.length} 条` });
      indexes.sort((a, b) => this.candidates[a].dateKey.localeCompare(this.candidates[b].dateKey));

      for (const i of indexes) {
        const candidate = this.candidates[i];
        const row = groupEl.createDiv({ cls: "act-sync-row" });
        const check = row.createEl("input", { type: "checkbox", cls: "act-sync-check" });
        check.checked = true;
        check.addEventListener("change", () => {
          if (check.checked) this.selected.add(i);
          else this.selected.delete(i);
          this.updateConfirmLabel();
        });
        rowChecks.push(check);

        const main = row.createDiv({ cls: "act-sync-row-main" });
        main.createDiv({ text: candidate.text, cls: "act-sync-row-text" });
        const meta = main.createDiv({ cls: "act-sync-row-meta" });
        meta.createSpan({ text: candidate.dateKey, cls: "act-sync-row-date" });
        if (candidate.fromPath) {
          const link = meta.createEl("a", { text: candidate.fromLabel, cls: "act-sync-row-from", href: "#" });
          link.addEventListener("click", (e) => {
            e.preventDefault();
            void this.onOpenSource(candidate.fromPath);
          });
        } else {
          meta.createSpan({ text: candidate.fromLabel, cls: "act-sync-row-from is-external" });
        }
      }
    }

    const setAll = (value: boolean) => {
      this.selected = value ? new Set(this.candidates.map((_, i) => i)) : new Set();
      for (const check of rowChecks) check.checked = value;
      this.updateConfirmLabel();
    };
    selectAll.addEventListener("click", () => setAll(true));
    selectNone.addEventListener("click", () => setAll(false));

    const footer = contentEl.createDiv({ cls: "act-sync-footer" });
    this.confirmBtn = footer.createEl("button", { cls: "act-sync-confirm mod-cta", attr: { type: "button" } });
    this.updateConfirmLabel();
    this.confirmBtn.addEventListener("click", async () => {
      const chosen = this.candidates.filter((_, i) => this.selected.has(i));
      this.close();
      await this.onConfirm(chosen);
    });
    const cancelBtn = footer.createEl("button", { text: "取消", cls: "act-sync-btn", attr: { type: "button" } });
    cancelBtn.addEventListener("click", () => this.close());
  }

  private updateConfirmLabel() {
    const count = this.selected.size;
    this.confirmBtn.setText(count > 0 ? `写入 ${count} 条` : "未选择任何条目");
    this.confirmBtn.disabled = count === 0;
  }

  onClose() {
    this.contentEl.empty();
  }
}

class NotePromptModal extends Modal {
  private titleText: string;
  private titlePlaceholder: string;
  private bodyPlaceholder: string;
  private draft: NotePromptValue;
  private onSubmit: (value: NotePromptValue) => void | Promise<void>;
  private onDraftChange: (value: NotePromptValue) => void | Promise<void>;
  private onDraftClear: () => void | Promise<void>;
  private titleInputEl!: HTMLInputElement;
  private bodyInputEl!: HTMLTextAreaElement;
  private draftSaveTimer: number | null = null;
  private submitted = false;

  constructor(
    app: App,
    title: string,
    titlePlaceholder: string,
    bodyPlaceholder: string,
    draft: NotePromptValue,
    onDraftChange: (value: NotePromptValue) => void | Promise<void>,
    onDraftClear: () => void | Promise<void>,
    onSubmit: (value: NotePromptValue) => void | Promise<void>
  ) {
    super(app);
    this.titleText = title;
    this.titlePlaceholder = titlePlaceholder;
    this.bodyPlaceholder = bodyPlaceholder;
    this.draft = draft;
    this.onDraftChange = onDraftChange;
    this.onDraftClear = onDraftClear;
    this.onSubmit = onSubmit;
  }

  onOpen() {
    this.modalEl.addClass("act-note-modal");
    this.contentEl.empty();
    this.contentEl.addClass("act-modal");
    this.contentEl.createEl("h2", { text: this.titleText });
    this.titleInputEl = this.contentEl.createEl("input", { type: "text", placeholder: this.titlePlaceholder, cls: "act-input" });
    this.bodyInputEl = this.contentEl.createEl("textarea", { placeholder: this.bodyPlaceholder, cls: "act-input act-textarea" });
    this.titleInputEl.value = this.draft.title;
    this.bodyInputEl.value = this.draft.body;
    this.titleInputEl.addEventListener("input", () => this.scheduleDraftSave());
    this.bodyInputEl.addEventListener("input", () => this.scheduleDraftSave());
    this.titleInputEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        this.bodyInputEl.focus();
      }
      if (event.key === "Escape") this.close();
    });
    this.bodyInputEl.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") void this.submit();
      if (event.key === "Escape") this.close();
    });
    const actions = this.contentEl.createDiv({ cls: "act-modal-actions" });
    new ButtonComponent(actions).setButtonText("取消").onClick(() => this.close());
    new ButtonComponent(actions).setButtonText("确定").setCta().onClick(() => void this.submit());
    this.titleInputEl.focus();
  }

  onClose() {
    if (this.draftSaveTimer !== null) {
      window.clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
    }
    if (!this.submitted && this.titleInputEl && this.bodyInputEl) void this.saveDraftNow();
  }

  private currentValue(): NotePromptValue {
    return {
      title: this.titleInputEl.value,
      body: this.bodyInputEl.value
    };
  }

  private scheduleDraftSave() {
    if (this.draftSaveTimer !== null) window.clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = window.setTimeout(() => {
      this.draftSaveTimer = null;
      void this.saveDraftNow();
    }, 350);
  }

  private async saveDraftNow() {
    await this.onDraftChange(this.currentValue());
  }

  private async submit() {
    const title = this.titleInputEl.value.trim();
    const body = this.bodyInputEl.value.trim();
    if (!title) {
      new Notice("标题不能为空");
      return;
    }
    try {
      await this.onSubmit({
        ...this.currentValue(),
        title,
        body
      });
      this.submitted = true;
      await this.onDraftClear();
      this.close();
    } catch (error) {
      console.error("Failed to save note prompt", error);
      new Notice("保存失败，请查看开发者控制台");
    }
  }
}

class ActWorkspaceView extends ItemView {
  private plugin: ActWorkspacePlugin;
  private activeTab: MainTab = "focus";
  private selectedProgressTaskPath = "";
  private focusActionFolder: "focus" | "active" | "maybe" = "focus";
  private get progressDrafts() { return this.plugin.settings.progressDrafts; }
  private get F() { return this.plugin.settings.folders; }
  private renderTimer: number | null = null;
  private isRendering = false;
  private renderQueued = false;
  // 重复行动项索引：每次渲染重建一次，Today 和 Action 页共用
  private dupIndex = new Map<string, { path: string; title: string }[]>();

  constructor(leaf: WorkspaceLeaf, plugin: ActWorkspacePlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "ACT 工作台"; }
  getIcon() { return "layout-dashboard"; }

  private refreshIntervalId: number | null = null;

  async onOpen() {
    this.renderStartupPlaceholder();
    this.requestRender(STARTUP_RENDER_DELAY_MS);
    this.startRefreshInterval();
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (file instanceof TFile && this.isWatchedPath(file.path)) this.requestRender();
    }));
    this.registerEvent(this.app.vault.on("create", (file) => {
      if (this.isWatchedPath(file.path)) this.requestRender();
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (this.isWatchedPath(file.path)) this.requestRender();
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (this.isWatchedPath(file.path) || this.isWatchedPath(oldPath)) this.requestRender();
    }));
  }

  async onClose() {
    if (this.renderTimer !== null) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    this.stopRefreshInterval();
  }

  startRefreshInterval() {
    this.stopRefreshInterval();
    const seconds = this.plugin.settings.refreshInterval;
    if (seconds <= 0) return;
    this.refreshIntervalId = window.setInterval(() => {
      // 用户正在工作台内的输入框中打字时跳过本次刷新，避免焦点被夺走
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        this.containerEl.contains(active) &&
        (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement)
      ) return;
      void this.render();
    }, seconds * 1000);
  }

  private stopRefreshInterval() {
    if (this.refreshIntervalId !== null) {
      window.clearInterval(this.refreshIntervalId);
      this.refreshIntervalId = null;
    }
  }

  private isDailyLedger(): boolean {
    return this.plugin.isDailyLogTheLedger();
  }

  // 工作台展示的所有数据源都要触发重渲染，否则在编辑器里勾一个复选框，面板不会更新
  private isWatchedPath(path: string): boolean {
    // 自定义账本可能落在任意路径，单独按精确路径匹配
    if (path === this.plugin.resolveCompletedLogPath(new Date())) return true;
    return [this.F.cycle, this.F.weekly, this.F.daily, this.F.focusAction, this.F.activeAction, this.F.maybeAction]
      .some((folder) => isUnderFolder(path, folder));
  }

  private requestRender(delay = RENDER_DEBOUNCE_MS) {
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      void this.render();
    }, delay);
  }

  private renderStartupPlaceholder() {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass("act-root");
    const quotes = [
      "看清全局，推进一步。",
      "行动 · 知识 · 方向，正在就位...",
      "今天，从这里开始。",
      "少即是多，完成即开始。"
    ];
    const now = new Date();
    const weekday = ["日", "一", "二", "三", "四", "五", "六"][now.getDay()];
    const dateStr = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())}`;
    const weekId = formatWeekId(now);

    const wrap = container.createDiv({ cls: "act-startup" });

    const brand = wrap.createDiv({ cls: "act-startup-brand" });
    brand.createSpan({ text: "A", cls: "act-startup-letter" });
    brand.createSpan({ text: "C", cls: "act-startup-letter" });
    brand.createSpan({ text: "T", cls: "act-startup-letter" });

    wrap.createDiv({ text: "工作台", cls: "act-startup-label" });

    const meta = wrap.createDiv({ cls: "act-startup-meta" });
    meta.createSpan({ text: `${dateStr}  星期${weekday}` });
    meta.createSpan({ text: "·", cls: "act-startup-dot" });
    meta.createSpan({ text: weekId });

    wrap.createDiv({ text: quotes[Math.floor(Math.random() * quotes.length)], cls: "act-startup-quote" });

    const bar = wrap.createDiv({ cls: "act-startup-bar" });
    bar.createDiv({ cls: "act-startup-bar-fill" });
  }

  async render() {
    if (this.isRendering) {
      this.renderQueued = true;
      return;
    }
    this.isRendering = true;
    try {
      const container = this.containerEl.children[1] as HTMLElement;
      container.empty();
      container.addClass("act-root");

      this.renderOverview(container);
      this.renderMainTabs(container);

      if (this.activeTab === "focus" || this.activeTab === "action") await this.buildDuplicateIndex();

      const body = container.createDiv({ cls: "act-tab-body" });
      if (this.activeTab === "focus") await this.renderFocusTab(body);
      if (this.activeTab === "action") await this.renderActionTab(body);
      if (this.activeTab === "time") await this.renderTimeTab(body);
    } finally {
      this.isRendering = false;
      if (this.renderQueued) {
        this.renderQueued = false;
        this.requestRender();
      }
    }
  }


  private renderOverview(container: HTMLElement) {
    const card = container.createDiv({ cls: "act-overview" });
    const toolbar = card.createDiv({ cls: "act-ov-toolbar" });

    const header = toolbar.createDiv({ cls: "act-ov-skill-header" });
    header.createSpan({ text: "常用技能", cls: "act-ov-skill-title" });
    header.createSpan({ text: "一键唤起 AI Agent，让笔记自己思考", cls: "act-ov-skill-desc" });

    const skills = toolbar.createDiv({ cls: "act-ov-skills" });
    const skillItems = this.plugin.settings.skillItems.length > 0 ? this.plugin.settings.skillItems : QUICK_SKILLS;
    for (const item of skillItems) {
      const chip = skills.createEl("button", {
        text: item.label,
        cls: "act-ov-skill",
        attr: { title: `运行 Skill：${item.skill}` }
      });
      chip.addEventListener("click", () => this.plugin.openSkillInTerminal(item.skill));
    }
  }

  private renderMainTabs(container: HTMLElement) {
    const tabs = container.createDiv({ cls: "act-tabs" });
    this.tabButton(tabs, "focus", "🎯", "Today", "聚焦");
    this.tabButton(tabs, "action", "⚡", "Action", "行动");
    this.tabButton(tabs, "time", "🧭", "Time", "方向");
  }

  private tabButton(container: HTMLElement, mode: MainTab, icon: string, en: string, zh: string) {
    const button = container.createEl("button", { cls: `act-tab ${this.activeTab === mode ? "is-active" : ""}` });
    button.createSpan({ text: icon, cls: "act-tab-icon" });
    button.createSpan({ text: `${en} · ${zh}`, cls: "act-tab-label" });
    button.addEventListener("click", () => this.setTab(mode));
  }

  private async setTab(mode: MainTab) {
    this.activeTab = mode;
    await this.render();
  }

  private async renderFocusTab(container: HTMLElement) {
    await this.renderTodayFocus(container);

    const grid = container.createDiv({ cls: "act-panel-grid" });
    const main = grid.createDiv({ cls: "act-panel-main" });
    const side = grid.createDiv({ cls: "act-panel-side" });

    await this.renderFocusActions(main);
    await this.renderTodayCompleted(side);
  }

  // 今日重点：原样显示今日日志「## 今日重点」段；日志还没建就提示「还没开场」
  private async renderTodayFocus(container: HTMLElement) {
    const dailyPath = `${this.F.daily}/${formatDailyDate(new Date())}.md`;
    const file = this.app.vault.getAbstractFileByPath(dailyPath);
    const card = container.createDiv({ cls: "act-today-focus" });
    const head = card.createDiv({ cls: "act-today-focus-head" });
    head.createSpan({ text: "今日重点", cls: "act-today-focus-title" });
    const dailyBtn = head.createEl("button", { text: "今日日志", cls: "act-small-action", attr: { type: "button" } });
    dailyBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      void this.plugin.openOrCreateDaily(dailyPath);
    });

    if (!(file instanceof TFile)) {
      card.createDiv({ text: "还没开场", cls: "act-today-focus-empty" });
      return;
    }
    const focus = extractDailyFocus(await this.app.vault.cachedRead(file));
    card.addClass("is-clickable");
    card.setAttribute("title", "点击打开今日日志");
    card.addEventListener("click", () => void this.plugin.openPath(dailyPath));
    if (!focus) {
      card.createDiv({ text: "今日重点还没写", cls: "act-today-focus-empty" });
      return;
    }
    card.createDiv({ text: focus, cls: "act-today-focus-body" });
  }

  // 同一条未完成行动项出现在两篇及以上任务笔记里 → 记下来，行旁标「⚠ 重复」
  private async buildDuplicateIndex() {
    const index = new Map<string, { path: string; title: string }[]>();
    const prefixes = [this.F.focusAction, this.F.activeAction, this.F.maybeAction].map((p) => `${p}/`);
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!prefixes.some((prefix) => file.path.startsWith(prefix))) continue;
      const content = await this.app.vault.cachedRead(file);
      if (!parseFrontmatterAction(content).tags.includes("a-任务笔记")) continue;
      const keys = new Set<string>();
      for (const item of parseMarkedActions(content)) {
        if (item.done) continue;
        const key = normalizeActionKey(item.text);
        if (key) keys.add(key);
      }
      for (const key of keys) {
        const bucket = index.get(key) ?? [];
        bucket.push({ path: file.path, title: file.basename });
        index.set(key, bucket);
      }
    }
    this.dupIndex = index;
  }

  private appendDuplicateBadge(row: HTMLElement, rawText: string, selfPath: string) {
    const others = (this.dupIndex.get(normalizeActionKey(rawText)) ?? []).filter((entry) => entry.path !== selfPath);
    if (others.length === 0) return;
    row.createSpan({
      text: "⚠ 重复",
      cls: "act-dup-badge",
      attr: { title: `也出现在：${others.map((entry) => entry.title).join("、")}` }
    });
  }

  // 「N 天没进展」标记：≤7 天灰、8–14 天橙、>14 天红；暂停搁置 / 已完成不标色。点击弹菜单改状态
  private renderStaleBadge(container: HTMLElement, filePath: string, tags: string[], lastActivity: number) {
    const days = daysSince(lastActivity);
    const status = this.getStatusCss(tags);
    let level = "is-fresh";
    if (status === "paused" || status === "done") level = "is-muted";
    else if (days > 14) level = "is-stale";
    else if (days > 7) level = "is-warn";
    const badge = container.createSpan({
      text: days === 0 ? "今天有进展" : `${days} 天没进展`,
      cls: `act-stale-badge ${level}`,
      attr: { role: "button", title: "点击修改状态" }
    });
    badge.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const menu = new Menu();
      for (const s of ActWorkspaceView.ACTION_STATUSES) {
        menu.addItem((item) => {
          item.setTitle(s.label).setChecked(status === s.css).onClick(async () => {
            if (status !== s.css) await this.setActionStatus(filePath, s.tag);
            await this.render();
          });
        });
      }
      menu.showAtMouseEvent(event);
    });
  }

  private async renderFocusActions(container: HTMLElement) {
    const tabs: { id: "focus" | "active" | "maybe"; label: string; folder: string }[] = [
      { id: "focus", label: "聚焦承诺", folder: this.F.focusAction },
      { id: "active", label: "活跃跟进", folder: this.F.activeAction },
      { id: "maybe", label: "将来也许", folder: this.F.maybeAction }
    ];
    const current = tabs.find((t) => t.id === this.focusActionFolder) ?? tabs[0];

    const section = container.createDiv({ cls: "act-section" });
    section.setAttribute("data-label", "任务清单 · 今日");

    const tabBar = section.createDiv({ cls: "act-section-tabs" });
    for (const tab of tabs) {
      const btn = tabBar.createEl("button", { text: tab.label, cls: `act-section-tab ${tab.id === this.focusActionFolder ? "is-active" : ""}`, attr: { type: "button" } });
      btn.addEventListener("click", () => {
        this.focusActionFolder = tab.id;
        this.render();
      });
    }
    const infoTrigger = tabBar.createDiv({ cls: "act-info-trigger" });
    const infoIcon = infoTrigger.createSpan({ cls: "act-info-icon" });
    setIcon(infoIcon, "info");
    const popup = infoTrigger.createDiv({ cls: "act-info-popup" });
    popup.createDiv({ text: "数据来源", cls: "act-info-heading" });
    popup.createDiv({ text: current.folder, cls: "act-info-text" });
    popup.createDiv({ text: "显示规则", cls: "act-info-heading" });
    popup.createDiv({ text: "仅显示带 #a-任务笔记 标签的笔记。行动项读取 ## 下步行动（或 ## 行动清单）区块中的复选框：带 ! 或 ！ 的排在前面（! = 一般，!! = 重要，!!! = 最优先），不带 ! 的也会显示，灰色、排在后面。可在设置中隐藏已完成行动项，完成记录仍会进入「今日已完成」。标题旁的「N 天没进展」取自进展记录里最新一条的日期，点它可以改任务状态；同一条行动项出现在多篇任务笔记里会标「⚠ 重复」。", cls: "act-info-text" });
    popup.createDiv({ text: "新建规则", cls: "act-info-heading" });
    popup.createDiv({ text: "点击 + 按钮新建任务笔记，自动保存到当前所选文件夹。笔记自带 #a-任务笔记 标签和标准模板（下步行动 / 进展记录 / 背景目标）。", cls: "act-info-text" });

    const addBtn = tabBar.createEl("button", { text: "+", cls: "act-section-tab act-section-tab-add", attr: { type: "button" } });
    addBtn.addEventListener("click", () => this.createFocusTaskNote(current));
    const flomoBtn = tabBar.createEl("button", { text: "📥", cls: "act-section-tab act-section-tab-flomo", attr: { type: "button", "aria-label": "从 flomo 导入待办", title: "从 flomo 导入待办（和已有待办对照，重复的合并）" } });
    flomoBtn.addEventListener("click", () => this.plugin.importFlomoTodos());

    const folder = this.app.vault.getAbstractFileByPath(current.folder);
    if (!(folder instanceof TFolder)) {
      this.empty(section, "文件夹不存在");
      return;
    }

    const todayStr = formatDateOnly(new Date());
    let noteCount = 0;
    const allFiles: TFile[] = [];
    const collectFiles = (f: TFolder) => {
      for (const child of f.children) {
        if (child instanceof TFile && child.extension === "md") allFiles.push(child);
        else if (child instanceof TFolder) collectFiles(child);
      }
    };
    collectFiles(folder);
    for (const child of allFiles) {
      const content = await this.app.vault.cachedRead(child);
      const { tags, deadline } = parseFrontmatterAction(content);
      if (!tags.includes("a-任务笔记")) continue;
      const markedItems = parseMarkedActions(content);
      const pendingItems = markedItems.filter((item) => !item.done);
      const todayDoneItems = this.plugin.settings.hideCompletedTaskItems
        ? []
        : markedItems.filter((item) => item.done && item.doneDate === todayStr);
      const allDone = markedItems.length > 0 && pendingItems.length === 0;

      if (this.plugin.settings.hideCompletedNotes && pendingItems.length === 0 && todayDoneItems.length === 0) continue;

      noteCount++;
      const group = section.createDiv({ cls: `act-focus-action-group ${allDone ? "is-all-done" : ""}` });
      const head = group.createDiv({ cls: "act-focus-action-head" });
      const titleLink = head.createEl("a", { text: child.basename, cls: "act-focus-action-title", href: "#" });
      titleLink.addEventListener("click", (e) => { e.preventDefault(); this.plugin.openPath(child.path); });
      if (allDone) {
        head.createSpan({ text: "✓ 全部完成", cls: "act-focus-action-all-done" });
      }
      this.renderStaleBadge(head, child.path, tags, getLatestActivityTime(content, this.plugin.settings.progressLog.heading, child.stat.mtime));
      if (deadline) {
        const dl = formatDeadline(deadline);
        head.createSpan({ text: dl.text, cls: "act-focus-action-deadline" });
      }

      for (const item of pendingItems) {
        const row = group.createDiv({ cls: `act-focus-action-item${item.priority === 0 ? " is-p0" : ""}` });
        const check = row.createDiv({ cls: "act-focus-action-check", attr: { role: "button", "aria-label": "完成行动项", title: "完成行动项" } });
        check.createDiv();
        check.addEventListener("click", async (event) => {
          event.preventDefault();
          event.stopPropagation();
          await this.plugin.completeTaskActionItem(child.path, item.lineIndex);
          await this.render();
        });
        row.createSpan({ text: item.text, cls: "act-focus-action-text" });
        if (item.priority >= 3) row.createSpan({ text: "!!!", cls: "act-focus-action-priority is-p1" });
        else if (item.priority >= 2) row.createSpan({ text: "!!", cls: "act-focus-action-priority is-p2" });
        this.appendDuplicateBadge(row, item.text, child.path);
      }
      for (const item of todayDoneItems) {
        const row = group.createDiv({ cls: "act-focus-action-item is-done" });
        const check = row.createDiv({ cls: "act-focus-action-check" });
        check.createDiv();
        row.createSpan({ text: item.text, cls: "act-focus-action-text" });
        row.createSpan({ text: `✓ ${item.doneDate}`, cls: "act-focus-action-done-date" });
      }
    }
    if (noteCount === 0) {
      this.empty(section, "当前文件夹暂无未完成行动项");
    }

  }

  private async renderTodayCompleted(container: HTMLElement) {
    const section = this.section(container, "今日已完成", "聚焦 · 完成");
    // 打开 / 刷新时静默把今天 ✅ 的行动项汇入账本，再读账本显示
    await this.plugin.autoSyncTodayCompleted();
    const today = new Date();
    const todayStr = formatDateOnly(today);
    // 读取目标跟随「完成记录汇聚位置」设置，不再硬编码周记
    const ledgerPath = this.plugin.resolveCompletedLogPath(today);

    const btnGroup = section.createDiv({ cls: "act-action-btn-group" });
    const openBtn = btnGroup.createEl("button", { text: "打开账本", cls: "act-small-action", attr: { type: "button" } });
    openBtn.addEventListener("click", async () => {
      await this.plugin.ensureCompletedLogFileForDate(today);
      await this.plugin.openPath(ledgerPath);
    });
    const syncBtn = btnGroup.createEl("button", { text: "任务更新", cls: "act-small-action is-sync-accent", attr: { type: "button" } });
    syncBtn.addEventListener("click", async () => {
      syncBtn.disabled = true;
      try {
        await this.plugin.reviewAndCommitCandidates(await this.plugin.collectPendingCandidates(), () => this.render());
      } catch (error) {
        console.error("任务更新失败", error);
        new Notice(`同步失败：${error instanceof Error ? error.message : String(error)}`);
      } finally {
        syncBtn.disabled = false;
      }
    });

    const sources = ["行动文件夹勾选", this.isDailyLedger() ? null : "日志内勾选"]
      .filter((s): s is string => s !== null)
      .join(" / ");
    this.sectionInfo(section, {
      source: ledgerPath,
      rule: `只读完成账本（${this.plugin.describeCompletedLogTarget()}），汇聚位置可在设置 → 行动 → 完成记录中修改。来源：${sources}。今天 ✅ 的行动项打开或刷新时会自动汇入；历史遗漏的点「任务更新」手动补录。${this.isDailyLedger() ? "当前账本就是日志本身，故不再做日志提炼。" : ""}来源标签：聚焦/跟进/也许：→ 对应行动来源；日志：→ 日志；其他 → 计划。`
    });

    const completed: { text: string; source: string }[] = [];

    const ledgerFile = this.app.vault.getAbstractFileByPath(ledgerPath);
    if (ledgerFile instanceof TFile) {
      // 直读单个账本文件：同步刚写完就重渲染，cachedRead 可能还是旧内容
      const content = await this.app.vault.read(ledgerFile);
      // 账本是今日日志时，文件本身已限定日期：手动打勾的行不带 ✅ 日期，也要算今天
      const dateAgnostic = this.isDailyLedger();
      for (const line of content.split("\n")) {
        if (/^\s*-\s*\[x\]/i.test(line) && (dateAgnostic || line.includes(todayStr))) {
          let text = line.replace(/^\s*-\s*\[x\]\s*/i, "").replace(/<!--.*?-->/g, "").replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/, "").trim();
          const isDaily = /^日志[：:]/.test(text);
          const actionMatch = text.match(/^(聚焦|跟进|也许)[：:]/);
          if (isDaily) {
            text = text.replace(/^日志[：:]/, "").trim();
            completed.push({ text, source: "日志" });
          } else if (actionMatch) {
            text = text.replace(/^(?:聚焦|跟进|也许)[：:]/, "").trim();
            completed.push({ text, source: actionMatch[1] });
          } else {
            completed.push({ text, source: "计划" });
          }
        }
      }
    }

    if (completed.length === 0) {
      this.empty(section, "今天还没有完成记录");
      return;
    }

    section.createDiv({ text: `今日完成 ${completed.length} 项`, cls: "act-hint" });
    const sourceClsMap: Record<string, string> = { "计划": "is-plan", "聚焦": "is-focus", "跟进": "is-active", "也许": "is-maybe", "日志": "is-daily" };
    for (const item of completed) {
      const row = section.createDiv({ cls: "act-completed-row" });
      row.createSpan({ text: "✓", cls: "act-completed-check" });
      row.createSpan({ text: item.text, cls: "act-completed-text" });
      row.createSpan({ text: item.source, cls: `act-completed-source ${sourceClsMap[item.source] ?? ""}` });
    }
  }

  private static ACTION_STATUSES = [
    { tag: "a-推进中", label: "推进中", css: "active" },
    { tag: "a-等待中", label: "等待中", css: "waiting" },
    { tag: "a-暂停搁置", label: "暂停搁置", css: "paused" },
    { tag: "a-已完成", label: "已完成", css: "done" }
  ];

  private getStatusCss(tags: string[]): string {
    for (const s of ActWorkspaceView.ACTION_STATUSES) {
      if (tags.includes(s.tag)) return s.css;
    }
    return "none";
  }

  private getActionStatus(task: ActionTask): string {
    return this.getStatusCss(task.tags);
  }

  private async setActionStatus(filePath: string, newTag: string) {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    const statusTags = ActWorkspaceView.ACTION_STATUSES.map((s) => s.tag);
    await this.app.vault.process(file, (content) => {
      const fmMatch = content.match(/^(---\n)([\s\S]*?)(\n---)/);
      if (!fmMatch) return content;
      const before = fmMatch[1];
      let fm = fmMatch[2];
      const after = fmMatch[3];
      const rest = content.slice(fmMatch[0].length);
      const tagsBlock = fm.match(/^(tags:\s*\n)((?:[ \t]+-[^\n]*\n?)*)/m);
      if (!tagsBlock) {
        fm += `\ntags:\n  - ${newTag}\n`;
        return before + fm + after + rest;
      }
      let tagLines = tagsBlock[2].split("\n").filter((l) => l.trim());
      tagLines = tagLines.filter((l) => { const t = l.replace(/^[ \t]+-\s*/, "").trim(); return !statusTags.includes(t); });
      if (newTag) tagLines.push(`  - ${newTag}`);
      fm = fm.replace(tagsBlock[0], tagsBlock[1] + tagLines.join("\n") + (tagLines.length ? "\n" : ""));
      return before + fm + after + rest;
    });
    new Notice(`状态已更新为 ${newTag || "无"}`);
  }

  private async renderActionTab(container: HTMLElement) {
    const tasks = (await this.parseActionTasks()).sort((a, b) => {
      const folderOrder = a.folder.localeCompare(b.folder);
      if (folderOrder !== 0) return folderOrder;
      const aDate = parseDeadlineDate(a.deadline)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bDate = parseDeadlineDate(b.deadline)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      return aDate - bDate || a.title.localeCompare(b.title, "zh-CN");
    });

    if (!this.selectedProgressTaskPath || !tasks.some((task) => task.filePath === this.selectedProgressTaskPath)) {
      this.selectedProgressTaskPath = tasks[0]?.filePath ?? "";
    }

    const grid = container.createDiv({ cls: "act-panel-grid act-action-grid" });
    const list = grid.createDiv({ cls: "act-panel-side" });
    const detail = grid.createDiv({ cls: "act-panel-main" });

    this.renderActionTaskList(list, tasks);

    const selectedTask = tasks.find((task) => task.filePath === this.selectedProgressTaskPath);
    if (selectedTask) await this.renderProgressDetail(detail, selectedTask);
    else this.empty(detail, "先创建一个任务笔记");
  }

  private renderActionTaskList(container: HTMLElement, tasks: ActionTask[]) {
    const headerRow = container.createDiv({ cls: "act-action-list-header" });
    headerRow.createEl("h2", { text: "任务列表", cls: "act-section-title" });
    const flomoBtn = headerRow.createEl("button", { cls: "act-action-add-btn act-action-flomo-btn", attr: { type: "button", "aria-label": "从 flomo 导入待办", title: "从 flomo 导入待办（和已有待办对照，重复的合并）" } });
    setIcon(flomoBtn, "inbox");
    flomoBtn.addEventListener("click", () => this.plugin.importFlomoTodos());
    const addBtn = headerRow.createEl("button", { cls: "act-action-add-btn", attr: { type: "button", "aria-label": "新建任务笔记" } });
    setIcon(addBtn, "plus");
    addBtn.addEventListener("click", () => this.createActionTaskNote());
    this.sectionInfo(headerRow, {
      source: `${this.F.focusAction} 与 ${this.F.activeAction} 下的 Markdown 文件`,
      rule: "仅显示 tags 包含 a-任务笔记 的笔记，资料笔记不会出现。按文件夹分组（聚焦承诺 / 活跃跟进），组内按执行状态排序：推进中 → 等待中 → 未标记 → 暂停搁置。已完成任务隐藏。每篇笔记旁的「N 天没进展」取自进展记录最新一条的日期（≤7 天灰、8–14 天橙、>14 天红），点它可改状态。",
      props: [
        { name: "tags: a-任务笔记", desc: "必须有此标签才会显示在列表中" },
        { name: "tags: a-推进中", desc: "正在推进的任务" },
        { name: "tags: a-等待中", desc: "等待外部条件的任务" },
        { name: "tags: a-暂停搁置", desc: "暂时搁置的任务" },
        { name: "tags: a-已完成", desc: "已完成，自动隐藏" },
        { name: "t-deadline", desc: "截止日期，用于排序" }
      ]
    });

    const folders = [
      { id: "11", label: "聚焦承诺" },
      { id: "12", label: "活跃跟进" }
    ];

    for (const folder of folders) {
      const folderTasks = tasks.filter((t) => t.folder === folder.id && !t.tags.includes("a-已完成"));
      if (folderTasks.length === 0) continue;

      const folderHeader = container.createDiv({ cls: `act-action-folder is-folder-${folder.id}` });
      folderHeader.createSpan({ text: folder.label });
      folderHeader.createSpan({ text: `${folderTasks.length}`, cls: "act-action-group-count" });

      const statusOrder = [
        { css: "active", label: "推进中" },
        { css: "waiting", label: "等待中" },
        { css: "none", label: "" },
        { css: "paused", label: "暂停搁置" }
      ];

      const grouped = new Map<string, ActionTask[]>();
      for (const task of folderTasks) {
        const status = this.getActionStatus(task);
        if (!grouped.has(status)) grouped.set(status, []);
        grouped.get(status)!.push(task);
      }

      for (const s of statusOrder) {
        const items = grouped.get(s.css);
        if (!items || items.length === 0) continue;
        if (s.label) {
          const subHeader = container.createDiv({ cls: `act-action-status-label is-${s.css}` });
          subHeader.createSpan({ cls: `act-action-dot is-${s.css}` });
          subHeader.createSpan({ text: s.label });
        }
        for (const task of items) {
          const active = task.filePath === this.selectedProgressTaskPath;
          const btn = container.createEl("button", { cls: `act-action-task-btn ${active ? "is-active" : ""}`, attr: { type: "button" } });
          btn.createSpan({ text: task.title, cls: "act-action-task-name" });
          this.renderStaleBadge(btn, task.filePath, task.tags, task.lastActivityAt);
          btn.addEventListener("click", async () => {
            this.selectedProgressTaskPath = task.filePath;
            await this.render();
          });
        }
      }
    }

    const doneCount = tasks.filter((t) => t.tags.includes("a-已完成")).length;
    if (doneCount > 0) {
      container.createDiv({ text: `${doneCount} 个已完成任务已隐藏`, cls: "act-action-done-hint" });
    }
  }

  private createActionTaskNote() {
    const folderChoices = [
      { path: this.F.focusAction, label: "聚焦承诺", desc: "重要且需要持续推进的核心任务" },
      { path: this.F.activeAction, label: "活跃跟进", desc: "需要关注但非最高优先级的任务" },
      { path: this.F.maybeAction, label: "将来也许", desc: "未来可能做、当前不推进的事项" }
    ];
    const modal = new Modal(this.app);
    modal.titleEl.setText("新建任务笔记");
    const body = modal.contentEl;
    body.createDiv({ text: "选择任务所属文件夹：", cls: "act-folder-choice-hint" });
    for (const choice of folderChoices) {
      const btn = body.createEl("button", { cls: "act-folder-choice-btn", attr: { type: "button" } });
      btn.createDiv({ text: choice.label, cls: "act-folder-choice-label" });
      btn.createDiv({ text: choice.desc, cls: "act-folder-choice-desc" });
      btn.addEventListener("click", () => {
        modal.close();
        this.plugin.openNotePrompt(
          "action-task",
          `新建任务 · ${choice.label}`,
          "任务标题",
          "补充背景、目标或约束...",
          async ({ title, body: noteBody }) => {
            const path = `${choice.path}/${safeFileName(title)}.md`;
            const content = await this.plugin.buildTaskNoteContent(noteBody);
            await this.app.vault.create(path, content);
            this.selectedProgressTaskPath = path;
            await this.render();
            await this.plugin.openPathInSide(path);
          }
        );
      });
    }
    modal.open();
  }

  private createFocusTaskNote(tab: { id: string; label: string; folder: string }) {
    this.plugin.openNotePrompt(
      "action-task",
      `新建任务 · ${tab.label}`,
      "任务标题",
      "补充背景、目标或约束...",
      async ({ title, body: noteBody }) => {
        const path = `${tab.folder}/${safeFileName(title)}.md`;
        const content = await this.plugin.buildTaskNoteContent(noteBody);
        await this.app.vault.create(path, content);
        await this.render();
        await this.plugin.openPathInSide(path);
      }
    );
  }

  private async renderProgressDetail(container: HTMLElement, task: ActionTask) {
    const file = this.app.vault.getAbstractFileByPath(task.filePath);
    if (!(file instanceof TFile)) {
      this.empty(container, "任务笔记不存在");
      return;
    }
    const content = await this.app.vault.cachedRead(file);
    const entries = extractProgressEntries(content, this.plugin.settings.progressLog.heading);

    const head = container.createDiv({ cls: "act-progress-head" });
    const titleWrap = head.createDiv({ cls: "act-progress-head-text" });
    titleWrap.createDiv({ text: task.title, cls: "act-progress-title" });
    const headMeta = titleWrap.createDiv({ cls: "act-progress-head-meta" });
    headMeta.createSpan({ text: task.folder === "11" ? "聚焦承诺" : "活跃跟进" });
    if (task.deadline) {
      const dl = parseDeadlineDate(task.deadline);
      if (dl) {
        const daysLeft = Math.ceil((dl.getTime() - Date.now()) / 86400000);
        const urgency = daysLeft < 0 ? `已逾期 ${-daysLeft} 天` : daysLeft <= 7 ? `还剩 ${daysLeft} 天` : `截止 ${task.deadline}`;
        const cls = daysLeft < 0 ? "is-overdue" : daysLeft <= 7 ? "is-urgent" : "";
        headMeta.createSpan({ text: urgency, cls: `act-deadline-hint ${cls}` });
      } else {
        headMeta.createSpan({ text: `截止 ${task.deadline}` });
      }
    }
    if (task.priority) headMeta.createSpan({ text: `P${task.priority}` });
    if (task.aiNote) headMeta.createSpan({ text: task.aiNote, cls: "act-head-remark" });
    const open = head.createEl("button", { text: "打开原笔记", cls: "act-progress-open", attr: { type: "button" } });
    open.addEventListener("click", () => this.plugin.openPath(task.filePath));

    const statusBar = container.createDiv({ cls: "act-status-switcher" });
    statusBar.createDiv({ text: "执行状态", cls: "act-status-switcher-label act-section-title" });
    this.sectionInfo(statusBar, {
      source: "任务笔记 frontmatter → tags 属性",
      rule: "点击状态标签切换任务的执行状态（写入 frontmatter tags）。再次点击当前状态可清除。状态与文件夹正交：文件夹管承诺程度，标签管当前进度。",
      props: [
        { name: "a-推进中", desc: "正在推进执行" },
        { name: "a-等待中", desc: "等待外部条件（别人回复、资源就位等）" },
        { name: "a-暂停搁置", desc: "暂时搁置，不紧急" },
        { name: "a-已完成", desc: "已完成，从列表隐藏" }
      ]
    });
    const currentStatus = this.getActionStatus(task);
    for (const s of ActWorkspaceView.ACTION_STATUSES) {
      const chip = statusBar.createEl("button", { text: s.label, cls: `act-status-chip is-${s.css} ${currentStatus === s.css ? "is-current" : ""}`, attr: { type: "button" } });
      chip.addEventListener("click", async () => {
        if (currentStatus === s.css) {
          await this.setActionStatus(task.filePath, "");
        } else {
          await this.setActionStatus(task.filePath, s.tag);
        }
        await this.render();
      });
    }

    // --- 记录进展（输入框）---
    const editor = container.createDiv({ cls: "act-workbench-editor" });
    editor.createDiv({ text: "记录进展", cls: "act-workbench-editor-title act-section-title" });
    this.sectionInfo(editor, {
      source: `写入到任务笔记 → ${this.plugin.settings.progressLog.heading} 区块顶部`,
      rule: `选择类型后输入内容，保存后按「${this.plugin.settings.progressLog.format === "bullet-time" ? "项目符 + 时间" : "三级标题 + 时间"}」插入。非进展类型会以【类型】前缀写入，如【卡点】内容。`
    });
    const draft = this.progressDrafts[task.filePath] ?? { text: "", type: "进展" };
    let recordType = draft.type;
    let draftSaveTimer: number | null = null;
    const saveDraft = () => { this.progressDrafts[task.filePath] = draft; this.plugin.saveSettings(); };
    // 输入防抖：避免每敲一个键就写一次 data.json
    const saveDraftDebounced = () => {
      if (draftSaveTimer !== null) window.clearTimeout(draftSaveTimer);
      draftSaveTimer = window.setTimeout(() => {
        draftSaveTimer = null;
        saveDraft();
      }, 400);
    };
    const typeRow = editor.createDiv({ cls: "act-progress-type-row" });
    for (const type of ["进展", "判断", "卡点", "情绪", "下步行动"]) {
      const chip = typeRow.createEl("button", { text: type, cls: `act-progress-type ${type === recordType ? "is-active" : ""}`, attr: { type: "button" } });
      chip.addEventListener("click", () => {
        recordType = type;
        draft.type = type;
        saveDraft();
        typeRow.querySelectorAll(".act-progress-type").forEach((el) => el.removeClass("is-active"));
        chip.addClass("is-active");
      });
    }
    const inputRow = editor.createDiv({ cls: "act-workbench-input-row" });
    const input = inputRow.createEl("textarea", {
      cls: "act-progress-input",
      attr: { placeholder: "记录进展、判断、卡点...", rows: "4" }
    });
    input.value = draft.text;
    input.addEventListener("input", () => {
      draft.text = input.value;
      saveDraftDebounced();
    });
    input.addEventListener("blur", () => {
      if (draftSaveTimer !== null) {
        window.clearTimeout(draftSaveTimer);
        draftSaveTimer = null;
        saveDraft();
      }
    });
    const btnGroup = inputRow.createDiv({ cls: "act-progress-btn-group" });
    let expanded = false;
    const expandBtn = btnGroup.createEl("button", { cls: "act-progress-expand", attr: { type: "button" } });
    setIcon(expandBtn, "maximize-2");
    expandBtn.addEventListener("click", () => {
      expanded = !expanded;
      input.classList.toggle("is-expanded", expanded);
      setIcon(expandBtn, expanded ? "minimize-2" : "maximize-2");
      input.focus();
    });
    const save = btnGroup.createEl("button", { text: "保存", cls: "act-progress-save", attr: { type: "button" } });
    save.addEventListener("click", async () => {
      const text = input.value.trim();
      if (!text) { new Notice("先写点内容"); input.focus(); return; }
      if (recordType === "下步行动") {
        await this.plugin.appendNextAction(task.filePath, text);
      } else {
        await this.plugin.appendProgressToTask(task.filePath, `【${recordType}】${text}`);
      }
      this.progressDrafts[task.filePath] = { text: "", type: recordType };
      await this.plugin.saveSettings();
      await this.render();
    });

    // --- 下步行动 ---
    const section = getNextActionSection(content);
    const contentLines = content.split("\n");
    const nextActionLines = section
      ? contentLines.slice(section.start, section.end).map((line, offset) => ({ line, lineIndex: section.start + offset, writable: true }))
      : task.todos.map((todo) => ({ line: `- [ ] ${todo}`, lineIndex: -1, writable: false }));
    const visibleNextActionLines = nextActionLines.filter((item) => {
      const line = item.line.trim();
      if (!line) return false;
      if (!this.plugin.settings.hideCompletedTaskItems) return true;
      return !/^[-*]\s*\[[xX]\]\s*/.test(line);
    });
    if (visibleNextActionLines.length > 0) {
      const nextBox = container.createDiv({ cls: "act-workbench-next" });
      nextBox.createDiv({ text: "下步行动", cls: "act-workbench-next-title act-section-title" });
      this.sectionInfo(nextBox, {
        source: "任务笔记 → ## 下步行动 区块",
        rule: "读取任务笔记中 ## 下步行动（或 ## 下一步行动 / ## 行动清单）下的内容。支持复选框（- [ ] / - [x]）和普通列表。"
      });
      const nextBody = nextBox.createDiv({ cls: "act-workbench-next-body" });
      for (const action of visibleNextActionLines) {
        const line = action.line;
        const trimmed = line.trim();
        if (!trimmed) continue;
        const isCheckbox = /^[-*]\s*\[([ xX])\]\s*(.+)/.exec(trimmed);
        if (isCheckbox) {
          const done = isCheckbox[1].toLowerCase() === "x";
          const rawText = isCheckbox[2].trim();
          const hasMark = /^[!！]{1,3}\s+/.test(rawText) || /\s[!！]{1,3}\s*(?:✅.*)?$/.test(rawText);
          const row = nextBody.createDiv({ cls: `act-workbench-todo ${done ? "is-done" : ""} ${!done && !hasMark ? "is-p0" : ""}` });
          const check = row.createDiv({ cls: "act-focus-action-check" });
          check.createDiv();
          if (!done && action.writable) {
            check.setAttribute("role", "button");
            check.setAttribute("aria-label", "完成行动项");
            check.setAttribute("title", "完成行动项");
            check.addEventListener("click", async () => {
              await this.plugin.completeTaskActionItem(task.filePath, action.lineIndex);
              await this.render();
            });
          }
          row.createSpan({ text: rawText, cls: "act-workbench-todo-text" });
          if (!done) this.appendDuplicateBadge(row, rawText, task.filePath);
        } else if (/^[-*]\s+/.test(trimmed)) {
          const row = nextBody.createDiv({ cls: "act-workbench-todo" });
          const check = row.createDiv({ cls: "act-focus-action-check" });
          check.createDiv();
          if (action.writable) {
            check.setAttribute("role", "button");
            check.setAttribute("aria-label", "完成行动项");
            check.setAttribute("title", "完成行动项");
            check.addEventListener("click", async () => {
              await this.plugin.completeTaskActionItem(task.filePath, action.lineIndex);
              await this.render();
            });
          }
          row.createSpan({ text: trimmed.replace(/^[-*]\s+/, ""), cls: "act-workbench-todo-text" });
        } else {
          nextBody.createDiv({ text: trimmed.replace(/^[-*]\s+/, ""), cls: "act-workbench-todo-plain" });
        }
      }
    } else {
      const nextBox = container.createDiv({ cls: "act-workbench-next is-empty" });
      nextBox.createDiv({ text: "下步行动", cls: "act-workbench-next-title act-section-title" });
      this.sectionInfo(nextBox, {
        source: "任务笔记 → ## 下步行动 区块",
        rule: "读取任务笔记中 ## 下步行动（或 ## 下一步行动 / ## 行动清单）下的内容。支持复选框（- [ ] / - [x]）和普通列表。"
      });
      nextBox.createDiv({ text: "还没有写下一步，在原笔记的 ## 下步行动 中添加", cls: "act-empty" });
    }

    // --- 最近进展 ---
    if (entries.length > 0) {
      const recentBox = container.createDiv({ cls: "act-workbench-recent" });
      const recentHead = recentBox.createDiv({ cls: "act-workbench-recent-head" });
      recentHead.createDiv({ text: "最近进展", cls: "act-workbench-section-title act-section-title" });
      const limitControl = recentHead.createDiv({ cls: "act-progress-limit", attr: { "aria-label": "最近进展显示数量" } });
      for (const limit of [3, 7, 14] as const) {
        const limitButton = limitControl.createEl("button", {
          text: `${limit} 条`,
          cls: `act-progress-limit-button ${this.plugin.settings.recentProgressLimit === limit ? "is-active" : ""}`,
          attr: { type: "button", "aria-label": `显示最近 ${limit} 条进展` }
        });
        limitButton.addEventListener("click", async () => {
          if (this.plugin.settings.recentProgressLimit === limit) return;
          this.plugin.settings.recentProgressLimit = limit;
          await this.plugin.saveSettings();
          await this.render();
        });
      }
      const recentLimit = this.plugin.settings.recentProgressLimit;
      this.sectionInfo(recentBox, {
        source: `任务笔记 → ${this.plugin.settings.progressLog.heading} 区块（最近 ${recentLimit} 条）`,
        rule: `识别三种格式：1) ### 标题；2) > [!类型] ### 标题 的 Callout；3) 以日期开头的列表项。按时间倒序显示最近 ${recentLimit} 条。`,
        props: [
          { name: "### 标题", desc: "三级标题作为进展分段标记" },
          { name: "> [!tip] ### 标题", desc: "Callout 中的标题和引用正文" },
          { name: "- YYYY-MM-DD HH:MM", desc: "日期时间开头的列表项" },
          { name: "- [[日期链接]]", desc: "Obsidian 日期双链开头的列表项" }
        ]
      });
      for (const entry of entries.slice(0, recentLimit)) {
        const { tag, body: entryBody } = extractProgressTypeTag(entry.text);
        const item = recentBox.createDiv({ cls: `act-progress-entry ${tag ? `is-type-${tag}` : ""}` });
        const timeRow = item.createDiv({ cls: "act-progress-entry-time" });
        timeRow.createSpan({ text: entry.marker || "记录" });
        if (tag) timeRow.createSpan({ text: tag, cls: `act-progress-tag is-${tag}` });
        item.createDiv({ text: entryBody, cls: "act-progress-entry-text" });
      }
    }

  }

  /* ========= TIME TAB (T 层 · 方向) ========= */

  private async renderTimeTab(container: HTMLElement) {
    const grid = container.createDiv({ cls: "act-panel-grid" });
    const main = grid.createDiv({ cls: "act-panel-main" });
    const side = grid.createDiv({ cls: "act-panel-side" });

    await this.renderThisWeekEntry(main);
    await this.renderCurrentCycleGoals(main);

    await this.renderWeeklyHistory(side);
    await this.renderVisionSummary(side);
  }

  // 本周周记入口：点开（没有就按模板新建）
  private async renderThisWeekEntry(container: HTMLElement) {
    const weekId = formatWeekId(new Date());
    const weekPath = `${this.F.weekly}/${weekId}.md`;
    const exists = this.app.vault.getAbstractFileByPath(weekPath) instanceof TFile;
    const section = this.section(container, "本周周记", "方向 · 本周");
    this.sectionInfo(section, {
      source: weekPath,
      rule: "打开本周周记；还没有就按周记模板新建。完成账本（## 每日记录）也写在这篇里。"
    });
    const row = section.createDiv({ cls: "act-section-actions" });
    this.smallAction(row, exists ? `打开 ${weekId}` : `新建 ${weekId}`, async () => {
      await this.plugin.ensureWeeklyFile(weekId);
      await this.plugin.openPath(weekPath);
      await this.render();
    });
    row.createSpan({ text: formatWeekRange(weekId), cls: "act-hint" });
  }

  private async renderCurrentCycleGoals(container: HTMLElement) {
    const today = new Date();
    const ci = getCycleInfo(today, this.plugin.settings.cycleMode);
    const yearCycle = ci.cycle;
    const year = today.getFullYear();
    const cyclePath = `${this.F.cycle}/${year}-${yearCycle}.md`;
    const weekOfCycle = ci.weekOfCycle;

    const cycleLabel = ci.totalWeeks === 12 ? "十二周目标" : `${ci.totalWeeks}周目标`;
    const section = this.section(container, `${year}-${yearCycle} ${cycleLabel}`, "方向 · 目标", "dark");
    this.sectionInfo(section, {
      source: cyclePath,
      rule: "读取周期文件中 ### G1 - / G2 - 格式的目标，支持普通标题、引用块和 Callout 标题。同一周期内每个 G 编号必须唯一；重复编号不会同时展示，会优先保留包含任务双链的目标。自动识别目标区块内的 [[双链]] 并匹配行动模块中的任务笔记（需有 a-任务笔记 标签）。",
      props: [
        { name: "### G1/G2/G3", desc: "目标标题；同一周期内 G 编号必须唯一" },
        { name: "编号唯一性", desc: "G1、G2、G3…不得重复" },
        { name: "[[任务名]]", desc: "目标区块内的双链，自动关联任务笔记" },
        { name: "进度条", desc: `当前周数 / ${ci.totalWeeks} 周` }
      ]
    });
    this.smallAction(section, "打开目标笔记", async () => {
      await this.plugin.ensureCycleFile(year, yearCycle);
      await this.plugin.openPath(cyclePath);
      await this.render();
    });

    const file = this.app.vault.getAbstractFileByPath(cyclePath);
    if (!(file instanceof TFile)) {
      this.empty(section, "当前周期目标尚未创建");
      return;
    }

    const content = await this.app.vault.cachedRead(file);

    const progressBar = section.createDiv({ cls: "act-cycle-progress" });
    const bar = progressBar.createDiv({ cls: "act-cycle-bar" });
    const fill = bar.createDiv({ cls: "act-cycle-fill" });
    fill.style.width = `${Math.round((weekOfCycle / ci.totalWeeks) * 100)}%`;
    progressBar.createDiv({ text: `第 ${weekOfCycle} 周 / ${ci.totalWeeks} 周`, cls: "act-cycle-label" });

    const actionTasks = await this.parseActionTasks();
    const taskByName = new Map<string, ActionTask>();
    for (const t of actionTasks) taskByName.set(t.title, t);

    const lines = content.split("\n");
    const goalSections: { id: string; title: string; links: string[] }[] = [];
    let current: { id: string; title: string; links: string[] } | null = null;
    for (const line of lines) {
      const goalHeading = parseGoalHeading(line);
      if (goalHeading) {
        if (current) goalSections.push(current);
        current = { ...goalHeading, links: [] };
      } else if (/^#{2,6}\s+/.test(normalizeHeadingLine(line)) && current) {
        goalSections.push(current);
        current = null;
      }
      if (current) {
        const wikilinks = line.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g);
        for (const m of wikilinks) {
          const name = m[1].trim();
          if (taskByName.has(name) && !current.links.includes(name)) current.links.push(name);
        }
      }
    }
    if (current) goalSections.push(current);

    const goalsById = new Map<string, { id: string; title: string; links: string[] }>();
    for (const goal of goalSections) {
      const existing = goalsById.get(goal.id);
      if (!existing || goal.links.length >= existing.links.length) goalsById.set(goal.id, goal);
    }
    const uniqueGoals = [...goalsById.values()];

    if (uniqueGoals.length === 0) {
      this.empty(section, "目标笔记中未找到 G1/G2/G3 格式的目标");
      return;
    }

    for (const goal of uniqueGoals) {
      const goalBox = section.createDiv({ cls: "act-goal-box" });
      const goalHead = goalBox.createDiv({ cls: "act-goal-head" });
      goalHead.createSpan({ text: goal.id, cls: "act-badge" });
      const goalLink = goalHead.createEl("a", { text: goal.title, cls: "act-goal-title", href: "#" });
      goalLink.addEventListener("click", (e) => { e.preventDefault(); this.plugin.openPath(cyclePath); });

      if (goal.links.length > 0) {
        const taskList = goalBox.createDiv({ cls: "act-goal-tasks" });
        for (const linkName of goal.links) {
          const task = taskByName.get(linkName);
          if (!task) continue;
          const status = this.getActionStatus(task);
          const statusInfo = ActWorkspaceView.ACTION_STATUSES.find((s) => s.css === status);
          const taskRow = taskList.createDiv({ cls: "act-goal-task-row" });
          if (statusInfo) {
            taskRow.createSpan({ text: statusInfo.label, cls: `act-goal-task-status is-${status}` });
          }
          const taskLink = taskRow.createEl("a", { text: task.title, cls: "act-goal-task-name", href: "#" });
          taskLink.addEventListener("click", (e) => {
            e.preventDefault();
            this.selectedProgressTaskPath = task.filePath;
            this.activeTab = "action";
            this.render();
          });
        }
      }
    }
  }

  private async renderVisionSummary(container: HTMLElement) {
    const section = this.section(container, "愿景", "方向 · 愿景");
    this.sectionInfo(section, {
      source: this.F.vision,
      rule: "列出愿景文件夹中的 .md 文件，按修改时间降序，最多显示 3 个。"
    });
    const folder = this.app.vault.getAbstractFileByPath(this.F.vision);
    if (!(folder instanceof TFolder)) {
      this.empty(section, "愿景文件夹不存在");
      return;
    }
    const files = this.collectMarkdownFiles(folder).sort((a, b) => b.stat.mtime - a.stat.mtime);
    if (files.length === 0) {
      this.empty(section, "还没有写愿景信");
      return;
    }
    for (const file of files.slice(0, 3)) {
      const row = section.createDiv({ cls: "act-published-row" });
      const link = row.createEl("a", { text: file.basename, cls: "act-file-title", href: "#" });
      link.addEventListener("click", (event) => {
        event.preventDefault();
        this.plugin.openPath(file.path);
      });
    }
  }

  private async renderWeeklyHistory(container: HTMLElement) {
    const section = this.section(container, "最近周记", "方向 · 周记");

    const nextWeekDate = new Date();
    nextWeekDate.setDate(nextWeekDate.getDate() + 7);
    const nextWeekId = formatWeekId(nextWeekDate);
    const nextWeekPath = `${this.F.weekly}/${nextWeekId}.md`;
    const nextWeekExists = this.app.vault.getAbstractFileByPath(nextWeekPath) instanceof TFile;
    const btnRow = section.createDiv({ cls: "act-section-actions" });
    if (nextWeekExists) {
      this.smallAction(btnRow, `打开 ${nextWeekId}`, async () => {
        await this.plugin.ensureWeeklyFile(nextWeekId);
        await this.plugin.openPath(nextWeekPath);
      });
    } else {
      this.smallAction(btnRow, `新建 ${nextWeekId}`, async () => {
        await this.plugin.ensureWeeklyFile(nextWeekId);
        await this.plugin.openPath(nextWeekPath);
        await this.render();
      });
    }

    this.sectionInfo(section, {
      source: `${this.F.weekly} 最近 8 周`,
      rule: "匹配文件名 YYYY-Wxx.md，按文件名倒序。读取 [本周计划] 区块统计已完成/未完成任务数。",
      props: [
        { name: "本周计划", desc: "复选框区块，统计完成状态" },
        { name: "日期范围", desc: "从周记文件名推算的周一至周日" }
      ]
    });
    const folder = this.app.vault.getAbstractFileByPath(this.F.weekly);
    if (!(folder instanceof TFolder)) {
      this.empty(section, "周记文件夹不存在");
      return;
    }
    const files = this.collectMarkdownFiles(folder)
      .filter((f) => /^\d{4}-W\d{2}\.md$/.test(f.name))
      .sort((a, b) => b.name.localeCompare(a.name))
      .slice(0, 8);

    if (files.length === 0) {
      this.empty(section, "还没有创建周记");
      return;
    }

    const columns = [
      { key: "week", label: "周记", width: "80px" },
      { key: "range", label: "日期范围" },
      { key: "open", label: "待办", width: "56px" },
      { key: "status", label: "状态", width: "56px" }
    ];
    const rows: { data: Record<string, string>; onClick: () => void }[] = [];
    for (const file of files) {
      const content = await this.app.vault.cachedRead(file);
      const allTasks = parseCheckboxesInSection(content, "本周计划");
      const openTasks = countOpenTasks(allTasks);
      const weekId = file.basename.replace(".md", "");
      rows.push({
        data: {
          week: weekId,
          range: formatWeekRange(weekId),
          open: openTasks > 0 ? `${openTasks}` : "0",
          status: openTasks === 0 && allTasks.length > 0 ? "已完成" : openTasks > 0 ? "进行中" : "无计划"
        },
        onClick: () => this.plugin.openPath(file.path)
      });
    }
    this.renderDataTable(section, columns, rows);
  }

  private async parseActionTasks(): Promise<ActionTask[]> {
    const folders = [
      { path: this.F.focusAction, id: "11" as const },
      { path: this.F.activeAction, id: "12" as const }
    ];
    const tasks: ActionTask[] = [];
    const allMdFiles = this.app.vault.getMarkdownFiles();
    for (const folder of folders) {
      const prefix = folder.path + "/";
      const folderFiles = allMdFiles.filter((f) => f.path.startsWith(prefix));
      for (const child of folderFiles) {
        const content = await this.app.vault.cachedRead(child);
        const { tags, aiNote, personalNote, deadline, priority } = parseFrontmatterAction(content);
        if (!tags.includes("a-任务笔记")) continue;
        const entries = extractProgressEntries(content, this.plugin.settings.progressLog.heading);
        const latestProgressAt = entries[0] ? parseProgressMarkerTime(entries[0].marker) : Number.NaN;
        const todos = content.split("\n").filter((line) => /^[-*]\s*\[ \]\s*/.test(line)).map((line) => line.replace(/^[-*]\s*\[ \]\s*/, "").trim());
        tasks.push({
          title: child.basename,
          aiNote,
          personalNote,
          deadline,
          priority,
          tags,
          todos,
          filePath: child.path,
          folder: folder.id,
          latestProgressAt: Number.isNaN(latestProgressAt) ? null : latestProgressAt,
          lastActivityAt: getLatestActivityTime(content, this.plugin.settings.progressLog.heading, child.stat.mtime),
          latestProgressText: entries[0]?.text ?? "",
          progressCount: entries.length
        });
      }
    }
    return tasks;
  }

  private collectMarkdownFiles(folder: TFolder): TFile[] {
    const files: TFile[] = [];
    for (const child of folder.children) {
      if (child instanceof TFile && child.extension === "md") files.push(child);
      if (child instanceof TFolder) files.push(...this.collectMarkdownFiles(child));
    }
    return files;
  }

  private section(container: HTMLElement, title: string, label = "", theme = ""): HTMLElement {
    const section = container.createDiv({ cls: "act-section" });
    section.setAttribute("data-label", label);
    if (theme) section.setAttribute("data-theme", theme);
    section.createEl("h2", { text: title, cls: "act-section-title" });
    return section;
  }

  private smallAction(container: HTMLElement, label: string, onClick: () => void) {
    const action = container.createEl("button", { text: label, cls: "act-small-action" });
    action.addEventListener("click", onClick);
  }

  private sectionInfo(section: HTMLElement, info: { source: string; rule?: string; props?: { name: string; desc: string }[] }) {
    const title = section.querySelector(".act-section-title");
    if (!title) return;
    const trigger = createDiv({ cls: "act-info-trigger" });
    const iconEl = trigger.createSpan({ cls: "act-info-icon" });
    setIcon(iconEl, "info");

    const popup = trigger.createDiv({ cls: "act-info-popup" });
    popup.createDiv({ text: "数据来源", cls: "act-info-heading" });
    popup.createDiv({ text: info.source, cls: "act-info-text" });

    if (info.rule) {
      popup.createDiv({ text: "使用规则", cls: "act-info-heading" });
      popup.createDiv({ text: info.rule, cls: "act-info-text" });
    }

    if (info.props && info.props.length > 0) {
      popup.createDiv({ text: "相关属性", cls: "act-info-heading" });
      const tbl = popup.createEl("table", { cls: "act-info-props" });
      for (const p of info.props) {
        const row = tbl.createEl("tr");
        row.createEl("td", { text: p.name, cls: "act-info-prop-name" });
        row.createEl("td", { text: p.desc, cls: "act-info-prop-desc" });
      }
    }

    title.appendChild(trigger);
  }

  private renderDataTable(container: HTMLElement, columns: { key: string; label: string; width?: string; cls?: string }[], rows: { data: Record<string, string>; onClick?: () => void }[]) {
    const wrapper = container.createDiv({ cls: "act-data-table-wrap" });
    const table = wrapper.createEl("table", { cls: "act-data-table" });
    const thead = table.createEl("thead");
    const hr = thead.createEl("tr");
    for (const col of columns) {
      const th = hr.createEl("th", { text: col.label });
      if (col.width) th.style.width = col.width;
    }
    const tbody = table.createEl("tbody");
    for (const row of rows) {
      const tr = tbody.createEl("tr");
      if (row.onClick) {
        tr.addClass("is-clickable");
        tr.addEventListener("click", row.onClick);
      }
      for (const col of columns) {
        const td = tr.createEl("td");
        if (col.cls) td.addClass(col.cls);
        td.setText(row.data[col.key] ?? "—");
      }
    }
  }

  private empty(container: HTMLElement, text: string) {
    container.createDiv({ text, cls: "act-empty" });
  }
}

export default class ActWorkspacePlugin extends Plugin {
  settings: ActWorkspaceSettings = DEFAULT_SETTINGS;
  get F() { return this.settings.folders; }
  private autoSyncing = false;
  private lastAutoSyncSig = "";
  private actionNoteSnapshots = new Map<string, string>();
  private stampingPaths = new Set<string>();
  private themeStyleEl: HTMLStyleElement | null = null;

  async onload() {
    await this.loadSettings();
    await this.applyTheme();
    this.addSettingTab(new ActWorkspaceSettingTab(this.app, this));
    this.registerView(VIEW_TYPE, (leaf) => new ActWorkspaceView(leaf, this));
    this.addRibbonIcon("layout-dashboard", "ACT 工作台", () => this.activateView());
    this.addCommand({
      id: "open-act-workspace",
      name: "打开 ACT 工作台",
      callback: () => this.activateView()
    });
    this.registerDoneDateStamping();
    this.app.workspace.onLayoutReady(() => {
      if (!this.shouldOpenOnStartup()) return;
      const delay = isMobileRuntime() ? MOBILE_STARTUP_AUTO_OPEN_DELAY_MS : STARTUP_AUTO_OPEN_DELAY_MS;
      window.setTimeout(() => {
        void this.activateView();
      }, delay);
    });
  }

  private shouldOpenOnStartup(): boolean {
    if (isMobileRuntime()) return this.settings.openOnMobileStartup;
    return this.settings.openOnDesktopStartup;
  }

  // 在任务笔记里直接点复选框时，Obsidian 原生只把 [ ] 改成 [x]，不写完成日期，
  // 于是这条记录永远进不了完成账本。这里补上日期，行为与工作台面板内勾选对齐。
  // 与 Tasks 插件互补：只处理「本次编辑中刚翻转、且这一行没有日期」的项；Tasks 已写过日期的直接跳过。
  private registerDoneDateStamping() {
    // 快照用于逐行 diff。没有快照时只记录、不改写——宁可漏标，也不把历史遗留的裸勾误标成今天
    this.registerEvent(this.app.workspace.on("file-open", (file) => {
      if (file && this.isActionNotePath(file.path)) void this.snapshotActionNote(file);
    }));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (file instanceof TFile && this.isActionNotePath(file.path)) void this.handleActionNoteModify(file);
    }));
    const active = this.app.workspace.getActiveFile();
    if (active && this.isActionNotePath(active.path)) void this.snapshotActionNote(active);
  }

  private isActionNotePath(path: string): boolean {
    if (!path.endsWith(".md")) return false;
    return [this.F.focusAction, this.F.activeAction, this.F.maybeAction].some((folder) => isUnderFolder(path, folder));
  }

  private async snapshotActionNote(file: TFile) {
    try {
      this.actionNoteSnapshots.set(file.path, await this.app.vault.read(file));
    } catch (error) {
      console.error("[ACT] 读取任务笔记快照失败", error);
    }
  }

  private async handleActionNoteModify(file: TFile) {
    if (!this.settings.autoStampDoneDate) return;
    if (this.stampingPaths.has(file.path)) return; // 跳过本插件自己写入触发的事件

    let next: string;
    try {
      next = await this.app.vault.read(file);
    } catch {
      return;
    }
    const prev = this.actionNoteSnapshots.get(file.path);
    this.actionNoteSnapshots.set(file.path, next);
    if (prev === undefined || prev === next) return;

    const dateStr = formatDateOnly(new Date());
    const { content, stamped } = stampNewlyCompleted(prev, next, dateStr);
    if (stamped === 0) return;

    this.stampingPaths.add(file.path);
    try {
      await this.app.vault.modify(file, content);
      this.actionNoteSnapshots.set(file.path, content);
      new Notice(`已记完成日期 ✅ ${dateStr}${stamped > 1 ? `（${stamped} 项）` : ""}，点「任务更新」入账`);
    } catch (error) {
      console.error("[ACT] 补写完成日期失败", error);
    } finally {
      this.stampingPaths.delete(file.path);
    }
  }

  onunload() {
    this.removeThemeStyle();
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  async loadSettings() {
    const saved = await this.loadData();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
    this.settings.folders = Object.assign({}, DEFAULT_FOLDERS, saved?.folders);
    this.settings.templates = Object.assign({}, DEFAULT_SETTINGS.templates, saved?.templates);
    if (!saved?.terminalMode && getRuntimePlatform() === "win32") {
      this.settings.terminalMode = "system";
    }
    // 0.3.6：完成记录配置从旧的 dida 分组升格为顶层 completedLog。极老的配置静默迁移一次，不丢用户设置；
    // 0.5.0 起滴答整套已删除，其余旧字段（dida / cardVisibility / dvPaths / updateRepo 等）读到也直接忽略
    this.settings.completedLog = Object.assign({}, DEFAULT_COMPLETED_LOG, saved?.completedLog);
    if (!saved?.completedLog && saved?.dida) {
      const legacy = saved.dida as { completedLogPathTemplate?: string; completedLogHeading?: string };
      const template = legacy.completedLogPathTemplate ?? DEFAULT_COMPLETED_LOG.pathTemplate;
      this.settings.completedLog.target = template === "{dailyFolder}/{dailyDate}.md" ? "daily" : template === "{weeklyFolder}/{weekId}.md" ? "weekly" : "custom";
      this.settings.completedLog.pathTemplate = template;
      this.settings.completedLog.heading = legacy.completedLogHeading ?? DEFAULT_COMPLETED_LOG.heading;
    }
    if (!["weekly", "daily", "custom"].includes(this.settings.completedLog.target)) {
      this.settings.completedLog.target = DEFAULT_COMPLETED_LOG.target;
    }
    this.settings.completedLog.dailyLookbackDays = Math.max(
      0,
      Math.min(90, Number(this.settings.completedLog.dailyLookbackDays) || DEFAULT_COMPLETED_LOG.dailyLookbackDays)
    );
    this.settings.progressLog = Object.assign({}, DEFAULT_PROGRESS_LOG, saved?.progressLog);
    if (![3, 7, 14].includes(this.settings.recentProgressLimit)) {
      this.settings.recentProgressLimit = DEFAULT_SETTINGS.recentProgressLimit;
    }
    if (!["split", "tab"].includes(this.settings.noteOpenMode)) {
      this.settings.noteOpenMode = DEFAULT_SETTINGS.noteOpenMode;
    }
    if ((this.settings.terminalMode as string) === "termy") this.settings.terminalMode = "terminal";
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async applyTheme() {
    if (!THEME_CSS) {
      console.error("[ACT] No embedded theme CSS available");
      return;
    }
    this.removeThemeStyle();
    this.themeStyleEl = document.createElement("style");
    this.themeStyleEl.id = "act-theme-style";
    this.themeStyleEl.textContent = THEME_CSS;
    document.head.appendChild(this.themeStyleEl);
  }

  private removeThemeStyle() {
    if (this.themeStyleEl) {
      this.themeStyleEl.remove();
      this.themeStyleEl = null;
    }
  }

  async activateView() {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE);
    if (existing.length > 0) {
      this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  // 来源 2：行动文件夹里已勾选的行动项 → 候选条目
  async collectActionCandidates(): Promise<LedgerCandidate[]> {
    const actionFolders = [
      { path: this.F.focusAction, label: "聚焦" },
      { path: this.F.activeAction, label: "跟进" },
      { path: this.F.maybeAction, label: "也许" },
    ];
    const candidates: LedgerCandidate[] = [];

    for (const af of actionFolders) {
      const folder = this.app.vault.getAbstractFileByPath(af.path);
      if (!(folder instanceof TFolder)) continue;
      for (const child of collectMarkdownFiles(folder)) {
        // 用 read 而非 cachedRead：勾选行动项后会立即调用本方法，cachedRead 可能还是旧内容
        const content = await this.app.vault.read(child);
        for (const line of content.split("\n")) {
          const doneMatch = line.match(/^\s*[-*]\s*\[[xX]\].*✅\s*(\d{4}-\d{2}-\d{2})/);
          if (!doneMatch) continue;
          const dateKey = doneMatch[1];
          const raw = line
            .replace(/^\s*[-*]\s*\[[xX]\]\s*/, "")
            .replace(/[!！]{1,3}\s*/g, "")
            .replace(/\s*✅\s*\d{4}-\d{2}-\d{2}.*$/, "")
            .trim();
          if (!raw) continue;
          const text = normalizeInlineText(raw);
          const tagId = `${child.basename}::${text}`.replace(/[<>]/g, "");
          // 兼容旧版 30 字符截断的去重标签，避免历史条目被重复同步
          const legacyTagId = `${child.basename}::${text.slice(0, 30)}`.replace(/[<>]/g, "");
          candidates.push({
            source: af.label,
            text,
            dateKey,
            fromLabel: child.basename,
            fromPath: child.path,
            targetPath: this.resolveCompletedLogPath(new Date(`${dateKey}T12:00:00`)),
            line: `- [x] ${af.label}：${text}（${child.basename}） ✅ ${dateKey} <!-- action:${tagId} -->`,
            legacyTags: [`<!-- action:${legacyTagId} -->`]
          });
        }
      }
    }
    return candidates;
  }

  // 来源 3：日志里手动勾选的复选框 → 候选条目
  // 账本本身就是日志时跳过（否则自己写自己，会把日志原有勾选复制一份回去）
  async collectDailyLogCandidates(): Promise<LedgerCandidate[]> {
    if (this.isDailyLogTheLedger()) return [];
    const folder = this.app.vault.getAbstractFileByPath(this.F.daily);
    if (!(folder instanceof TFolder)) return [];

    const earliest = new Date();
    earliest.setHours(0, 0, 0, 0);
    earliest.setDate(earliest.getDate() - this.settings.completedLog.dailyLookbackDays);

    const candidates: LedgerCandidate[] = [];
    for (const child of collectMarkdownFiles(folder)) {
      // 日期取自文件名（2026-06-15（周一）.md），日志里手动打勾不会自带 ✅ 日期
      const dateKey = child.basename.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
      if (!dateKey) continue;
      const date = new Date(`${dateKey}T12:00:00`);
      if (Number.isNaN(date.getTime()) || date < earliest) continue;

      const content = await this.app.vault.read(child);
      for (const line of content.split("\n")) {
        if (!/^\s*[-*]\s*\[[xX]\]/.test(line)) continue;
        // 已带同步标记的行是别处汇入的，不能再回流一次
        if (/<!--\s*(?:action|dida|daily):/.test(line)) continue;
        const text = normalizeInlineText(
          line
            .replace(/^\s*[-*]\s*\[[xX]\]\s*/, "")
            .replace(/[!！]{1,3}\s*/g, "")
            .replace(/\s*✅\s*\d{4}-\d{2}-\d{2}\s*/, " ")
            .trim()
        );
        if (!text) continue;
        const tagId = `${dateKey}::${text}`.replace(/[<>]/g, "");
        candidates.push({
          source: "日志",
          text,
          dateKey,
          fromLabel: child.basename,
          fromPath: child.path,
          targetPath: this.resolveCompletedLogPath(date),
          line: `- [x] 日志：${text} ✅ ${dateKey} <!-- daily:${tagId} -->`,
          legacyTags: []
        });
      }
    }
    return candidates;
  }

  // 采集阶段的收口：剔除账本里已存在的，以及本批次内部的重复
  // 不做这一步，每次点「任务更新」都会把历史上同步过的全部列出来
  async filterPendingCandidates(candidates: LedgerCandidate[]): Promise<LedgerCandidate[]> {
    const contentCache = new Map<string, string>();
    const seenTags = new Set<string>();
    const pending: LedgerCandidate[] = [];

    for (const candidate of candidates) {
      if (!contentCache.has(candidate.targetPath)) {
        const file = this.app.vault.getAbstractFileByPath(candidate.targetPath);
        contentCache.set(candidate.targetPath, file instanceof TFile ? await this.app.vault.read(file) : "");
      }
      const content = contentCache.get(candidate.targetPath) ?? "";
      const primaryTag = candidate.line.match(/<!--\s*(?:dida|action|daily):[^>]+-->/)?.[0] ?? candidate.line;
      const batchKey = JSON.stringify([candidate.targetPath, primaryTag]);
      if (seenTags.has(batchKey)) continue;
      if (content.includes(primaryTag)) continue;
      if (candidate.legacyTags.some((tag) => content.includes(tag))) continue;
      seenTags.add(batchKey);
      pending.push(candidate);
    }
    return pending;
  }

  // 采集：两条来源合并 + 过滤，得到「待确认」清单
  async collectPendingCandidates(): Promise<LedgerCandidate[]> {
    const all: LedgerCandidate[] = [
      ...(await this.collectActionCandidates()),
      ...(await this.collectDailyLogCandidates())
    ];
    return await this.filterPendingCandidates(all);
  }

  // 静默汇入「今天」✅ 的行动项（不弹确认框）。只处理今天，历史遗漏仍走「任务更新」。
  // 防循环：写账本会触发一次重渲染，但那时候候选已被去重标记过滤掉 → 不会再写；
  // 另用「行动文件夹 mtime 签名」跳过没变化的重复扫描，用 autoSyncing 防并发。
  async autoSyncTodayCompleted(): Promise<number> {
    if (this.autoSyncing) return 0;
    const todayStr = formatDateOnly(new Date());
    const prefixes = [this.F.focusAction, this.F.activeAction, this.F.maybeAction].map((p) => `${p}/`);
    let latest = 0;
    let count = 0;
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!prefixes.some((prefix) => file.path.startsWith(prefix))) continue;
      count += 1;
      latest = Math.max(latest, file.stat.mtime);
    }
    const sig = `${todayStr}|${count}|${latest}`;
    if (sig === this.lastAutoSyncSig) return 0;

    this.autoSyncing = true;
    try {
      const todays = (await this.collectActionCandidates()).filter((c) => c.dateKey === todayStr);
      const pending = await this.filterPendingCandidates(todays);
      let added = 0;
      if (pending.length > 0) added = (await this.commitCandidates(pending)).today;
      this.lastAutoSyncSig = sig;
      return added;
    } catch (error) {
      console.error("[ACT] 自动汇入今日完成失败", error);
      return 0;
    } finally {
      this.autoSyncing = false;
    }
  }

  // 写入：把用户确认后的条目落盘。按目标文件 + 完成日期分组，交给 insertCompletedLines 定位标题
  async commitCandidates(candidates: LedgerCandidate[]): Promise<{ today: number; backfill: number }> {
    const todayStr = formatDateOnly(new Date());
    const byTarget = new Map<string, Map<string, LedgerCandidate[]>>();
    for (const candidate of candidates) {
      const byDate = byTarget.get(candidate.targetPath) ?? new Map<string, LedgerCandidate[]>();
      const bucket = byDate.get(candidate.dateKey) ?? [];
      bucket.push(candidate);
      byDate.set(candidate.dateKey, bucket);
      byTarget.set(candidate.targetPath, byDate);
    }

    let todayCount = 0;
    let backfillCount = 0;

    for (const [targetPath, byDate] of byTarget) {
      // 同一文件内多个日期共用一次读写，避免后一个日期覆盖前一个的写入
      const anyDateKey = byDate.keys().next().value as string;
      const file = await this.ensureCompletedLogFile(targetPath, formatWeekId(new Date(`${anyDateKey}T12:00:00`)));
      let content = await this.app.vault.read(file);
      let changed = false;

      for (const [dateKey, bucket] of byDate) {
        const date = new Date(`${dateKey}T12:00:00`);
        const result = insertCompletedLines(content, date, bucket.map((c) => c.line), this.settings.completedLog.heading);
        if (result.added === 0) continue;
        content = result.content;
        changed = true;
        if (dateKey === todayStr) todayCount += result.added;
        else backfillCount += result.added;
      }

      if (changed) await this.app.vault.modify(file, content);
    }

    return { today: todayCount, backfill: backfillCount };
  }

  resolveCompletedLogPath(date: Date): string {
    const template = this.getCompletedLogPathTemplate();
    const rendered = renderLogTemplate(
      template
        .replace(/\{weeklyFolder\}/g, this.F.weekly)
        .replace(/\{dailyFolder\}/g, this.F.daily),
      date
    ).replace(/^\/+/, "");
    return rendered.endsWith(".md") ? rendered : `${rendered}.md`;
  }

  private getCompletedLogPathTemplate(): string {
    if (this.settings.completedLog.target === "daily") return "{dailyFolder}/{dailyDate}.md";
    if (this.settings.completedLog.target === "custom") {
      return this.settings.completedLog.pathTemplate?.trim() || DEFAULT_COMPLETED_LOG.pathTemplate;
    }
    return "{weeklyFolder}/{weekId}.md";
  }

  describeCompletedLogTarget(): string {
    if (this.settings.completedLog.target === "daily") return "每日日志（按完成日期写入对应日志）";
    if (this.settings.completedLog.target === "custom") return `自定义笔记（${this.settings.completedLog.pathTemplate || DEFAULT_COMPLETED_LOG.pathTemplate}）`;
    return "每周周记（按完成日期写入对应周记）";
  }

  // 账本 = 日志时，「日志 → 账本」等于自己写自己，必须关闭该来源，否则会把日志原有的勾选复制一份回自己
  // 不能只看 target：自定义模板也可能指回日志文件夹（例如手填 {dailyFolder}/{dailyDate}.md），故按解析后的实际路径判断
  isDailyLogTheLedger(): boolean {
    if (this.settings.completedLog.target === "daily") return true;
    return isUnderFolder(this.resolveCompletedLogPath(new Date()), this.F.daily);
  }

  async ensureCompletedLogFileForDate(date: Date): Promise<TFile> {
    return await this.ensureCompletedLogFile(this.resolveCompletedLogPath(date), formatWeekId(date));
  }

  private async ensureCompletedLogFile(path: string, weekId: string): Promise<TFile> {
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) return existing;

    const defaultWeeklyPath = `${this.F.weekly}/${weekId}.md`;
    if (path === defaultWeeklyPath) return await this.ensureWeeklyFile(weekId);

    const parentPath = path.split("/").slice(0, -1).join("/");
    if (parentPath) await this.ensureVaultFolder(parentPath);
    await this.app.vault.create(path, "");
    const created = this.app.vault.getAbstractFileByPath(path);
    if (created instanceof TFile) return created;
    throw new Error(`Failed to create completed log: ${path}`);
  }

  private async ensureVaultFolder(path: string) {
    const parts = path.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing instanceof TFolder) continue;
      if (existing) throw new Error(`Cannot create folder because a file exists at: ${current}`);
      await this.app.vault.createFolder(current);
    }
  }

  private async buildCycleTemplate(year: number, cycle: string): Promise<string> {
    const cycleId = `${year}-${cycle}`;
    const ci = getCycleInfo(new Date(), this.settings.cycleMode);
    const custom = await this.readTemplateFile(this.settings.templates?.cycle || "", {
      year: String(year),
      cycle,
      cycleId,
      totalWeeks: String(ci.totalWeeks)
    });
    if (custom !== null) return custom;

    return [
      `# ${cycleId} | 十二周目标`,
      ``,
      `## 目标与策略`,
      ``,
      `### G1 - `,
      ``,
      `**成功标准**：`,
      ``,
      `- 关联任务：`,
      ``,
      `## 周执行记录`,
      ``,
      `## 调整记录`,
      ``,
      `## 周期总结`,
      ``
    ].join("\n");
  }

  async ensureCycleFile(year: number, cycle: string): Promise<TFile> {
    const path = `${this.F.cycle}/${year}-${cycle}.md`;
    await this.ensureVaultFolder(this.F.cycle);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      const content = await this.app.vault.cachedRead(existing);
      if (!content.trim()) {
        await this.app.vault.modify(existing, await this.buildCycleTemplate(year, cycle));
      }
      return existing;
    }
    await this.app.vault.create(path, await this.buildCycleTemplate(year, cycle));
    const created = this.app.vault.getAbstractFileByPath(path);
    if (created instanceof TFile) return created;
    throw new Error(`Failed to create cycle note: ${path}`);
  }

  private async buildWeeklyTemplate(weekId: string): Promise<string> {
    const date = weekIdToDate(weekId);
    const { monday, sunday } = getWeekBounds(date);
    const range = `${monday.getMonth() + 1}月${monday.getDate()}日 — ${sunday.getMonth() + 1}月${sunday.getDate()}日`;
    const ci = getCycleInfo(monday, this.settings.cycleMode);
    const cycleId = `${weekId.split("-")[0]}-${ci.cycle}`;
    const weekOfCycle = String(ci.weekOfCycle);

    const custom = await this.readTemplateFile(this.settings.templates?.weekly || "", {
      weekId, range, cycleId, weekOfCycle,
      cycleName: cycleId.split("-")[1]
    });
    if (custom !== null) return custom;

    return [
      `# ${weekId}（${range}）`,
      ``,
      `关联周期：[[${cycleId}]]`,
      ``,
      `## 本周计划`,
      ``,
      `> ${cycleId.split("-")[1]} 第${weekOfCycle}周`,
      ``,
      `- [ ] `,
      ``,
      `---`,
      ``,
      `## 本周要事`,
      ``,
      ``,
      ``,
      `---`,
      ``,
      `## 每日记录`,
      ``,
      ``,
      ``,
      `---`,
      ``,
      `## 本周总结`,
      ``,
      ``,
      ``
    ].join("\n");
  }

  async ensureWeeklyFile(weekId: string): Promise<TFile> {
    const path = `${this.F.weekly}/${weekId}.md`;
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      const content = await this.app.vault.cachedRead(existing);
      if (!content.trim()) {
        await this.app.vault.modify(existing, await this.buildWeeklyTemplate(weekId));
      }
      return existing;
    }
    await this.app.vault.create(path, await this.buildWeeklyTemplate(weekId));
    const created = this.app.vault.getAbstractFileByPath(path);
    if (created instanceof TFile) return created;
    throw new Error(`Failed to create weekly note: ${path}`);
  }

  async openPath(path: string) {
    await this.openPathInSide(path);
  }

  async appendNextAction(path: string, text: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice("未找到任务笔记");
      return;
    }
    await this.app.vault.process(file, (content) => {
      const section = getNextActionSection(content);
      const todoLine = `- [ ] ${text}`;
      if (!section) return content + `\n## 下步行动\n\n${todoLine}\n`;
      const lines = content.split("\n");
      lines.splice(section.end, 0, todoLine);
      return lines.join("\n");
    });
    new Notice("已添加到下步行动");
  }

  async appendProgressToTask(path: string, text: string) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice("未找到任务笔记");
      return;
    }
    await this.app.vault.process(file, (content) => appendProgressEntry(content, text, this.settings.progressLog));
    new Notice("已保存到进展记录");
  }

  async completeTaskActionItem(path: string, lineIndex: number) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || lineIndex < 0) {
      new Notice("未找到可完成的行动项");
      return;
    }
    const completedDate = formatDateOnly(new Date());
    let changed = false;
    await this.app.vault.process(file, (content) => {
      const next = completeTaskActionLine(content, lineIndex, completedDate);
      changed = next !== content;
      return next;
    });
    if (!changed) {
      new Notice("行动项已经是完成状态");
      return;
    }
    // 打勾已经生效（写进任务笔记了）；今天的完成记录先静默汇入账本，
    // 剩下的（历史遗漏、日志里打的勾）才走确认清单
    try {
      this.lastAutoSyncSig = ""; // 刚改过任务笔记，强制重扫一次
      const added = await this.autoSyncTodayCompleted();
      const pending = await this.collectPendingCandidates();
      if (pending.length === 0) {
        new Notice(added > 0 ? "行动项已完成，已记入今日账本" : "行动项已完成");
        return;
      }
      await this.reviewAndCommitCandidates(pending);
    } catch (error) {
      console.error("同步完成记录失败", error);
      new Notice("行动项已完成，但读取待同步清单失败，请点「任务更新」重试");
    }
  }

  // 弹出确认清单 → 用户勾选 → 写入。无候选时只提示，不弹空窗
  async reviewAndCommitCandidates(pending: LedgerCandidate[], afterCommit?: () => void | Promise<void>) {
    if (pending.length === 0) {
      new Notice("已是最新，无待同步的完成记录");
      await afterCommit?.();
      return;
    }
    new SyncPreviewModal(
      this.app,
      pending,
      async (chosen) => {
        if (chosen.length === 0) {
          new Notice("已取消，未写入任何记录");
          await afterCommit?.();
          return;
        }
        try {
          const { today, backfill } = await this.commitCandidates(chosen);
          const parts: string[] = [];
          if (today > 0) parts.push(`今日 ${today} 条`);
          if (backfill > 0) parts.push(`补录历史 ${backfill} 条`);
          new Notice(parts.length > 0 ? `已写入完成账本：${parts.join("、")}` : "没有新增记录");
        } catch (error) {
          console.error("写入完成账本失败", error);
          new Notice(`写入失败：${error instanceof Error ? error.message : String(error)}`);
        }
        await afterCommit?.();
      },
      (path) => this.openPathInSide(path)
    ).open();
  }

  async openPathInSide(path: string) {
    const openMode = this.settings.noteOpenMode;
    if (path.includes("#")) {
      await this.app.workspace.openLinkText(path, "", openMode);
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      const leaf = openMode === "split"
        ? this.app.workspace.getLeaf("split", "vertical")
        : this.app.workspace.getLeaf("tab");
      await leaf.openFile(file);
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
      return;
    }
    await this.app.workspace.openLinkText(path, "", openMode);
  }

  async openOrCreateDaily(path: string) {
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await this.openPath(path);
      return;
    }
    const template = await this.getDailyTemplate();
    await this.app.vault.create(path, template);
    await this.openPathInSide(path);
  }

  private async readTemplateFile(path: string, vars?: Record<string, string>): Promise<string | null> {
    if (!path) return null;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;
    let content = await this.app.vault.cachedRead(file);
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        content = content.replace(new RegExp(`\\{\\{${k}\\}\\}`, "g"), v);
      }
    }
    return content;
  }

  async buildTaskNoteContent(noteBody: string): Promise<string> {
    const now = new Date();
    const created = formatDateOnly(now);
    const custom = await this.readTemplateFile(this.settings.templates?.taskNote || "", {
      created, body: noteBody || ""
    });
    let content = custom ?? `---\ntags:\n  - a-任务笔记\ncreated: ${created}\nt-deadline:\npriority:\nAI 备注:\n---\n## 下步行动\n\n\n## 进展记录\n\n\n## 背景目标\n`;
    if (content.includes("created:") && !content.match(/created:\s*\S/)) {
      content = content.replace(/created:[ \t]*/, `created: ${created}`);
    }
    if (noteBody) {
      const fmEnd = content.indexOf("---", content.indexOf("---") + 3);
      if (fmEnd !== -1) {
        const insertAt = content.indexOf("\n", fmEnd) + 1;
        content = content.slice(0, insertAt) + `\n${noteBody}\n` + content.slice(insertAt);
      } else {
        content = noteBody + "\n\n" + content;
      }
    }
    return content;
  }

  async getDailyTemplate(): Promise<string> {
    const customPath = this.settings.templates?.daily;
    const custom = await this.readTemplateFile(customPath || "");
    if (custom !== null) return custom;
    const fallbackPath = "+/_storage/42-template-模板/time-日志.md";
    const fallback = this.app.vault.getAbstractFileByPath(fallbackPath);
    if (fallback instanceof TFile) return await this.app.vault.cachedRead(fallback);
    return `---\n已回顾: false\n---\n\n## 今日重点\n\n\n\n---\n\n## 今日总结\n\n\n\n---\n\n## 今日创建的笔记\n\n![[base-当日创建笔记.base]]\n`;
  }

  private getPromptDraft(key: string): NotePromptValue {
    return this.settings.promptDrafts?.[key] ?? { title: "", body: "" };
  }

  private async savePromptDraft(key: string, value: NotePromptValue) {
    const title = value.title.trim();
    const body = value.body.trim();
    this.settings.promptDrafts = { ...(this.settings.promptDrafts ?? {}) };
    if (!title && !body) {
      delete this.settings.promptDrafts[key];
    } else {
      this.settings.promptDrafts[key] = value;
    }
    await this.saveSettings();
  }

  private async clearPromptDraft(key: string) {
    if (!this.settings.promptDrafts?.[key]) return;
    this.settings.promptDrafts = { ...this.settings.promptDrafts };
    delete this.settings.promptDrafts[key];
    await this.saveSettings();
  }

  openNotePrompt(
    key: string,
    title: string,
    titlePlaceholder: string,
    bodyPlaceholder: string,
    onSubmit: (value: NotePromptValue) => void | Promise<void>
  ) {
    new NotePromptModal(
      this.app,
      title,
      titlePlaceholder,
      bodyPlaceholder,
      this.getPromptDraft(key),
      (value) => this.savePromptDraft(key, value),
      () => this.clearPromptDraft(key),
      onSubmit
    ).open();
  }

  // flomo 待办导入：判断重复 / 合并要靠 AI，所以交给 Skill 做。优先开 Agent Bridge 侧边栏（能直接回复「确认」），
  // 没装 Agent Bridge 就退回终端跑 Skill
  async importFlomoTodos() {
    const skillPath = `.claude/skills/${FLOMO_IMPORT_SKILL}/SKILL.md`;
    const bridge = (this.app as App & { plugins?: { getPlugin?: (id: string) => { api?: { startSession?: (o: Record<string, unknown>) => Promise<boolean> } } | null } })
      .plugins?.getPlugin?.("agent-bridge")?.api;
    if (bridge?.startSession) {
      const ok = await bridge.startSession({
        title: "从 flomo 导入待办",
        prompt: "导入 flomo 待办：读 flomo 里还没导入的 #待办，和 10-Action 已有行动项对照，先给我编号方案，我确认后再写入。",
        skill: (await this.app.vault.adapter.exists(skillPath)) ? skillPath : undefined,
        quickReplies: ["确认", "全部跳过"],
        writable: true,
        send: true,
      });
      if (ok) return;
    }
    await this.openSkillInTerminal(FLOMO_IMPORT_SKILL);
  }

  async openSkillInTerminal(skillName: string) {
    const command = this.buildSkillCommand(skillName);
    await this.openCommandInTerminal(command, `已打开 Skill：${skillName}`, `已复制指令。请手动粘贴：${skillName}`);
  }

  async openCommandInTerminal(command: string, successMessage: string, fallbackMessage = "已复制命令，请手动粘贴到终端") {
    const mode = this.settings.terminalMode;

    if (mode === "terminal") {
      const result = await this.openInTerminalPlugin(command);
      if (result.ok) { new Notice(successMessage); return; }
      // 不再静默降级：说清卡在哪一环，否则用户只看到「已复制」，无从判断为什么没执行
      await this.copyText(command, `${describeTerminalPluginFailure(result.reason)}\n已复制命令到剪贴板，可手动粘贴执行。`);
      return;
    }

    if (mode === "system") {
      const opened = await this.openExternalTerminal(command);
      if (opened) { new Notice(successMessage); return; }
      await this.copyText(command, "无法启动系统终端。已复制命令到剪贴板，可手动粘贴执行。");
      return;
    }

    await this.copyText(command, fallbackMessage);
  }

  // Terminal 插件的终端不是同步就绪的：Windows 上要写临时 .bat、经 cmd 启动、再 spawn Python resizer，
  // 比 macOS 直接 spawn zsh 慢得多。旧实现固定等 500ms 就去取 emulator，Windows 上基本等不到，
  // 于是静默降级到剪贴板 —— 表现就是「终端开了，但命令没进去」。
  // 这里改成轮询等待就绪，并且只认本次新开的那个终端，失败时返回具体原因供调用方提示。
  private async openInTerminalPlugin(command: string): Promise<TerminalPluginResult> {
    const commands = (this.app as App & { commands?: { executeCommandById?: (id: string) => boolean | void } }).commands;
    if (!commands?.executeCommandById) return { ok: false, reason: "no-command-api" };

    // 返回可直接调用的 paste，避免可选属性在调用点反复收窄
    // emulator 一出现 xterm 就能 paste，但此时 shell 进程可能还没接上（pseudoterminal 未 resolve），
    // 粘进去的字会被直接丢掉 —— 表现为终端开了、命令没进去。所以先等 pseudoterminal 接好再粘
    const readyPaste = (leaf: WorkspaceLeaf | undefined): ((text: string) => Promise<void>) | null => {
      const termView = leaf?.view as unknown as {
        emulator?: { terminal?: { paste?: (text: string) => void }; pseudoterminal?: Promise<unknown> };
      } | undefined;
      const emulator = termView?.emulator;
      const terminal = emulator?.terminal;
      if (!terminal || typeof terminal.paste !== "function") return null;
      return async (text: string) => {
        if (emulator?.pseudoterminal) {
          await Promise.race([
            emulator.pseudoterminal.catch(() => undefined),
            new Promise((r) => setTimeout(r, TERMINAL_READY_TIMEOUT_MS)),
          ]);
        }
        terminal.paste?.(text);
      };
    };

    // 先记录已存在的终端，之后只认新出现的那个；否则命令可能被粘到之前留下的旧终端里
    const before = new Set(this.app.workspace.getLeavesOfType(TERMINAL_VIEW_TYPE));
    commands.executeCommandById("terminal:open-terminal.integrated.root");

    const deadline = Date.now() + TERMINAL_READY_TIMEOUT_MS;
    let sawNewLeaf = false;
    while (Date.now() < deadline) {
      const leaves = this.app.workspace.getLeavesOfType(TERMINAL_VIEW_TYPE);
      const fresh = leaves.filter((leaf) => !before.has(leaf));
      if (fresh.length > 0) sawNewLeaf = true;

      const paste = readyPaste(fresh[fresh.length - 1]);
      if (paste) {
        await paste(command + "\n");
        return { ok: true };
      }

      // 兜底：某些配置下命令会复用已有终端而不新开一个。等过宽限期仍没有新终端时，退回用最新的已就绪终端，
      // 保持旧版行为不被破坏（macOS 上原本就是这么走的）
      if (!sawNewLeaf && Date.now() > deadline - TERMINAL_READY_TIMEOUT_MS + TERMINAL_NEW_LEAF_GRACE_MS) {
        const reused = readyPaste(leaves[leaves.length - 1]);
        if (reused) {
          await reused(command + "\n");
          return { ok: true };
        }
      }

      await new Promise((r) => setTimeout(r, TERMINAL_POLL_INTERVAL_MS));
    }

    return { ok: false, reason: sawNewLeaf ? "emulator-timeout" : "terminal-not-opened" };
  }

  private buildSkillCommand(skillName: string): string {
    const vaultPath = this.getVaultBasePath() ?? ".";
    const template = this.settings.skillCommandTemplate || DEFAULT_SETTINGS.skillCommandTemplate;
    const cli = detectSkillCli(template).bin;

    // 技能名按约定带前导 `-`（如 -笔记-笔记分诊），直接当位置参数会被解析成选项：
    //   codex '-笔记-笔记分诊'  →  error: unexpected argument '-笔' found
    // 用 `--` 隔断，后面的内容一律按字面值传递。技能名本身不做改写 —— codex 是按文件夹名匹配技能的
    if (getRuntimePlatform() === "win32") {
      return `cd /d ${windowsCmdQuote(vaultPath)} && ${cli} -- ${windowsCmdQuote(skillName)}`;
    }

    // 模板里写了别的前置命令（如 `ponh; … ca -- {{skill}}` 先开代理、换账号）就按模板走，否则沿用固定格式
    if (template.includes("{{skill}}") && !/^cd \{\{vault\}\} && (claude|codex) -- '\{\{skill\}\}'$/.test(template)) {
      return template
        .split("{{vault}}").join(shellQuote(vaultPath))
        .split("'{{skill}}'").join(shellQuote(skillName))
        .split("{{skill}}").join(shellQuote(skillName));
    }

    return `cd ${shellQuote(vaultPath)} && ${cli} -- ${shellQuote(skillName)}`;
  }

  async copyText(text: string, notice = "已复制") {
    try {
      await navigator.clipboard.writeText(text);
      new Notice(notice);
      return;
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
      new Notice(notice);
    }
  }

  getVaultBasePath(): string {
    const adapter = this.app.vault.adapter as unknown as { getBasePath?: () => string };
    return adapter.getBasePath?.() ?? "";
  }

  private async openExternalTerminal(command: string): Promise<boolean> {
    const childProcess = getNodeChildProcess();
    if (!childProcess) return false;

    const platform = (globalThis as unknown as { process?: { platform?: string } }).process?.platform;

    if (platform === "darwin") {
      const script = command.trim()
        ? `tell application "Terminal"\nactivate\ndo script ${toAppleScriptString(command)}\nend tell`
        : `tell application "Terminal"\nactivate\ndo script ""\nend tell`;
      return new Promise((resolve) => {
        childProcess.execFile("osascript", ["-e", script], (error) => resolve(!error));
      });
    }

    if (platform === "win32") {
      if (!command.trim()) {
        return new Promise((resolve) => {
          childProcess.execFile("cmd", ["/c", "start", "", "cmd"], (error) => resolve(!error));
        });
      }
      // 不再把整条命令拼进 `cmd /c start cmd /k "..."`：内层已有引号，Node 再包一层就成了嵌套引号，
      // 而 cmd 没有引号转义概念，路径含空格或中文时必然解析失败。
      // 改为落一个临时 .cmd 脚本再执行，引号只在脚本内部出现一次，同时能设 UTF-8 代码页并自检 CLI 是否在 PATH。
      const scriptPath = this.writeWindowsLauncherScript(command);
      if (!scriptPath) return false;
      return new Promise((resolve) => {
        childProcess.execFile("cmd", ["/c", "start", "", "cmd", "/k", scriptPath], (error) => resolve(!error));
      });
    }

    return false;
  }

  // 生成 %TEMP%\act-skill-<时间戳>.cmd。chcp 65001 解决中文乱码；where 自检把
  // 「CLI 不在 PATH」从黑窗一闪变成一句看得懂的提示
  private writeWindowsLauncherScript(command: string): string | null {
    const req = getNodeRequire();
    if (!req) return null;
    try {
      const fs = req("fs") as { writeFileSync: (p: string, d: string, o?: unknown) => void };
      const os = req("os") as { tmpdir: () => string };
      const path = req("path") as { join: (...parts: string[]) => string };
      const scriptPath = path.join(os.tmpdir(), `act-skill-${Date.now()}.cmd`);
      // 只取 && 之后的第一个「非选项」词作为 CLI 名（命令里现在含 `--` 隔断符，不能误抓成命令名）
      const cliName = command.match(/&&\s*([A-Za-z][A-Za-z0-9_.-]*)/)?.[1] ?? "";
      const lines = [
        "@echo off",
        "chcp 65001 >nul",
        cliName
          ? `where ${cliName} >nul 2>nul || (echo [ACT] 未找到命令 ${cliName}，请确认已安装且在 PATH 中。 & echo. & pause & exit /b 1)`
          : "",
        command,
        ""
      ].filter((line) => line !== "");
      fs.writeFileSync(scriptPath, `${lines.join("\r\n")}\r\n`, { encoding: "utf8" });
      return scriptPath;
    } catch (error) {
      console.error("[ACT] 生成 Windows 启动脚本失败", error);
      return null;
    }
  }

}

/* ========= SETTINGS TAB ========= */

class ActWorkspaceSettingTab extends PluginSettingTab {
  plugin: ActWorkspacePlugin;
  private activeTab = 0;

  constructor(app: App, plugin: ActWorkspacePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("act-settings");

    const tabs = ["行动", "时间", "Skill"];
    if (this.activeTab >= tabs.length) this.activeTab = 0;
    const tabBar = containerEl.createDiv({ cls: "act-settings-tab-bar" });
    const contentEl = containerEl.createDiv({ cls: "act-settings-content" });

    for (let i = 0; i < tabs.length; i++) {
      const tab = tabBar.createDiv({
        text: tabs[i],
        cls: `act-settings-tab${i === this.activeTab ? " is-active" : ""}`
      });
      tab.addEventListener("click", () => {
        this.activeTab = i;
        tabBar.querySelectorAll(".act-settings-tab").forEach((el, idx) => {
          el.toggleClass("is-active", idx === i);
        });
        this.renderTabContent(contentEl);
      });
    }

    this.renderTabContent(contentEl);
    this.renderFooter(containerEl);
    this.addSettingsStyles(containerEl);
  }

  private renderFooter(container: HTMLElement) {
    container.createDiv({ cls: "act-settings-footer" });
  }

  private renderTabContent(container: HTMLElement) {
    container.empty();
    switch (this.activeTab) {
      case 0: this.renderActionTab(container); break;
      case 1: this.renderTimeTab(container); break;
      case 2: this.renderSkillTab(container); break;
    }
  }

  // 说明文案里的 CLI 名称跟随「CLI 工具」下拉框，避免出现「claude 或 codex」这种要用户自己二选一的写法
  // 判定条件必须与 buildSkillCommand / CLI 下拉框保持一致（都用 "claude '"），
  // 否则说明写着 Claude Code、实际执行的却是 codex
  private currentCli(): { bin: string; label: string } {
    return detectSkillCli(this.plugin.settings.skillCommandTemplate);
  }

  // 只渲染当前平台的说明。分「必做 / 点了会怎样 / 出问题时」三段：
  // 前置条件提到最前，推荐项唯一，备选项降级到排障段落
  private renderSkillUsageGuide(container: HTMLElement) {
    const { bin, label } = this.currentCli();
    const platform = getRuntimePlatform();
    const isWin = platform === "win32";
    const isMac = platform === "darwin";
    const envName = isMobileRuntime() ? "手机端" : isWin ? "Windows" : isMac ? "macOS" : "Linux";

    const guide = container.createDiv({ cls: "act-settings-guide act-skill-usage-guide" });
    const head = guide.createDiv({ cls: "act-skill-guide-head" });
    head.createEl("h4", { text: "Skill 使用说明" });
    head.createSpan({ text: `当前环境：${envName}`, cls: "act-skill-guide-env" });

    const section = (title: string) => {
      const box = guide.createDiv({ cls: "act-skill-usage-platform" });
      box.createEl("strong", { text: title });
      return box.createEl("ul");
    };

    if (isMobileRuntime()) {
      const steps = section("手机端");
      steps.createEl("li", { text: `手机端无法启动终端，${label} 也不能在手机上运行。` });
      steps.createEl("li", { text: "点 Skill 按钮只会把命令复制到剪贴板，需要回到电脑上执行。" });
      return;
    }

    // ===== 必做 =====
    const must = section("必做");
    must.createEl("li", {
      text: isWin
        ? `确认已安装 ${label}：在命令提示符或 PowerShell 运行 ${bin} --version`
        : `确认已安装 ${label}：在终端运行 ${bin} --version`
    });
    must.createEl("li", {
      text: isWin
        ? "终端模式选「系统终端」——Windows 上唯一不需要额外依赖的方式。"
        : "终端模式选「系统终端」（直接打开 macOS Terminal）或「Terminal 插件」（在 Obsidian 内嵌终端里运行），两者都可用。"
    });

    // ===== 点了会怎样 =====
    const expect = section("点了会怎样");
    expect.createEl("li", { text: `终端打开 → 自动进入 Vault 目录 → 启动 ${label} → 技能名已填好。` });
    expect.createEl("li", { text: "如果终端没打开、或打开后是空的，说明没成功，看下面一段。" });

    // ===== 出问题时 =====
    const trouble = section("出问题时");
    if (isWin) {
      trouble.createEl("li", { text: "提示「终端缩放器意外退出：9009」→ 这是 Terminal 插件缺 Python。把终端模式改为「系统终端」即可绕开（该插件设置里没有 Python 字段，只能改原始 JSON，不推荐折腾）。" });
      trouble.createEl("li", { text: `终端闪一下就关、或提示「不是内部或外部命令」→ ${bin} 不在 PATH 上。先在命令提示符确认 ${bin} --version 能跑。` });
    } else {
      trouble.createEl("li", { text: "提示「终端已打开但未能就绪」→ Terminal 插件的内嵌终端没起来，改用「系统终端」重试。" });
      trouble.createEl("li", { text: `终端提示 command not found: ${bin} → 该命令不在 PATH 上。若你是用 shell 函数或别名包装的，请改用「仅复制命令」手动粘贴。` });
    }
    trouble.createEl("li", { text: "想用自己的终端或远程环境 → 选「仅复制命令」，点 Skill 后手动粘贴执行。" });
  }





  // 折叠区：路径、模板这类「装好就不用动」的设置默认收起，避免新手一打开就面对几十个输入框。
  // 用原生 <details>，无需额外 JS；展开状态记在实例上，重渲染后不丢
  private openFolds = new Set<string>();

  private collapsible(container: HTMLElement, title: string, hint: string): HTMLElement {
    const details = container.createEl("details", { cls: "act-fold" });
    if (this.openFolds.has(title)) details.setAttribute("open", "");
    details.addEventListener("toggle", () => {
      if (details.hasAttribute("open")) this.openFolds.add(title);
      else this.openFolds.delete(title);
    });
    const summary = details.createEl("summary", { cls: "act-fold-summary" });
    summary.createSpan({ text: title, cls: "act-fold-title" });
    summary.createSpan({ text: hint, cls: "act-fold-hint" });
    return details.createDiv({ cls: "act-fold-body" });
  }

  private getVaultFolders(): TFolder[] {
    const folders: TFolder[] = [];
    const recurse = (folder: TFolder) => {
      if (folder.path) folders.push(folder);
      for (const child of folder.children) {
        if (child instanceof TFolder) recurse(child);
      }
    };
    recurse(this.app.vault.getRoot());
    return folders.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
  }

  private folderSetting(container: HTMLElement, key: keyof FolderPaths, label: string, desc: string) {
    new Setting(container)
      .setName(label)
      .setDesc(desc)
      .addSearch((search) => {
        const folders = this.getVaultFolders();
        const currentValue = this.plugin.settings.folders[key];
        const listId = `act-folder-${key}`;
        const optionsEl = container.createEl("datalist");
        optionsEl.id = listId;
        for (const folder of folders) {
          optionsEl.createEl("option", { attr: { value: folder.path } });
        }
        search.inputEl.setAttribute("list", listId);
        search.inputEl.setAttribute("autocomplete", "off");
        search
          .setPlaceholder(DEFAULT_FOLDERS[key])
          .setValue(currentValue)
          .onChange(async (value) => {
            this.plugin.settings.folders[key] = value;
            await this.plugin.saveSettings();
          });
        search.inputEl.addEventListener("change", async () => {
          const value = search.inputEl.value;
          if (value !== this.plugin.settings.folders[key]) {
            this.plugin.settings.folders[key] = value;
            await this.plugin.saveSettings();
          }
        });
      });
  }

  private templateSetting(container: HTMLElement, key: keyof TemplatePaths, label: string, desc: string) {
    new Setting(container)
      .setName(label)
      .setDesc(desc)
      .addSearch((search) => {
        const files = this.plugin.app.vault.getMarkdownFiles().map((f) => f.path).sort();
        const listId = `act-tpl-${key}`;
        const optionsEl = container.createEl("datalist");
        optionsEl.id = listId;
        for (const p of files) {
          optionsEl.createEl("option", { attr: { value: p } });
        }
        search.inputEl.setAttribute("list", listId);
        search.inputEl.setAttribute("autocomplete", "off");
        if (!this.plugin.settings.templates) this.plugin.settings.templates = { taskNote: "", cycle: "", weekly: "", daily: "" };
        search
          .setPlaceholder("留空使用内置模板")
          .setValue(this.plugin.settings.templates[key])
          .onChange(async (value) => {
            this.plugin.settings.templates[key] = value;
            await this.plugin.saveSettings();
          });
        search.inputEl.addEventListener("change", async () => {
          const value = search.inputEl.value;
          if (value !== this.plugin.settings.templates[key]) {
            this.plugin.settings.templates[key] = value;
            await this.plugin.saveSettings();
          }
        });
      });
  }

  private renderActionTab(container: HTMLElement) {
    // ===== 通用（与 Action 层无关的全局项，集中放在最前面）=====
    container.createEl("h3", { text: "通用" });
    container.createDiv({
      text: `当前运行环境：${isMobileRuntime() ? "手机端" : "电脑端"}。启动开关两端独立设置，互不影响。`,
      cls: "setting-item-description"
    });


    new Setting(container)
      .setName("手机端启动时打开")
      .setDesc("在手机端打开 Obsidian 后，自动进入 ACT 工作台。")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.openOnMobileStartup);
        toggle.onChange(async (value) => {
          this.plugin.settings.openOnMobileStartup = value;
          await this.plugin.saveSettings();
        });
      });

    new Setting(container)
      .setName("电脑端启动时打开")
      .setDesc("在电脑端打开 Obsidian 后，自动进入 ACT 工作台。关闭后可用左侧栏图标或命令面板「打开 ACT 工作台」手动进入。")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.openOnDesktopStartup);
        toggle.onChange(async (value) => {
          this.plugin.settings.openOnDesktopStartup = value;
          await this.plugin.saveSettings();
        });
      });

    new Setting(container)
      .setName("笔记打开方式")
      .setDesc("在工作台里点开一篇笔记时，是在右边分栏打开（工作台仍可见），还是新开一个标签页。")
      .addDropdown((dropdown) => {
        dropdown.addOption("split", "右侧分栏");
        dropdown.addOption("tab", "新标签页");
        dropdown.setValue(this.plugin.settings.noteOpenMode);
        dropdown.onChange(async (value) => {
          this.plugin.settings.noteOpenMode = value as NoteOpenMode;
          await this.plugin.saveSettings();
        });
      });

    container.createEl("h3", { text: "任务清单" });
    new Setting(container)
      .setName("隐藏已完成的行动项")
      .setDesc("开启后，任务清单和任务详情的「下步行动」只显示未完成事项；完成内容仍保留在原笔记和「今日已完成」中。")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.hideCompletedTaskItems);
        toggle.onChange(async (value) => {
          this.plugin.settings.hideCompletedTaskItems = value;
          await this.plugin.saveSettings();
          const view = this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
          if (view instanceof ActWorkspaceView) await view.render();
        });
      });

    new Setting(container)
      .setName("隐藏已经全部完成的任务笔记")
      .setDesc("一篇任务笔记里的事全都做完后，就不再显示在「任务清单 · 今日」里，让列表更干净。关闭则一直显示。")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.hideCompletedNotes);
        toggle.onChange(async (value) => {
          this.plugin.settings.hideCompletedNotes = value;
          await this.plugin.saveSettings();
        });
      });

    // ===== 以下默认折叠，顺序：路径 → 完成记录 → 高级 =====
    const paths = this.collapsible(container, "文件夹与模板路径", "已预置，通常无需修改");
    paths.createDiv({
      text: "模板里已经配好了。只有你自己改过文件夹名字，才需要在这里跟着改。改完要重新打开工作台才生效。",
      cls: "setting-item-description"
    });
    this.folderSetting(paths, "inbox", "收件箱", "想法先扔这里，之后再整理");
    this.folderSetting(paths, "focusAction", "聚焦承诺", "当前最重要、要持续推进的事");
    this.folderSetting(paths, "activeAction", "活跃跟进", "在做，但没那么紧急的事");
    this.folderSetting(paths, "maybeAction", "将来也许", "以后可能做，现在先不推进");
    this.templateSetting(paths, "taskNote", "任务笔记模板", "新建任务笔记时套用的样式。留空就用插件自带的，一样能用。");

    const done = this.collapsible(container, "完成记录", "完成的事记到哪篇笔记");
    done.createDiv({
      text: "你完成一件事，可能是在工作台点复选框、在任务笔记里打勾、或在日志里打勾。这些都会被收拢写进同一篇笔记（默认是本周周记），工作台的「今日已完成」就是读那篇笔记。今天勾掉的行动项，打开或刷新「今日已完成」时会自动汇入。",
      cls: "setting-item-description"
    });

    new Setting(done)
      .setName("在任务笔记里打勾时，自动补上完成日期")
      .setDesc("Obsidian 自带的复选框打勾后只会变成 [x]，不记日期，插件就不知道它是哪天完成的，这条也就收不进来。开启后会自动补一个 ✅ 日期。只处理你新打的勾，以前就已经勾上的不会被改动。装了 Tasks 插件的话由它来写，不会重复。")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.autoStampDoneDate);
        toggle.onChange(async (value) => {
          this.plugin.settings.autoStampDoneDate = value;
          await this.plugin.saveSettings();
        });
      });

    new Setting(done)
      .setName("完成记录写到哪篇笔记")
      .setDesc("默认写进当周周记，做周回顾时正好能看到。也可以改成写进当天日志，或自己指定一篇。")
      .addDropdown((dropdown) => {
        dropdown.addOption("weekly", "本周周记（推荐）");
        dropdown.addOption("daily", "当天日志");
        dropdown.addOption("custom", "自己指定一篇");
        dropdown.setValue(this.plugin.settings.completedLog.target);
        dropdown.onChange(async (value) => {
          this.plugin.settings.completedLog.target = value as CompletedLogTarget;
          if (value === "weekly") this.plugin.settings.completedLog.pathTemplate = "{weeklyFolder}/{weekId}.md";
          if (value === "daily") this.plugin.settings.completedLog.pathTemplate = "{dailyFolder}/{dailyDate}.md";
          await this.plugin.saveSettings();
          this.renderTabContent(container);
        });
      });

    const targetHelp = done.createDiv({ cls: "setting-item-description" });
    if (this.plugin.settings.completedLog.target === "weekly") {
      targetHelp.setText("现在的规则：按完成日期写进对应那一周的周记，例如 2026-W25.md。日志里打的勾也会汇总过去。");
    } else if (this.plugin.settings.completedLog.target === "daily") {
      targetHelp.setText("现在的规则：按完成日期写进当天日志，例如 2026-06-15（周一）.md。注意：这样周记里就没有完成记录了，做周回顾时需要自己汇总。");
    } else {
      targetHelp.setText("现在的规则：全部写进你在下面填的那篇笔记。适合单独维护一份完成清单。");
      new Setting(done)
        .setName("指定笔记的路径")
        .setDesc("可以用这些占位符自动带上日期：{weekId} 周记编号、{date} 完成日期、{dailyDate} 日志文件名、{year}/{month}/{day} 年月日。例：40-storage/完成记录-{year}-{month}.md")
        .addText((text) => {
          text.setPlaceholder("{weeklyFolder}/{weekId}.md");
          text.setValue(this.plugin.settings.completedLog.pathTemplate);
          text.inputEl.style.width = "100%";
          text.onChange(async (value) => {
            this.plugin.settings.completedLog.pathTemplate = value.trim() || DEFAULT_COMPLETED_LOG.pathTemplate;
            await this.plugin.saveSettings();
          });
        });
    }

    new Setting(done)
      .setName("写在笔记的哪个标题下面")
      .setDesc("填一个标题，完成记录就写在它下面，并按日期自动分小节。不确定就保持默认的「## 每日记录」。进阶：填 ### {dateHeading} 可以直接写到当天的日期标题下。")
      .addText((text) => {
        text.setPlaceholder(DEFAULT_COMPLETED_LOG.heading);
        text.setValue(this.plugin.settings.completedLog.heading);
        text.inputEl.style.width = "100%";
        text.onChange(async (value) => {
          this.plugin.settings.completedLog.heading = value.trim() || DEFAULT_COMPLETED_LOG.heading;
          await this.plugin.saveSettings();
        });
      });

    if (this.plugin.settings.completedLog.target !== "daily") {
      new Setting(done)
        .setName("往前检查几天的日志")
        .setDesc("点工作台的「任务更新」时，会往前翻这么多天的日志，把里面打了勾、但还没收进来的条目补上。填 0 就只看今天。")
        .addText((text) => {
          text.setPlaceholder(String(DEFAULT_COMPLETED_LOG.dailyLookbackDays));
          text.setValue(String(this.plugin.settings.completedLog.dailyLookbackDays));
          text.inputEl.type = "number";
          text.inputEl.min = "0";
          text.inputEl.max = "90";
          text.inputEl.style.width = "80px";
          text.onChange(async (value) => {
            this.plugin.settings.completedLog.dailyLookbackDays = Math.max(0, Math.min(90, parseInt(value) || 0));
            await this.plugin.saveSettings();
          });
        });
    }

    const advanced = this.collapsible(container, "高级", "进展记录格式、刷新间隔");
    advanced.createEl("h3", { text: "进展记录" });
    advanced.createDiv({
      text: "在工作台给某个任务写一句进展时，这段话写到任务笔记的哪里、长什么样。",
      cls: "setting-item-description"
    });
    new Setting(advanced)
      .setName("进展写在哪个标题下面")
      .setDesc("填一个标题，例如 ## 进展记录。支持 # / ## / ###。")
      .addText((text) => {
        text.setPlaceholder(DEFAULT_PROGRESS_LOG.heading);
        text.setValue(this.plugin.settings.progressLog.heading);
        text.inputEl.style.width = "100%";
        text.onChange(async (value) => {
          this.plugin.settings.progressLog.heading = value.trim() || DEFAULT_PROGRESS_LOG.heading;
          await this.plugin.saveSettings();
        });
      });

    new Setting(advanced)
      .setName("每条进展长什么样")
      .setDesc("三级标题 + 时间 → 独立成段，适合写长一点；项目符 + 时间 → 一行一条，适合简短记录。")
      .addDropdown((dropdown) => {
        dropdown.addOption("heading-time", "三级标题 + 时间");
        dropdown.addOption("bullet-time", "项目符 + 时间");
        dropdown.setValue(this.plugin.settings.progressLog.format);
        dropdown.onChange(async (value) => {
          this.plugin.settings.progressLog.format = value as ProgressLogFormat;
          await this.plugin.saveSettings();
        });
      });

    advanced.createEl("h3", { text: "数据刷新" });
    new Setting(advanced)
      .setName("工作台自动刷新间隔（秒）")
      .setDesc("工作台每隔多久重新读一次笔记。默认 30 秒，一般不用改。填 0 就只在打开时读一次。")
      .addText((text) => {
        text.setPlaceholder("30");
        text.setValue(String(this.plugin.settings.refreshInterval));
        text.inputEl.type = "number";
        text.inputEl.min = "0";
        text.inputEl.max = "3600";
        text.inputEl.style.width = "80px";
        text.onChange(async (value) => {
          const num = Math.max(0, Math.min(3600, parseInt(value) || 0));
          this.plugin.settings.refreshInterval = num;
          await this.plugin.saveSettings();
          const leaf = this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
          if (leaf?.view instanceof ActWorkspaceView) {
            (leaf.view as ActWorkspaceView).startRefreshInterval();
          }
        });
      });
  }

  private renderTimeTab(container: HTMLElement) {
    new Setting(container)
      .setName("周期划分方式")
      .setDesc("一个「周期」怎么算。按季度月份最省心（1-3月、4-6月…），和自然季度对齐；严格 12 周则从起始日开始每 12 周一轮。不确定就用推荐的。")
      .addDropdown((dropdown) => {
        dropdown.addOption("monthly", "按季度月份（推荐）");
        dropdown.addOption("weekly", "严格 12 周");
        dropdown.addOption("weekly13", "12+1 周");
        dropdown.setValue(this.plugin.settings.cycleMode);
        dropdown.onChange(async (value) => {
          this.plugin.settings.cycleMode = value as CycleMode;
          await this.plugin.saveSettings();
          const view = this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
          if (view instanceof ActWorkspaceView) await view.render();
        });
      });

    container.createEl("h3", { text: "文件夹路径" });
    container.createDiv({
      text: "模板里已经配好了。只有你自己改过文件夹名字，才需要在这里跟着改。改完要重新打开工作台才生效。",
      cls: "setting-item-description"
    });
    this.folderSetting(container, "daily", "日志", "每天一篇，记今天做了什么");
    this.folderSetting(container, "weekly", "周记", "每周一篇，本周计划与回顾");
    this.folderSetting(container, "cycle", "周期目标", "12 周（或一个季度）的目标");
    this.folderSetting(container, "vision", "愿景", "更长期的方向，很少改动");

    container.createEl("h3", { text: "笔记模板" });
    container.createDiv({
      text: "新建笔记时套用的样式。留空就用插件自带的，一样能用。",
      cls: "setting-item-description"
    });
    this.templateSetting(container, "cycle", "周期目标模板", "点「打开目标笔记」新建时套用。进阶：模板里写 {{year}}、{{cycle}}、{{cycleId}}、{{totalWeeks}} 会自动替换成当前年份和周期。");
    this.templateSetting(container, "weekly", "周记模板", "新建周记时套用。");
    this.templateSetting(container, "daily", "日志模板", "新建日志时套用。");
  }

  private renderSkillTab(container: HTMLElement) {
    new Setting(container)
      .setName("终端模式")
      .setDesc(getRuntimePlatform() === "win32"
        ? "Windows 请用「系统终端」。Terminal 插件在 Windows 需要 Python，缺失时会提示「终端缩放器意外退出：9009」且命令送不进终端。"
        : "点击 Skill 按钮时打开哪个终端")
      .addDropdown((dropdown) => {
        dropdown.addOption("terminal", "Terminal 插件");
        dropdown.addOption("system", "系统终端（macOS/Windows）");
        dropdown.addOption("copy", "仅复制命令");
        dropdown.setValue(this.plugin.settings.terminalMode);
        dropdown.onChange(async (value) => {
          this.plugin.settings.terminalMode = value as TerminalMode;
          await this.plugin.saveSettings();
          this.renderTabContent(container); // 说明与警告随所选模式变化
        });
      });

    // Windows + Terminal 插件 = 已知会失败的组合（缺 Python 时 resizer 以 9009 退出，命令送不进终端）。
    // 只写在说明里用户不一定看，这里直接给一个可点的修复入口
    if (getRuntimePlatform() === "win32" && this.plugin.settings.terminalMode === "terminal") {
      const warn = container.createDiv({ cls: "act-skill-warning" });
      warn.createDiv({ text: "⚠️ Windows 上不建议用 Terminal 插件", cls: "act-skill-warning-title" });
      warn.createDiv({
        text: "该插件在 Windows 需要 Python 才能启动终端，缺失时会提示「终端缩放器意外退出：9009」，Skill 命令送不进去。「系统终端」没有这个依赖。",
        cls: "act-skill-warning-body"
      });
      const fixBtn = warn.createEl("button", { text: "改为「系统终端」", cls: "act-skill-warning-btn", attr: { type: "button" } });
      fixBtn.addEventListener("click", async () => {
        this.plugin.settings.terminalMode = "system";
        await this.plugin.saveSettings();
        new Notice("已切换为系统终端");
        this.renderTabContent(container);
      });
    }

    new Setting(container)
      .setName("CLI 工具")
      .setDesc("选择用于运行 Skill 的命令行工具")
      .addDropdown((dropdown) => {
        dropdown.addOption("claude", "Claude Code（claude）");
        dropdown.addOption("codex", "Codex（codex）");
        const current = this.plugin.settings.skillCommandTemplate;
        dropdown.setValue(detectSkillCli(current).bin);
        dropdown.onChange(async (value) => {
          if (value === "claude") {
            this.plugin.settings.skillCommandTemplate = "cd {{vault}} && claude -- '{{skill}}'";
          } else {
            this.plugin.settings.skillCommandTemplate = "cd {{vault}} && codex -- '{{skill}}'";
          }
          await this.plugin.saveSettings();
          this.renderTabContent(container); // 说明里的 CLI 名称随之更新
        });
      });

    this.renderSkillUsageGuide(container);

    const skillListEl = container.createDiv({ cls: "act-settings-skill-list" });
    this.renderSkillList(skillListEl);
  }

  private renderSkillList(container: HTMLElement) {
    container.empty();
    const skills = this.plugin.settings.skillItems;

    for (let i = 0; i < skills.length; i++) {
      const item = skills[i];
      new Setting(container)
        .setName(`#${i + 1}`)
        .addText((text) => {
          text.setPlaceholder("按钮名称");
          text.setValue(item.label);
          text.inputEl.style.width = "80px";
          text.onChange(async (value) => {
            item.label = value;
            await this.plugin.saveSettings();
          });
        })
        .addText((text) => {
          text.setPlaceholder("skill 名称（如 日常-每日开场）");
          text.setValue(item.skill);
          text.inputEl.style.width = "200px";
          text.onChange(async (value) => {
            item.skill = value;
            await this.plugin.saveSettings();
          });
        })
        .addExtraButton((btn) => {
          btn.setIcon("trash-2").setTooltip("删除").onClick(async () => {
            skills.splice(i, 1);
            await this.plugin.saveSettings();
            this.renderSkillList(container);
          });
        });
    }

    new Setting(container)
      .addButton((btn) => {
        btn.setButtonText("添加 Skill").setCta().onClick(async () => {
          skills.push({ label: "", skill: "" });
          await this.plugin.saveSettings();
          this.renderSkillList(container);
        });
      });
  }

  private addSettingsStyles(container: HTMLElement) {
    const style = container.createEl("style");
    style.textContent = `
      .act-settings-tab-bar {
        display: flex;
        gap: 4px;
        border-bottom: 1px solid var(--background-modifier-border);
        margin-bottom: 16px;
      }
      .act-settings-tab {
        padding: 8px 16px;
        cursor: pointer;
        font-size: 14px;
        color: var(--text-muted);
        border-bottom: 2px solid transparent;
        transition: color 0.15s, border-color 0.15s;
        user-select: none;
      }
      .act-settings-tab:hover {
        color: var(--text-normal);
      }
      .act-settings-tab.is-active {
        color: var(--text-accent);
        border-bottom-color: var(--text-accent);
        font-weight: 600;
      }
      .act-settings-content {
        min-height: 200px;
      }
      .act-settings-guide {
        margin-top: 16px;
        padding: 12px 16px;
        border-radius: 8px;
        background: var(--background-secondary);
        font-size: 13px;
        color: var(--text-muted);
        line-height: 1.6;
      }
      .act-settings-guide h4 {
        margin: 0 0 8px 0;
        font-size: 13px;
        font-weight: 600;
        color: var(--text-normal);
      }
      .act-settings-guide ol {
        margin: 0;
        padding-left: 20px;
      }
      .act-skill-usage-guide {
        margin-bottom: 16px;
      }
      .act-skill-usage-platform + .act-skill-usage-platform {
        margin-top: 10px;
        padding-top: 10px;
        border-top: 1px solid var(--background-modifier-border);
      }
      .act-skill-usage-platform strong {
        color: var(--text-normal);
        font-size: 12px;
      }
      .act-skill-usage-platform ul {
        margin: 4px 0 0;
        padding-left: 20px;
      }
      .act-settings-footer {
        margin-top: 32px;
        padding: 20px;
        border-top: 1px solid var(--background-modifier-border);
        background: var(--background-secondary);
        border-radius: 8px;
        font-size: 13px;
        line-height: 1.8;
        color: var(--text-muted);
      }
      .act-settings-footer h3 {
        margin: 0 0 10px 0;
        font-size: 14px;
        font-weight: 600;
        color: var(--text-normal);
      }
      .act-settings-footer p {
        margin: 6px 0;
      }
      .act-footer-links {
        margin: 8px 0 8px 16px;
      }
      .act-footer-link-item {
        position: relative;
        padding-left: 12px;
      }
      .act-footer-link-item::before {
        content: "";
        position: absolute;
        left: 0;
        top: 50%;
        transform: translateY(-50%);
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background: var(--text-faint);
      }
      .act-footer-blog-link {
        color: var(--text-accent);
        text-decoration: underline;
        cursor: pointer;
      }
    `;
  }
}
