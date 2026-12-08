import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const shellLanguages = new Set(["bash", "sh", "zsh", "shell"]);

type Role = "user" | "assistant";

/** Text of a message on the branch with the given role, or undefined for other entries. */
function messageText(entry: unknown, role: Role): string | undefined {
  if (!entry || typeof entry !== "object" || !("type" in entry) || entry.type !== "message" ||
      !("message" in entry) || !entry.message || typeof entry.message !== "object" ||
      !("role" in entry.message) || entry.message.role !== role) return undefined;
  const content = "content" in entry.message ? entry.message.content : undefined;
  // Only text blocks: thinking, tool calls and images are skipped.
  return typeof content === "string" ? content : Array.isArray(content)
    ? content.filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text).join("")
    : "";
}

/** Pick by index: 0 is the first item, -1 the last. */
export function pick<T>(items: readonly T[], index: number): T | undefined {
  return items[index < 0 ? items.length + index : index];
}

/** All complete assistant fences on the branch, in order. */
export function codeBlocks(entries: readonly unknown[], shellOnly = false): string[] {
  const blocks: string[] = [];
  for (const entry of entries) {
    const text = messageText(entry, "assistant");
    if (text === undefined) continue;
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

/** Text of every user message; text-less messages (e.g. image-only) stay in the list as "". */
export function userInputs(entries: readonly unknown[]): string[] {
  return entries.map((entry) => messageText(entry, "user")).filter((text) => text !== undefined);
}

/** Visible text of assistant messages that have any (no thinking, no tool-call-only messages). */
export function assistantOutputs(entries: readonly unknown[]): string[] {
  return entries.map((entry) => messageText(entry, "assistant")?.trim()).filter((text): text is string => !!text);
}

/** First (count > 0) or last (count < 0) |count| user/assistant text messages as Markdown. */
export function conversation(entries: readonly unknown[], count: number): string | undefined {
  const messages: string[] = [];
  for (const entry of entries) {
    for (const [role, heading] of [["user", "## User"], ["assistant", "## Assistant"]] as const) {
      const text = messageText(entry, role)?.trim();
      if (text) messages.push(`${heading}\n\n${text}`);
    }
  }
  if (count === 0 || Math.abs(count) > messages.length) return undefined;
  return (count > 0 ? messages.slice(0, count) : messages.slice(count)).join("\n\n");
}

export function register(pi: ExtensionAPI, copy: (text: string) => Promise<void> = copyToClipboard): void {
  const add = (name: string, description: string, what: string, defaultIndex: number,
    select: (branch: readonly unknown[], index: number) => string | undefined) => {
    pi.registerCommand(name, {
      description: `${description} [index, default ${defaultIndex}]`,
      handler: async (args, ctx) => {
        if (ctx.mode !== "tui") throw new Error(`/${name} is only available in TUI mode.`);
        const arg = args.trim();
        if (arg && !/^[+-]?\d+$/.test(arg)) {
          ctx.ui.notify(`/${name}: expected an integer index, got "${arg}".`, "error");
          return;
        }
        const index = arg ? Number(arg) : defaultIndex;
        const text = select(ctx.sessionManager.getBranch(), index);
        if (!text?.trim()) {
          ctx.ui.notify(`No ${what} at ${index} on this branch.`, "warning");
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

  add("copy-command", "Copy an assistant shell code block (bash/sh/zsh/shell)", "shell code block", -1,
    (branch, index) => pick(codeBlocks(branch, true), index));
  add("copy-code", "Copy an assistant fenced code block", "code block", -1,
    (branch, index) => pick(codeBlocks(branch), index));
  add("copy-input", "Copy a user input", "user input", -1,
    (branch, index) => pick(userInputs(branch), index));
  add("copy-output", "Copy an assistant answer (text only, no thinking)", "assistant output", -1,
    (branch, index) => pick(assistantOutputs(branch), index));
  add("copy-conversation", "Copy user and assistant messages (-N last N, N first N)", "conversation", -2,
    conversation);
}

export default register;
