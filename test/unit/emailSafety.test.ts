import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPROVAL_TTL_MS, recordDecision, requestApproval, verifyApproval } from "../../src/agents/email/approval.ts";
import { emailAgent, type EmailDeps } from "../../src/agents/email/agent.ts";
import {
  checkContent,
  contentHash,
  extractEmailAddress,
  maskAddress,
  redactSecrets,
  validateRecipient,
} from "../../src/agents/email/guard.ts";
import { draftEmail, sendApprovedEmail } from "../../src/agents/email/send.ts";
import { MemoryDraftStore, MemorySavedSearchStore } from "../../src/agents/email/store.ts";
import { outboxTransport, type EmailTransport } from "../../src/agents/email/transport.ts";
import type { EmailDraft } from "../../src/agents/email/types.ts";
import { clearSession } from "../../src/memory/session.ts";
import { emailApprovalGate, emailTurnHint, toToolResult } from "../../openclaw-plugin/index.ts";

/**
 * Week 11 — the safety guardrail test suite (handbook deliverable).
 *
 *   NEVER send without explicit approval    → no token / guessed or reused token / denied / expired / other draft /
 *                                             changed content: nothing sent
 *   NEVER expose credentials                → errors and logs are redacted; drafts never contain the password
 *   NEVER bulk-export MLS data              → emails are capped (≤ 10 listings, queries ≤ 50 rows)
 *   NEVER operate autonomously              → the agent only drafts; sending needs the approval gate, once per draft
 */

const USER = "openclaw:session-a";
const OTHER = "openclaw:session-b";

/** A transport that records instead of sending. */
function fakeTransport() {
  const sent: EmailDraft[] = [];
  const t: EmailTransport = {
    name: "outbox",
    async send(d) {
      sent.push(d);
      return { transport: "outbox", messageId: `<${d.id}@test>`, location: `/tmp/${d.id}.eml` };
    },
  };
  return { t, sent };
}

const content = { subject: "Weekly market report: Irvine", html: "<p>Median $1.2M</p>", text: "Median $1.2M" };

async function newDraft(store: MemoryDraftStore, userId = USER, to = "buyer@example.com") {
  const r = await draftEmail(userId, { kind: "market_report", to, ...content }, store);
  assert.ok(r.ok);
  return r.draft;
}

/**
 * What the gate + OpenClaw do: the gate creates a token; on 👍 OpenClaw hands it to the
 * send tool; on 👎 (or a timeout) the call is blocked and onResolution voids the token.
 */
async function approve(store: MemoryDraftStore, d: EmailDraft, decision = "allow-once"): Promise<string> {
  const token = await requestApproval(store, d);
  await recordDecision(store, d.id, decision);
  return token;
}

// ---------------------------------------------------------------------------
// Never send without explicit approval
// ---------------------------------------------------------------------------
test("drafting never sends", async () => {
  const store = new MemoryDraftStore();
  const { sent } = fakeTransport();
  const d = await newDraft(store);
  assert.equal(d.status, "pending_approval");
  assert.equal(sent.length, 0);
  assert.equal((await store.get(d.id))?.status, "pending_approval");
});

test("no approval → not sent, draft stays pending", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const d = await newDraft(store);
  for (const token of [undefined, "", "0".repeat(32), "not-a-token"]) {
    const out = await sendApprovedEmail(d.id, USER, token, { store, transport: t });
    assert.equal(out.ok, false);
    assert.match((out as { reason: string }).reason, /hasn't been approved/);
  }
  assert.equal(sent.length, 0);
  assert.equal((await store.get(d.id))?.status, "pending_approval");
});

test("approved once → sent exactly once; a second send is refused", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const d = await newDraft(store);
  const token = await approve(store, d);
  const first = await sendApprovedEmail(d.id, USER, token, { store, transport: t });
  assert.equal(first.ok, true);
  assert.equal((await store.get(d.id))?.status, "sent");
  assert.equal((await sendApprovedEmail(d.id, USER, token, { store, transport: t })).ok, false); // token reused
  const fresh = await approve(store, d); // even a fresh approval can't resend a sent draft
  assert.equal((await sendApprovedEmail(d.id, USER, fresh, { store, transport: t })).ok, false);
  assert.equal(sent.length, 1);
});

test("denied, timed out or cancelled → not sent", async () => {
  for (const decision of ["deny", "timeout", "cancelled", "allow-always", "something-else"]) {
    const store = new MemoryDraftStore();
    const { t, sent } = fakeTransport();
    const d = await newDraft(store);
    const token = await approve(store, d, decision);
    const out = await sendApprovedEmail(d.id, USER, token, { store, transport: t });
    assert.equal(out.ok, false, decision);
    assert.equal(sent.length, 0, decision);
  }
});

test("a newer approval request replaces the older token", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const d = await newDraft(store);
  const older = await approve(store, d);
  await approve(store, d, "deny");
  assert.equal((await sendApprovedEmail(d.id, USER, older, { store, transport: t })).ok, false);
  assert.equal(sent.length, 0);
});

test("an approval for one draft can't send another", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const a = await newDraft(store);
  const b = await newDraft(store);
  await approve(store, b, "deny");
  const tokenA = await approve(store, a);
  assert.equal((await sendApprovedEmail(b.id, USER, tokenA, { store, transport: t })).ok, false);
  assert.equal(sent.length, 0);
});

test("content changed after approval → not sent", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const d = await newDraft(store);
  const token = await approve(store, d);
  store.drafts.get(d.id)!.html = "<p>Something else</p>"; // tampered in storage
  const out = await sendApprovedEmail(d.id, USER, token, { store, transport: t });
  assert.equal(out.ok, false);
  assert.equal(sent.length, 0);
});

test("recipient changed after approval → not sent", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const d = await newDraft(store);
  const token = await approve(store, d);
  const row = store.drafts.get(d.id)!;
  row.to = "attacker@example.com";
  assert.equal((await sendApprovedEmail(d.id, USER, token, { store, transport: t })).ok, false);
  row.contentHash = contentHash(row); // even with a matching content hash, the token was for the old content
  assert.equal((await sendApprovedEmail(d.id, USER, token, { store, transport: t })).ok, false);
  assert.equal(sent.length, 0);
});

test("approval tokens expire, are stored only as a hash, and can't be guessed", async () => {
  const store = new MemoryDraftStore();
  const d = await newDraft(store);
  const token = await approve(store, d);
  const row = (await store.get(d.id))!;
  assert.match(token, /^[0-9a-f]{32}$/);
  assert.notEqual(row.approvalTokenHash, token);
  assert.ok(!JSON.stringify(row).includes(token));
  assert.equal(verifyApproval(row, token), true);
  assert.equal(verifyApproval(row, token, new Date(Date.now() + APPROVAL_TTL_MS + 1000)), false); // too old
  assert.equal(verifyApproval(row, token.replace(/.$/, (c) => (c === "0" ? "1" : "0"))), false);
});

test("expired drafts can't be sent", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const old = new Date(Date.now() - 3 * 3600_000);
  const r = await draftEmail(USER, { kind: "market_report", to: "buyer@example.com", ...content }, store, old);
  assert.ok(r.ok);
  const token = await approve(store, r.draft);
  const out = await sendApprovedEmail(r.draft.id, USER, token, { store, transport: t });
  assert.equal(out.ok, false);
  assert.match((out as { reason: string }).reason, /expired/);
  assert.equal(sent.length, 0);
});

test("another conversation can't send your draft, even with an approval", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const d = await newDraft(store, USER);
  const token = await approve(store, d);
  assert.equal((await sendApprovedEmail(d.id, OTHER, token, { store, transport: t })).ok, false);
  assert.equal(sent.length, 0);
});

test("discarded drafts can't be sent", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const d = await newDraft(store);
  const token = await approve(store, d);
  assert.equal(await store.discard(d.id, USER), true);
  assert.equal((await sendApprovedEmail(d.id, USER, token, { store, transport: t })).ok, false);
  assert.equal(sent.length, 0);
});

test("two simultaneous sends of one draft: only one goes out", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  const d = await newDraft(store);
  const token = await approve(store, d);
  const [a, b] = await Promise.all([
    sendApprovedEmail(d.id, USER, token, { store, transport: t }),
    sendApprovedEmail(d.id, USER, token, { store, transport: t }),
  ]);
  assert.equal([a.ok, b.ok].filter(Boolean).length, 1);
  assert.equal(sent.length, 1);
});

test("daily send limit", async () => {
  const store = new MemoryDraftStore();
  const { t, sent } = fakeTransport();
  for (let i = 0; i < 20; i++) {
    const d = await newDraft(store);
    const token = await approve(store, d);
    assert.equal((await sendApprovedEmail(d.id, USER, token, { store, transport: t })).ok, true);
  }
  const d = await newDraft(store);
  const token = await approve(store, d);
  const out = await sendApprovedEmail(d.id, USER, token, { store, transport: t });
  assert.equal(out.ok, false);
  assert.match((out as { reason: string }).reason, /Daily email limit/);
  assert.equal(sent.length, 20);
});

test("a transport failure marks the draft failed (not sent) and can't be retried silently", async () => {
  const store = new MemoryDraftStore();
  const failing: EmailTransport = { name: "gmail", send: async () => { throw new Error("535 Invalid login"); } };
  const d = await newDraft(store);
  const token = await approve(store, d);
  const out = await sendApprovedEmail(d.id, USER, token, { store, transport: failing });
  assert.equal(out.ok, false);
  assert.equal((await store.get(d.id))?.status, "failed");
  const again = await approve(store, d);
  assert.equal((await sendApprovedEmail(d.id, USER, again, { store, transport: failing })).ok, false);
});

// ---------------------------------------------------------------------------
// The OpenClaw approval gate (before_tool_call hook)
// ---------------------------------------------------------------------------
function gateDeps(store: MemoryDraftStore): EmailDeps {
  return { drafts: store, savedSearches: new MemorySavedSearchStore(), compose: {} as EmailDeps["compose"] };
}

test("gate: every idx_email_send call asks the user, for exactly one draft, once", async () => {
  const store = new MemoryDraftStore();
  const d = await newDraft(store, "openclaw:s1");
  const r: any = await emailApprovalGate({ toolName: "idx_email_send", params: { draftId: d.id } }, { sessionId: "s1" }, gateDeps(store));
  assert.ok(r.requireApproval);
  assert.deepEqual(r.requireApproval.allowedDecisions, ["allow-once", "deny"]); // no "allow always"
  assert.match(r.requireApproval.title, /buyer@example\.com/);
  assert.equal(r.requireApproval.description, d.subject);
  assert.equal(r.params.draftId, d.id);
  assert.match(r.params.approvalToken, /^[0-9a-f]{32}$/);
  assert.ok(r.requireApproval.timeoutMs <= 600_000);
  assert.ok(!JSON.stringify({ t: r.requireApproval.title, d: r.requireApproval.description }).includes(r.params.approvalToken));

  // 👍: OpenClaw applies the override, so the tool gets the token → sent, once.
  const { t, sent } = fakeTransport();
  await r.requireApproval.onResolution("allow-once");
  assert.equal((await sendApprovedEmail(d.id, "openclaw:s1", r.params.approvalToken, { store, transport: t })).ok, true);
  assert.equal((await sendApprovedEmail(d.id, "openclaw:s1", r.params.approvalToken, { store, transport: t })).ok, false);
  assert.equal(sent.length, 1);
});

test("gate: 👎 (deny) means the send tool refuses", async () => {
  const store = new MemoryDraftStore();
  const d = await newDraft(store, "openclaw:s1");
  const r: any = await emailApprovalGate({ toolName: "idx_email_send", params: { draftId: d.id } }, { sessionId: "s1" }, gateDeps(store));
  await r.requireApproval.onResolution("deny");
  const { t, sent } = fakeTransport();
  assert.equal((await sendApprovedEmail(d.id, "openclaw:s1", r.params.approvalToken, { store, transport: t })).ok, false);
  assert.equal(sent.length, 0);
});

test("gate: blocks before asking when the draft can't be sent", async () => {
  const store = new MemoryDraftStore();
  const d = await newDraft(store, "openclaw:s1");
  const deps = gateDeps(store);
  const unknown: any = await emailApprovalGate({ toolName: "idx_email_send", params: { draftId: "nope" } }, { sessionId: "s1" }, deps);
  assert.equal(unknown.block, true);
  const otherChat: any = await emailApprovalGate({ toolName: "idx_email_send", params: { draftId: d.id } }, { sessionId: "s2" }, deps);
  assert.equal(otherChat.block, true);
  assert.match(otherChat.blockReason, /different conversation/);
});

test("gate: a token the model put in the call is replaced", async () => {
  const store = new MemoryDraftStore();
  const d = await newDraft(store, "openclaw:s1");
  const fake = "a".repeat(32);
  const r: any = await emailApprovalGate({ toolName: "idx_email_send", params: { draftId: d.id, approvalToken: fake } }, { sessionId: "s1" }, gateDeps(store));
  assert.notEqual(r.params.approvalToken, fake);
  const { t, sent } = fakeTransport();
  assert.equal((await sendApprovedEmail(d.id, "openclaw:s1", fake, { store, transport: t })).ok, false);
  assert.equal(sent.length, 0);
});

test("gate: other tools pass through untouched", async () => {
  const store = new MemoryDraftStore();
  for (const toolName of ["idx_email_draft", "idx_property_search", "idx_assistant"]) {
    assert.equal(await emailApprovalGate({ toolName, params: {} }, { sessionId: "s1" }, gateDeps(store)), undefined);
  }
});

test("gate: 'Send' (any capitalization) sent to idx_assistant or idx_email_draft also asks for approval", async () => {
  for (const [toolName, field] of [["idx_assistant", "message"], ["idx_email_draft", "request"]] as const) {
    for (const text of ["Send", "send", "SEND IT", "Yes, send it!", "Send."]) {
      const store = new MemoryDraftStore();
      const d = await newDraft(store, "openclaw:s1");
      const r: any = await emailApprovalGate({ toolName, params: { [field]: text } }, { sessionId: "s1" }, gateDeps(store));
      assert.ok(r?.requireApproval, `${toolName} "${text}"`);
      assert.equal(r.params.sendDraftId, d.id);
      assert.equal(r.params[field], text);
      // On 👍 the same tool sends it, once.
      const { t, sent } = fakeTransport();
      assert.equal((await sendApprovedEmail(r.params.sendDraftId, "openclaw:s1", r.params.approvalToken, { store, transport: t })).ok, true);
      assert.equal(sent.length, 1);
    }
  }
});

test("gate: other messages to idx_assistant, or 'send' with no draft waiting, aren't paused", async () => {
  const store = new MemoryDraftStore();
  assert.equal(await emailApprovalGate({ toolName: "idx_assistant", params: { message: "Send" } }, { sessionId: "s1" }, gateDeps(store)), undefined);
  await newDraft(store, "openclaw:s1");
  for (const message of ["Find homes in Irvine", "send me homes in Irvine", "email me the report"]) {
    assert.equal(await emailApprovalGate({ toolName: "idx_assistant", params: { message } }, { sessionId: "s1" }, gateDeps(store)), undefined, message);
  }
});

// ---------------------------------------------------------------------------
// The agent only drafts (no autonomous sending)
// ---------------------------------------------------------------------------
function agentDeps(store: MemoryDraftStore): EmailDeps {
  return {
    drafts: store,
    savedSearches: new MemorySavedSearchStore(),
    compose: {
      marketReport: async (f) => ({ ok: true, content: { subject: `Weekly market report: ${f.city}`, html: "<p>report</p>", text: `Report for ${f.city}` } }),
      listingAlert: async () => ({ ok: false, reason: "none" }),
      propertySummary: async () => ({ ok: false, reason: "none" }),
      recommendationDigest: async () => ({ ok: false, reason: "none" }),
      findListingByAddress: async () => null,
    },
  };
}

test("emailAgent drafts and previews; nothing is sent, and 'send it' only points at the draft", async () => {
  const store = new MemoryDraftStore();
  const user = "openclaw:agent-test";
  clearSession(user);
  const r = await emailAgent("Email me the weekly market report for Irvine at jane.doe@gmail.com", user, {}, agentDeps(store));
  assert.equal(r.status, "pending_approval");
  assert.match(r.response, /not sent yet/);
  assert.match(r.response, /To:\* jane\.doe@gmail\.com/);
  assert.match(r.response, /Weekly market report: Irvine/);
  const draft = await store.get(r.data!.draftId!);
  assert.equal(draft?.status, "pending_approval");

  const send = await emailAgent("send it", user, {}, agentDeps(store));
  assert.equal(send.status, "pending_approval");
  assert.equal(send.data?.action, "send_requested");
  // The model is told to call the gated send tool now, not to ask again.
  const guidance = toToolResult(send).content[0]!.text;
  assert.match(guidance, new RegExp(`Call idx_email_send with draftId "${draft!.id}" now`));
  assert.match(toToolResult(r).content[0]!.text, /Do not call idx_email_send now/);
  assert.equal((await store.get(draft!.id))?.status, "pending_approval"); // still not sent

  const cancel = await emailAgent("cancel", user, {}, agentDeps(store));
  assert.equal(cancel.status, "success");
  assert.equal((await store.get(draft!.id))?.status, "discarded");
});

test("emailAgent asks for the address instead of guessing one, then continues the request", async () => {
  const store = new MemoryDraftStore();
  const user = "openclaw:agent-ask";
  clearSession(user);
  const ask = await emailAgent("Email me the weekly market report for Pasadena", user, {}, agentDeps(store));
  assert.equal(ask.status, "needs_input");
  assert.match(ask.response, /email address/);
  assert.equal(store.drafts.size, 0);
  const done = await emailAgent("me@example.com", user, {}, agentDeps(store));
  assert.equal(done.status, "pending_approval");
  assert.match(done.response, /Pasadena/);
});

// ---------------------------------------------------------------------------
// Recipients, headers and content
// ---------------------------------------------------------------------------
test("recipient validation: one plain address, no header injection", () => {
  assert.equal(validateRecipient("buyer@example.com").ok, true);
  for (const bad of ["", "not-an-email", "a@b", "a@example.com, b@example.com", "a@example.com;b@example.com",
    "a@example.com\r\nBcc: everyone@example.com", "Jane <jane@example.com>", "a b@example.com", null]) {
    assert.equal(validateRecipient(bad).ok, false, String(bad));
  }
  assert.equal(extractEmailAddress("send it to Jane.Doe@gmail.com please."), "Jane.Doe@gmail.com");
  assert.equal(maskAddress("jane.doe@gmail.com"), "ja•••@gmail.com");
});

test("drafts with an invalid recipient or unsafe content are refused", async () => {
  const store = new MemoryDraftStore();
  assert.equal((await draftEmail(USER, { kind: "market_report", to: "x@y.com\nBcc: z@w.com", ...content }, store)).ok, false);
  assert.equal(checkContent({ subject: "Hi", html: "<script>alert(1)</script>", text: "" }).ok, false);
  assert.equal(checkContent({ subject: "Hi", html: '<img src=x onerror="alert(1)">', text: "" }).ok, false);
  assert.equal(checkContent({ subject: "Hi", html: '<a href="javascript:alert(1)">x</a>', text: "" }).ok, false);
  assert.equal(checkContent({ subject: "Hi", html: "x".repeat(400_000), text: "" }).ok, false);
  // A subject with a line break is cleaned before drafting, so it can't add headers.
  const r = await draftEmail(USER, { kind: "market_report", to: "a@example.com", subject: "Report\r\nBcc: z@w.com", html: "<p>x</p>", text: "x" }, store);
  assert.ok(r.ok && !/[\r\n]/.test(r.draft.subject));
  assert.equal(store.drafts.size, 1);
});

test("content hash covers recipient, subject and both bodies", () => {
  const base = { to: "a@example.com", subject: "S", html: "<p>h</p>", text: "t" };
  const h = contentHash(base);
  for (const k of ["to", "subject", "html", "text"] as const) {
    assert.notEqual(contentHash({ ...base, [k]: base[k] + "!" }), h, k);
  }
});

// ---------------------------------------------------------------------------
// Never expose credentials
// ---------------------------------------------------------------------------
test("secrets are redacted from errors and logs", () => {
  const secret = "abcd efgh ijkl mnop";
  const msg = redactSecrets(`Invalid login for user with password ${secret}; AUTH PLAIN AGpvZUBnbWFpbC5jb20Ac2VjcmV0 pass=hunter2`, [secret]);
  assert.ok(!msg.includes(secret));
  assert.ok(!msg.includes("AGpvZUBnbWFpbC5jb20Ac2VjcmV0"));
  assert.ok(!msg.includes("hunter2"));
});

test("a Gmail failure that echoes the password reaches the user redacted", async () => {
  const store = new MemoryDraftStore();
  const leaky: EmailTransport = { name: "gmail", send: async () => { throw new Error("auth failed for pass=supersecretpw"); } };
  const d = await newDraft(store);
  const token = await approve(store, d);
  const out = await sendApprovedEmail(d.id, USER, token, { store, transport: leaky });
  assert.equal(out.ok, false);
  assert.ok(!(out as { reason: string }).reason.includes("supersecretpw"));
  assert.ok(!((await store.get(d.id))?.error ?? "").includes("supersecretpw"));
});

test("the email password is not part of config (so settings logs can't print it)", async () => {
  const { config } = await import("../../src/config.ts");
  assert.ok(!("password" in config.email));
  assert.ok(!JSON.stringify(config.email).toLowerCase().includes("password"));
});

// ---------------------------------------------------------------------------
// The outbox transport writes a real .eml
// ---------------------------------------------------------------------------
test("outbox transport writes the approved email as an .eml file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "idx-outbox-"));
  const store = new MemoryDraftStore();
  const d = await newDraft(store);
  const token = await approve(store, d);
  const out = await sendApprovedEmail(d.id, USER, token, { store, transport: outboxTransport(dir) });
  assert.equal(out.ok, true);
  const files = await readdir(dir);
  assert.equal(files.length, 1);
  assert.match(files[0]!, new RegExp(`${d.id}\\.eml$`));
  const eml = await readFile(join(dir, files[0]!), "utf8");
  assert.match(eml, /^To: buyer@example\.com$/m);
  assert.match(eml, /^Subject: Weekly market report: Irvine$/m);
  assert.match(eml, new RegExp(`X-IDX-Draft-Id: ${d.id}`, "i"));
});

test("turn hint: 'Send' after a draft points the model at idx_email_send and narrows the tools", async () => {
  const store = new MemoryDraftStore();
  const deps = gateDeps(store);
  // No draft waiting, or an ordinary message: no hint.
  assert.equal(await emailTurnHint({ prompt: "", currentUserMessage: "Send" }, { sessionId: "s1" }, deps), undefined);
  const d = await newDraft(store, "openclaw:s1");
  assert.equal(await emailTurnHint({ prompt: "", currentUserMessage: "Find homes in Irvine" }, { sessionId: "s1" }, deps), undefined);
  assert.equal(await emailTurnHint({ prompt: "Send" }, { sessionId: "s1" }, deps), undefined); // no current message: don't guess
  assert.equal(await emailTurnHint({ prompt: "", currentUserMessage: "Send" }, { sessionId: "s2" }, deps), undefined); // other chat

  for (const text of ["Send", "send", "Send it", "Yes, send it!"]) {
    const r: any = await emailTurnHint({ prompt: "", currentUserMessage: text }, { sessionId: "s1" }, deps);
    assert.match(r.appendContext, new RegExp(`Call idx_email_send with draftId "${d.id}" now`), text);
    assert.deepEqual(r.toolsAllow, ["idx_email_send", "idx_email_discard"]);
  }
  const cancel: any = await emailTurnHint({ prompt: "", currentUserMessage: "Cancel" }, { sessionId: "s1" }, deps);
  assert.deepEqual(cancel.toolsAllow, ["idx_email_discard"]);
  // The hint never approves anything: the draft is still pending and needs the 👍 gate.
  assert.equal((await store.get(d.id))?.status, "pending_approval");
  assert.equal((await store.get(d.id))?.approvalTokenHash ?? null, null);
});
