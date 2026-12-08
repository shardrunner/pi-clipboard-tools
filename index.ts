import { copyToClipboard, type ExtensionAPI, type SessionEntry } from "@earendil-works/pi-coding-agent";

const shellLanguages = new Set(["bash", "sh", "zsh", "shell"]);

/** Branch entries minus those Pi omitted from context (e.g. failed auto-retry attempts). */
function activeEntries(branch: readonly SessionEntry[]): SessionEntry[] {
  const omitted = new Set(branch.flatMap((e) => e.type === "context_edit" && e.replacement === null ? [e.targetId] : []));
  return branch.filter((e) => !omitted.has(e.id));
}

/** Text blocks of a user/assistant message (thinking, tool calls, images skipped); undefined for other entries. */
function textBlocks(entry: SessionEntry, role: "user" | "assistant"): string[] | undefined {
  if (entry.type !== "message" || entry.message.role !== role) return undefined;
  const content = entry.message.content;
  return typeof content === "string" ? [content] : content.flatMap((block) => block.type === "text" ? [block.text] : []);
}

/** Assistant text blocks render as separate Markdown, so keep them apart; user text is joined as Pi joins it. */
function messageText(entry: SessionEntry, role: "user" | "assistant"): string | undefined {
  return textBlocks(entry, role)?.filter((text) => text.trim()).join(role === "assistant" ? "\n\n" : "");
}

/** Complete fenced blocks in Markdown text; a closer may be longer than its opener, an unclosed fence is dropped. */
function fences(text: string): Array<{ info: string; body: string }> {
  const found: Array<{ info: string; body: string }> = [];
  let open: { marker: string; info: string; lines: string[] } | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (open) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === open.marker[0] && close[1].length >= open.marker.length) {
        found.push({ info: open.info, body: open.lines.join("\n") });
        open = undefined;
      } else open.lines.push(line);
    } else {
      const start = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      // A backtick fence's info string cannot contain backticks; such a line is inline code.
      if (start && !(start[1][0] === "`" && start[2].includes("`"))) open = { marker: start[1], info: start[2].trim(), lines: [] };
    }
  }
  return found;
}

/** All complete assistant fences on the branch, in order. */
export function codeBlocks(branch: readonly SessionEntry[], shellOnly = false): string[] {
  return activeEntries(branch).flatMap((entry) => textBlocks(entry, "assistant") ?? []).flatMap(fences)
    .filter(({ info, body }) => body.trim() && (!shellOnly || shellLanguages.has(info.toLowerCase())))
    .map(({ body }) => body);
}

/** First (count > 0) or last (count < 0) |count| user/assistant text messages as Markdown. */
function conversation(branch: readonly SessionEntry[], count: number): string | undefined {
  const messages: string[] = [];
  for (const entry of activeEntries(branch)) {
    for (const [role, heading] of [["user", "## User"], ["assistant", "## Assistant"]] as const) {
      // Strip only blank edge lines: leading indentation can be Markdown (indented code).
      const text = messageText(entry, role)?.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
      if (text) messages.push(`${heading}\n\n${text}`);
    }
  }
  if (count === 0 || Math.abs(count) > messages.length) return undefined;
  return (count > 0 ? messages.slice(0, count) : messages.slice(count)).join("\n\n");
}

export function register(pi: ExtensionAPI, copy: (text: string) => Promise<void> = copyToClipboard): void {
  const add = (name: string, description: string, what: string, argName: "index" | "count", defaultArg: number,
    select: (branch: readonly SessionEntry[], arg: number) => string | undefined) => {
    pi.registerCommand(name, {
      description: `${description} [${argName}, default ${defaultArg}]`,
      handler: async (args, ctx) => {
        if (ctx.mode !== "tui") throw new Error(`/${name} is only available in TUI mode.`);
        const raw = args.trim();
        const arg = raw ? Number(raw) : defaultArg;
        if (raw && (!/^[+-]?\d+$/.test(raw) || !Number.isSafeInteger(arg))) {
          ctx.ui.notify(`/${name}: expected an integer ${argName}, got "${raw}".`, "error");
          return;
        }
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
    (branch, index) => activeEntries(branch).flatMap((entry) => textBlocks(entry, "user")?.join("") ?? []).at(index));
  add("copy-output", "Copy an assistant answer (text only, no thinking)", "assistant output", "index", -1,
    (branch, index) => activeEntries(branch).flatMap((entry) => messageText(entry, "assistant")?.trim() || []).at(index));
  add("copy-conversation", "Copy user and assistant messages (-N last N, N first N)", "conversation", "count", -2,
    conversation);
}

export default register;
