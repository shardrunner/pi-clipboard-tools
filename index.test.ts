import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { codeBlocks, conversation, pick, register, userInputs } from "./index.ts";

const assistant = (text: string) => ({
  type: "message", message: { role: "assistant", content: [{ type: "text", text }] },
});
const user = (content: unknown) => ({ type: "message", message: { role: "user", content } });

function commandFixture(copy: (text: string) => Promise<void>) {
  type Handler = Parameters<ExtensionAPI["registerCommand"]>[1]["handler"];
  const handlers = new Map<string, Handler>();
  const notices: Array<[string, string]> = [];
  register({ registerCommand: (name: string, command: { handler: Handler }) => {
    handlers.set(name, command.handler);
  } } as ExtensionAPI, copy);

  return {
    handlers,
    notices,
    async run(name: string, branch: readonly unknown[], mode = "tui", args = "") {
      const handler = handlers.get(name);
      assert.ok(handler, `Command ${name} was not registered`);
      // Stub only the context fields these commands use.
      await handler(args, {
        mode,
        hasUI: mode === "tui" || mode === "rpc",
        sessionManager: { getBranch: () => branch },
        ui: { notify: (message: string, type: string) => notices.push([message, type]) },
      } as unknown as Parameters<Handler>[1]);
    },
  };
}

test("copies the last shell fence on the active branch, without reflowing its contents", async () => {
  let copied = "";
  const { run, notices } = commandFixture(async (text) => { copied = text; });
  const branch = [
    assistant("```bash\nold\n```"),
    assistant("```python\nnot a shell command\n```\n```sh\nprintf '%s' \\\n  'hello world'\n```"),
  ];
  await run("copy-command", branch);
  assert.equal(copied, "printf '%s' \\\n  'hello world'");
  assert.match(notices[0][0], /Copied/);
});

test("copy-code copies the last complete assistant fence, including unlabelled blocks", async () => {
  let copied: string | undefined;
  const { run, notices } = commandFixture(async (text) => { copied = text; });
  const branch = [
    assistant("```bash\necho old\n```"),
    { type: "message", message: { role: "user", content: "```python\nnot this\n```" } },
    assistant("```python\nprint('hello')\n```\n~~~\nline one\n  line two\n~~~\n```js\nunfinished"),
  ];
  assert.equal(pick(codeBlocks(branch), -1), "line one\n  line two");
  await run("copy-code", branch);
  assert.equal(copied, "line one\n  line two");
  assert.deepEqual(notices, [["Copied code block to clipboard.", "info"]]);
});

test("copies blocks closed by longer matching fences", async () => {
  for (const marker of ["`", "~"]) {
    const text = `${marker.repeat(3)}bash\necho safe\n  echo kept\n${marker.repeat(5)}`;
    const branch = [assistant(text)];
    const expected = "echo safe\n  echo kept";
    const copied: string[] = [];
    const { run } = commandFixture(async (value) => { copied.push(value); });
    assert.equal(pick(codeBlocks(branch, true), -1), expected);
    assert.equal(pick(codeBlocks(branch), -1), expected);
    await run("copy-command", branch);
    await run("copy-code", branch);
    assert.deepEqual(copied, [expected, expected]);
  }
});

test("rejects closing fences that are shorter or mix marker characters", () => {
  for (const marker of ["`", "~"]) {
    const other = marker === "`" ? "~" : "`";
    for (const closing of [marker.repeat(3), marker.repeat(4) + other]) {
      const branch = [assistant(`${marker.repeat(4)}bash\necho incomplete\n${closing}`)];
      assert.equal(pick(codeBlocks(branch, true), -1), undefined);
      assert.equal(pick(codeBlocks(branch), -1), undefined);
    }
  }
});

test("does not copy nested shell examples from a non-shell fence with a longer close", () => {
  const nested = "```bash\necho example\n```";
  const branch = [
    assistant("```sh\necho safe\n```"),
    assistant(`\`\`\`\`markdown\n${nested}\n\`\`\`\`\``),
  ];
  assert.equal(pick(codeBlocks(branch, true), -1), "echo safe");
  assert.equal(pick(codeBlocks(branch), -1), nested);
});

test("copy-code leaves the clipboard alone without a complete block", async () => {
  let copied = false;
  const { run, notices } = commandFixture(async () => { copied = true; });
  await run("copy-code", [assistant("```python\nunfinished")]);
  assert.equal(copied, false);
  assert.deepEqual(notices, [["No code block at -1 on this branch.", "warning"]]);
});

test("copy-code reports clipboard errors", async () => {
  const { run, notices } = commandFixture(async () => { throw new Error("clipboard unavailable"); });
  await run("copy-code", [assistant("```python\nprint(1)\n```")]);
  assert.deepEqual(notices, [["Could not copy code block: clipboard unavailable", "error"]]);
});

test("copies the last user input on the active branch, preserving multiline text", async () => {
  let copied: string | undefined;
  const { handlers, run, notices } = commandFixture(async (text) => { copied = text; });
  assert.ok(handlers.has("copy-command"));
  assert.ok(handlers.has("copy-input"));
  const branch = [
    { type: "message", message: { role: "user", content: "old input" } },
    assistant("response"),
    { type: "message", message: { role: "user", content: [{ type: "text", text: "first line\n" }, { type: "image", data: "abc" }, { type: "text", text: "second line  " }] } },
    assistant("later response"),
  ];
  await run("copy-input", branch);
  assert.equal(copied, "first line\nsecond line  ");
  assert.deepEqual(notices, [["Copied user input to clipboard.", "info"]]);
});

test("copy-input does not copy older input when the latest user message has no text", async () => {
  let copied = false;
  const { run, notices } = commandFixture(async () => { copied = true; });
  const branch = [
    { type: "message", message: { role: "user", content: "old input" } },
    { type: "message", message: { role: "user", content: [{ type: "image", data: "abc" }] } },
  ];
  assert.equal(pick(userInputs(branch), -1), "");
  await run("copy-input", branch);
  assert.equal(copied, false);
  assert.deepEqual(notices, [["No user input at -1 on this branch.", "warning"]]);
});

test("copy-input reports clipboard errors", async () => {
  const { run, notices } = commandFixture(async () => { throw new Error("clipboard unavailable"); });
  await run("copy-input", [{ type: "message", message: { role: "user", content: "hello" } }]);
  assert.deepEqual(notices, [["Could not copy user input: clipboard unavailable", "error"]]);
});

test("ignores untagged, non-shell, incomplete, and non-assistant text", () => {
  const entries = [
    assistant("```bash\necho safe\n```"),
    { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "```bash\necho wrong\n```" }] } },
    assistant("```\necho unknown\n```\n```python\nprint('wrong')\n```\n```bash\nunfinished"),
  ];
  assert.deepEqual(codeBlocks(entries, true), ["echo safe"]);
  assert.deepEqual(codeBlocks([assistant("`echo inline`")], true), []);
});

test("reports missing commands without replacing the clipboard", async () => {
  let copied = false;
  const { run, notices } = commandFixture(async () => { copied = true; });
  await run("copy-command", [assistant("No commands here.")]);
  assert.equal(copied, false);
  assert.match(notices[0][0], /No shell code block/);
});

test("all copy commands reject non-TUI modes without clipboard or UI writes", async () => {
  let copies = 0;
  const { run, notices } = commandFixture(async () => { copies++; });
  const branch = [
    assistant("```bash\necho safe\n```"),
    { type: "message", message: { role: "user", content: "user input" } },
  ];
  for (const mode of ["print", "json", "rpc"]) {
    for (const name of ["copy-command", "copy-code", "copy-input", "copy-output", "copy-conversation"]) {
      await assert.rejects(run(name, branch, mode), /only available in TUI mode/);
    }
  }
  assert.equal(copies, 0);
  assert.deepEqual(notices, []);
});

test("clipboard failures are visible", async () => {
  const { run, notices } = commandFixture(async () => { throw new Error("clipboard unavailable"); });
  await run("copy-command", [assistant("```bash\necho ok\n```")]);
  assert.deepEqual(notices, [["Could not copy shell code block: clipboard unavailable", "error"]]);
});

test("index selects blocks counting from either end", async () => {
  const copied: string[] = [];
  const { run, notices } = commandFixture(async (text) => { copied.push(text); });
  const branch = [assistant("```bash\none\n```\n```python\npy\n```"), assistant("```sh\ntwo\n```\n```zsh\nthree\n```")];
  await run("copy-command", branch, "tui", "0");
  await run("copy-command", branch, "tui", "-2");
  await run("copy-code", branch, "tui", "1");
  assert.deepEqual(copied, ["one", "two", "py"]);
  await run("copy-command", branch, "tui", "3");
  await run("copy-command", branch, "tui", "-4");
  await run("copy-command", branch, "tui", "last");
  assert.equal(copied.length, 3);
  assert.deepEqual(notices.slice(3), [
    ["No shell code block at 3 on this branch.", "warning"],
    ["No shell code block at -4 on this branch.", "warning"],
    ['/copy-command: expected an integer index, got "last".', "error"],
  ]);
});

test("copy-output copies assistant text, skipping thinking and tool-call-only messages", async () => {
  const copied: string[] = [];
  const { run } = commandFixture(async (text) => { copied.push(text); });
  const branch = [
    user("question"),
    { type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Let me check." }, { type: "toolCall", name: "bash" }] } },
    { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "tool output" }] } },
    { type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] } },
    { type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "done" }, { type: "text", text: "Final answer.\n" }] } },
  ];
  await run("copy-output", branch);
  await run("copy-output", branch, "tui", "-2");
  assert.deepEqual(copied, ["Final answer.", "Let me check."]);
});

test("copy-conversation copies the last or first N user/assistant messages", async () => {
  const copied: string[] = [];
  const { run, notices } = commandFixture(async (text) => { copied.push(text); });
  const branch = [
    user("first"),
    { type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "secret" }, { type: "text", text: "interim" }] } },
    { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "tool output" }] } },
    assistant("answer one"),
    user([{ type: "image", data: "abc" }]),
    user("second"),
    assistant("answer two"),
  ];
  await run("copy-conversation", branch);
  await run("copy-conversation", branch, "tui", "2");
  assert.deepEqual(copied, [
    "## User\n\nsecond\n\n## Assistant\n\nanswer two",
    "## User\n\nfirst\n\n## Assistant\n\ninterim",
  ]);
  assert.equal(conversation(branch, -5)?.split("## ").length, 6);
  assert.equal(conversation(branch, -6), undefined);
  await run("copy-conversation", branch, "tui", "0");
  assert.deepEqual(notices.at(-1), ["No conversation at 0 on this branch.", "warning"]);
});
