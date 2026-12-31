// Sends the same model replies through two built OpenClaw Gateways (before and after the fix) to real Telegram.
//
//   TELEGRAM_BOT_TOKEN=... node telegram-live.mjs <before-dir> <after-dir> <out-dir>
//   node telegram-live.mjs --check                          checks the token and waits for your message to the bot
//   node telegram-live.mjs <before-dir> <after-dir> <out>   without a token: rehearsal, nothing leaves the machine
//
// No OpenClaw code is patched. channels.telegram.apiRoot points at a small relay in this file:
//  - it holds the bot token. The Gateway only gets a made-up one, so the token can't reach its logs or the traces.
//  - it hands each Gateway the real message that was sent to the bot, and forwards what the Gateway sends to api.telegram.org.
//  - bot setup calls (commands, webhook, profile) are answered here, so the bot isn't changed.
//  - in the "rejected" cases it breaks the formatting of the first send only, so Telegram refuses it and OpenClaw has to retry.
import { execFileSync, spawn } from "node:child_process"; import fs from "node:fs"; import http from "node:http"; import os from "node:os"; import path from "node:path"; import { setTimeout as sleep } from "node:timers/promises";

const PHRASE = "test openclaw";
const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim(); const rehearsal = !token;
const code = "> ```sh\n> echo @copied\n> ```", withText = `${code}\n\nRestart the gateway`;
const CASES = [
  { id: "0-html-text-code-text", title: "HTML: quote ending in a command, then text outside it", reply: "> Run:\n>\n> ```sh\n> echo @copied\n> ```\n\nRestart the gateway" },
  { id: "1-html-quote-then-text", title: "HTML: quote with only the command, then text outside it", reply: withText },
  { id: "2-html-only-command", title: "HTML: quote with only the command", reply: code },
  { id: "3-rich-only-command", title: "Rich: quote with only the command", reply: code, rich: true },
  { id: "4-html-rejected", title: "HTML refused by Telegram, plain retry", reply: code, reject: true },
  { id: "5-rich-rejected", title: "Rich refused by Telegram, plain retry", reply: code, rich: true, reject: true },
];
const SENDS = /^(sendMessage|sendRichMessage|editMessageText)$/;

let fakeId = 500;
async function telegram(method, params = {}) {
  if (rehearsal) return fakeTelegram(method, params);
  for (let tries = 0; ; tries++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params), signal: AbortSignal.timeout(60_000) });
      const json = await res.json();
      if (json.error_code === 429 && tries < 5) { await sleep(((json.parameters?.retry_after ?? 3) + 1) * 1000); continue; }
      return { status: res.status, json };
    } catch (e) {
      // The URL holds the token, so never print the error itself. A send isn't repeated: it may have arrived.
      if (SENDS.test(method) || tries >= 5) throw new Error(`Telegram could not be reached for ${method} (${e?.name})`);
      await sleep(2000);
    }
  }
}
function fakeTelegram(method, p) {
  const ok = (result) => ({ status: 200, json: { ok: true, result } });
  if (method === "getMe") return ok({ id: 123456, is_bot: true, first_name: "Rehearsal", username: "rehearsal_bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false });
  if (method === "getUpdates") return ok([{ update_id: 7, message: { message_id: 3, date: Math.floor(Date.now() / 1000) - 3000, from: { id: 1001, is_bot: false, first_name: "Rehearsal" }, chat: { id: 1001, type: "private", first_name: "Rehearsal" }, text: PHRASE } }]);
  if (method === "getChat") return ok({ id: 1001, type: "private", first_name: "Rehearsal" });
  if (!SENDS.test(method)) return ok(true);
  if (/<broken-on-purpose>/.test(JSON.stringify(p))) return { status: 400, json: { ok: false, error_code: 400, description: "Bad Request: can't parse entities (rehearsal)" } };
  return ok({ message_id: ++fakeId, date: Math.floor(Date.now() / 1000), chat: { id: 1001, type: "private" }, text: p.text, entities: p.entities, rich_message: p.rich_message });
}
async function must(method, params) { const { json } = await telegram(method, params); if (!json.ok) throw new Error(`Telegram refused ${method}: ${json.error_code} ${json.description}`); return json.result; }

async function findMessage(minutes) {
  const me = await must("getMe"); console.log(rehearsal ? "No token set: rehearsal, nothing is sent to Telegram." : "The bot token works.");
  const end = Date.now() + minutes * 60_000; let told = false;
  while (Date.now() < end) {
    const updates = await must("getUpdates", { timeout: 20, allowed_updates: ["message"] });
    const hit = updates.filter((u) => u.message?.chat?.type === "private" && (u.message.text ?? "").trim().toLowerCase() === PHRASE).at(-1);
    if (hit) { console.log("Found your message to the bot."); return { me, update: hit }; }
    if (!told) { told = true; console.log(`Waiting: open your bot in Telegram and send it exactly: ${PHRASE}`); }
    await sleep(1500);
  }
  throw new Error(`No "${PHRASE}" message reached the bot.`);
}

async function run(repo, side, c, { me, update }, port) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-live-")); const f = (n) => path.join(root, n);
  const { from, chat } = update.message; const trace = []; let broken = false, served = false;
  const hide = (v) => JSON.parse(JSON.stringify(v ?? null).replaceAll(String(chat.id), "CHAT_ID"));
  const relay = http.createServer(async (req, res) => {
    const chunks = []; for await (const d of req) chunks.push(d);
    const url = new URL(req.url, "http://x"), method = url.pathname.split("/").pop(); const raw = Buffer.concat(chunks).toString();
    let p; try { p = JSON.parse(raw || "{}"); } catch { p = Object.fromEntries(new URLSearchParams(raw)); }
    const answer = ({ status, json }) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(json)); };
    const ok = (result) => answer({ status: 200, json: { ok: true, result } });
    try {
      if (method === "getUpdates") { const off = Number(p.offset ?? url.searchParams.get("offset") ?? 0); if (off > update.update_id || served) { await sleep(1500); return ok([]); } served = off <= update.update_id; return ok([update]); }
      if (method === "getMe") return ok(me);
      if (method === "getChat" || method === "sendChatAction") return answer(await telegram(method, p));
      if (method === "getMyCommands") return ok([]);
      if (!SENDS.test(method)) return ok(true);
      let out = p; const entry = { method, sentByOpenClaw: hide(p) };
      if (c.reject && !broken) {
        broken = true; out = structuredClone(p);
        if (out.rich_message) out.rich_message = { html: "<blockquote><broken-on-purpose>" }; else out.text += "<broken-on-purpose>";
        entry.changedByTest = "formatting broken on purpose before it went to Telegram"; entry.forwarded = hide(out);
      }
      const r = await telegram(method, out); let json = r.json, status = r.status;
      const { text, entities, rich_message, message_id } = json.result ?? {};
      entry.telegram = json.ok ? { status, ok: true, message_id, text, entities: entities ?? [], ...(rich_message ? { rich_message: hide(rich_message) } : {}) } : { status, ok: false, description: json.description };
      if (entry.changedByTest && (json.ok || !/RICH_MESSAGE_[A-Z_]+_INVALID|parse entities|find end of the entity|can't parse InputRichBlock/i.test(json.description))) {
        // Telegram answered in another way than a formatting error, so return one and say so in the trace.
        if (json.ok) await telegram("deleteMessage", { chat_id: chat.id, message_id });
        status = 400; json = { ok: false, error_code: 400, description: "Bad Request: can't parse entities" }; entry.returnedToOpenClaw = `${json.description} (made by the test)`;
      }
      trace.push(entry); answer({ status, json });
    } catch (e) { trace.push({ method, relayError: String(e.message) }); answer({ status: 502, json: { ok: false, error_code: 502, description: "relay error" } }); }
  });
  await new Promise((r) => relay.listen(port, "127.0.0.1", r));
  const { applyMockOpenAiModelConfig } = await import(path.join(repo, "scripts/e2e/lib/fixtures/mock-openai-config.mjs"));
  const cfg = { gateway: { mode: "local", bind: "loopback", port: port + 1, auth: { mode: "token", token: "synthetic-gateway-token" }, controlUi: { enabled: false } }, agents: { defaults: { workspace: f("workspace"), skipBootstrap: true } },
    channels: { telegram: { enabled: true, botToken: `${me.id}:synthetic-token-aaaaaaaaaaaaaaaaaaaaaaaaaaa`, apiRoot: `http://127.0.0.1:${port}`, dmPolicy: "allowlist", allowFrom: [String(from.id)], streaming: { mode: "off" }, richMessages: !!c.rich } }, plugins: { entries: { telegram: { enabled: true } } } };
  applyMockOpenAiModelConfig(cfg, { mockPort: port + 2 });
  for (const d of ["state", "workspace", "home"]) fs.mkdirSync(f(d)); fs.writeFileSync(f("state/openclaw.json"), JSON.stringify(cfg)); fs.writeFileSync(f("model.json"), JSON.stringify({ text: c.reply }));
  const env = { PATH: process.env.PATH, HOME: f("home"), TMPDIR: root, OPENAI_API_KEY: "synthetic-model-key", OPENCLAW_STATE_DIR: f("state"), OPENCLAW_CONFIG_PATH: f("state/openclaw.json"), OPENCLAW_NO_RESPAWN: "1", OPENCLAW_SKIP_STARTUP_MODEL_PREWARM: "1" };
  const logs = fs.openSync(f("gateway.log"), "a"); const go = (args, extra = {}) => spawn(process.execPath, args, { cwd: repo, env: { ...env, ...extra }, stdio: ["ignore", logs, logs] });
  await must("sendMessage", { chat_id: chat.id, text: `${side.toUpperCase()} the fix\n${c.title}` });
  const model = go(["scripts/e2e/mock-openai-server.mjs"], { MOCK_PORT: String(port + 2), MOCK_RESPONSE_CONTROL: f("model.json") });
  const gateway = go([path.join(repo, "dist/index.js"), "gateway", "--port", String(port + 1), "--bind", "loopback"]);
  const want = c.reject ? 2 : 1, end = Date.now() + 180_000;
  while (Date.now() < end && gateway.exitCode === null && trace.length < want) await sleep(300);
  await sleep(4000); // anything sent after the reply belongs in the trace too
  if (trace.length < want) { let log = fs.readFileSync(f("gateway.log"), "utf8").slice(-4000); for (const s of [from.id, from.username, from.first_name, from.last_name, me.username]) if (s) log = log.replaceAll(String(s), "HIDDEN"); console.error(log); }
  for (const p of [gateway, model]) p.kill("SIGTERM"); await sleep(1500); for (const p of [gateway, model]) p.kill("SIGKILL");
  relay.closeAllConnections(); relay.close(); fs.closeSync(logs); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  if (trace.length < want || trace.some((t) => t.relayError) || !trace.at(-1).telegram.ok) throw new Error(`${side} / ${c.title}: the reply did not arrive`);
  return trace;
}

try {
  if (process.argv[2] === "--check") { await findMessage(15); process.exit(0); }
  const [before, after, out] = process.argv.slice(2).map((p) => path.resolve(p)); const found = await findMessage(15); fs.mkdirSync(out, { recursive: true });
  const commit = (d) => execFileSync("git", ["-C", d, "rev-parse", "HEAD"]).toString().trim(); let port = 18890;
  const result = { telegram: rehearsal ? "REHEARSAL, not Telegram" : "https://api.telegram.org", ranAt: new Date().toISOString(), node: process.version, commits: { before: commit(before), after: commit(after) }, cases: [] };
  for (const c of CASES) {
    const row = { id: c.id, title: c.title, modelReply: c.reply, richMessages: !!c.rich };
    for (const [side, dir] of [["before", before], ["after", after]]) {
      row[side] = await run(dir, side, c, found, port); port += 3; const last = row[side].at(-1).telegram;
      console.log(`${side.padEnd(6)} | ${c.title} | ${row[side].map((t) => t.telegram.status).join(" then ")} | ${JSON.stringify(last.rich_message ?? { text: last.text, entities: last.entities })}`);
    }
    result.cases.push(row); fs.writeFileSync(path.join(out, "telegram-live.json"), JSON.stringify(result, null, 2));
  }
  await must("sendMessage", { chat_id: found.update.message.chat.id, text: `Done. All ${CASES.length * 2} replies are above, in pairs: before, then after.` });
  console.log("Done."); process.exit(0);
} catch (e) { console.error(`Stopped: ${e.message}`); process.exit(1); }
