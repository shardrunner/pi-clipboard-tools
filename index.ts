import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const shellLanguages = new Set(["bash", "sh", "zsh", "shell"]);

type Role = "user" | "assistant";

/** Text blocks of a message with the given role (thinking, tool calls, images skipped); undefined for other entries. */
function textBlocks(entry: unknown, role: Role): string[] | undefined {
  if (!entry || typeof entry !== "object" || !("type" in entry) || entry.type !== "message" ||
      !("message" in entry) || !entry.message || typeof entry.message !== "object" ||
      !("role" in entry.message) || entry.message.role !== role) return undefined;
  const content = "content" in entry.message ? entry.message.content : undefined;
  return typeof content === "string" ? [content] : Array.isArray(content)
    ? content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text)
    : [];
}

const messageText = (entry: unknown, role: Role) => textBlocks(entry, role)?.join("");

/** All complete assistant fences on the branch, in order. */
export function codeBlocks(entries: readonly unknown[], shellOnly = false): string[] {
  const blocks: string[] = [];
  for (const text of entries.flatMap((entry) => textBlocks(entry, "assistant") ?? [])) {
    // Scan *all* fences, including non-shell ones, to avoid treating their contents as prose.
    // Capture the full opener without backtracking to a shorter run. A close
    // must use the same marker and be at least as long as that opener.
    const fence = /^ {0,3}((`|~)\2{2,})(?!\2)([^\r\n]*)\r?\n([\s\S]*?)^ {0,3}\1\2*[ \t]*(?:\r?\n|$)/gm;
    for (const match of text.matchAll(fence)) {
      if (shellOnly && !shellLanguages.has(match[3].trim().toLowerCase())) continue;
      const block = match[4].replace(/\r?\n$/, "");
      if (block.trim()) blocks.push(block);
    }
  }
  return blocks;
}

/** First (count > 0) or last (count < 0) |count| user/assistant text messages as Markdown. */
function conversation(entries: readonly unknown[], count: number): string | undefined {
  const messages: string[] = [];
  for (const entry of entries) {
    const userText = messageText(entry, "user")?.trim();
    const assistantText = messageText(entry, "assistant")?.trim();
    if (userText) messages.push(`## User\n\n${userText}`);
    if (assistantText) messages.push(`## Assistant\n\n${assistantText}`);
  }
  if (count === 0 || Math.abs(count) > messages.length) return undefined;
  return (count > 0 ? messages.slice(0, count) : messages.slice(count)).join("\n\n");
}

export function register(pi: ExtensionAPI, copy: (text: string) => Promise<void> = copyToClipboard): void {
  const add = (name: string, description: string, what: string, argName: "index" | "count", defaultArg: number,
    select: (branch: readonly unknown[], arg: number) => string | undefined) => {
    pi.registerCommand(name, {
      description: `${description} [${argName}, default ${defaultArg}]`,
      handler: async (args, ctx) => {
        if (ctx.mode !== "tui") throw new Error(`/${name} is only available in TUI mode.`);
        const raw = args.trim();
        if (raw && !/^[+-]?\d+$/.test(raw)) {
          ctx.ui.notify(`/${name}: expected an integer ${argName}, got "${raw}".`, "error");
          return;
        }
        const arg = raw ? Number(raw) : defaultArg;
        const text = select(ctx.sessionManager.getBranch(), arg);
        if (!text?.trim()) {
          ctx.ui.notify(`No ${what} for ${argName} ${arg} on this branch.`, "warning");
          return;
        }
        try {
          await copy(text);
          ctx.ui.notify(`Copied ${what} to clipboard.`, "info");
        } catch (error) {
          ctx.ui.notify(`Could not copy ${what}: ${error instanceof Error ? error.message : String(error)}`, "error");
        }
      },
    });
  };

  add("copy-command", "Copy an assistant shell code block (bash/sh/zsh/shell)", "shell code block", "index", -1,
    (branch, index) => codeBlocks(branch, true).at(index));
  add("copy-code", "Copy an assistant fenced code block", "code block", "index", -1,
    (branch, index) => codeBlocks(branch).at(index));
  // Text-less (e.g. image-only) inputs still count, so an index never silently skips to another prompt.
  add("copy-input", "Copy a user input", "user input", "index", -1,
    (branch, index) => branch.map((entry) => messageText(entry, "user")).filter((text) => text !== undefined).at(index));
  add("copy-output", "Copy an assistant answer (text only, no thinking)", "assistant output", "index", -1,
    (branch, index) => branch.map((entry) => messageText(entry, "assistant")?.trim()).filter((text) => text).at(index));
  add("copy-conversation", "Copy user and assistant messages (-N last N, N first N)", "conversation", "count", -2,
    conversation);
}

export default register;
