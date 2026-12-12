/**
 * Week 11 — email workflows against the live database (MySQL; embeddings for
 * the similar-homes digest). Drafts real emails, approves and "sends" them into
 * a temporary outbox (never Gmail), and writes HTML previews of each template to
 * outbox/previews/ so you can open them in a browser.   npm run test:email
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { config } from "../../src/config.ts";
import { closeConnection, query } from "../../src/db/connection.ts";
import { defaultEmailDeps } from "../../src/agents/email/agent.ts";
import { requestApproval } from "../../src/agents/email/approval.ts";
import { composeListingAlert, composeMarketReport, composePropertySummary } from "../../src/agents/email/compose.ts";
import { checkContent } from "../../src/agents/email/guard.ts";
import { sendApprovedEmail } from "../../src/agents/email/send.ts";
import { outboxTransport } from "../../src/agents/email/transport.ts";
import { handleWhatsAppMessage } from "../../src/whatsapp/handler.ts";

const user = `it_email_${Date.now()}`;
const to = `idx-test-${Date.now()}@example.com`;
const deps = defaultEmailDeps();
const previews = join(config.email.outboxDir, "previews");
const transcript: string[] = [];

after(async () => {
  console.log(`\n========== Email transcript ==========\n${transcript.join("\n\n")}\n\nHTML previews: ${previews}\n`);
  await query("DELETE FROM saved_searches WHERE recipient = ?", [to]);
  await query("DELETE FROM email_drafts WHERE user_id = ?", [user]);
  await closeConnection();
});

async function say(message: string) {
  const r = await handleWhatsAppMessage(message, user);
  transcript.push(`👤 ${message}\n🤖 [${r.status}] ${r.response.replace(/\n/g, "\n   ")}`);
  return r;
}

async function preview(name: string, html: string) {
  await mkdir(previews, { recursive: true });
  await writeFile(join(previews, `${name}.html`), html);
}

test("weekly market report template is populated from california_sold", async () => {
  const r = await composeMarketReport({ city: "Irvine", zip: null, subType: null });
  assert.ok(r.ok, !r.ok ? r.reason : "");
  if (!r.ok) return;
  assert.match(r.content.subject, /^Weekly market report: Irvine \(week ending /);
  assert.match(r.content.html, /This week/);
  assert.match(r.content.html, /Last 12 months/);
  assert.match(r.content.html, /Median price/);
  assert.equal(checkContent(r.content).ok, true);
  await preview("market-report-irvine", r.content.html);
});

test("property summary for an active listing (photos, comps)", async () => {
  const [row] = await query<{ L_ListingID: string }>(
    "SELECT L_ListingID FROM rets_property WHERE L_Status = 'Active' AND L_City = 'Irvine' AND LM_Int2_3 > 500 ORDER BY PhotoCount DESC LIMIT 1",
  );
  assert.ok(row, "an active Irvine listing");
  const r = await composePropertySummary(String(row!.L_ListingID));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.match(r.content.html, /Price check against comparable sales/);
  assert.equal(checkContent(r.content).ok, true);
  await preview("property-summary", r.content.html);
});

test("WhatsApp: search, then draft a summary, an alert and a market report; nothing is sent", async () => {
  await say("Find homes in Irvine");
  await say("Under $1.5M");
  await say("3 bedrooms");

  const summary = await say(`email me a summary of #2 at ${to}`);
  assert.equal(summary.status, "pending_approval");
  assert.match(summary.response, /Email draft\* \(not sent yet\)/);
  assert.match(summary.response, /Property summary/);

  const alert = await say("save this search and email me new listings");
  assert.equal(alert.status, "pending_approval");
  assert.match(alert.response, /Saved your search/);

  const report = await say("Email me the weekly market report for Irvine");
  assert.equal(report.status, "pending_approval");
  assert.match(report.response, new RegExp(`To:\\* ${to.replace(/[.]/g, "\\.")}`), "reuses the address from earlier");

  const sent = await query<{ n: number }>("SELECT COUNT(*) AS n FROM email_drafts WHERE user_id = ? AND status = 'sent'", [user]);
  assert.equal(Number(sent[0]!.n), 0);
});

test("send it → approval → delivered to the outbox once; the next alert skips listings already sent", async () => {
  const pending = await deps.drafts.latestPending(user);
  assert.ok(pending, "a waiting draft");
  const sendIt = await say("send it");
  assert.equal(sendIt.status, "pending_approval");
  assert.match(sendIt.response, new RegExp(pending!.id));

  const dir = await mkdtemp(join(tmpdir(), "idx-email-it-"));
  const transport = outboxTransport(dir);

  const send = (id: string, token: unknown) =>
    sendApprovedEmail(id, user, token, { store: deps.drafts, savedSearches: deps.savedSearches, transport });

  // Without the user's approval (no token, or a made-up one): refused.
  assert.equal((await send(pending!.id, undefined)).ok, false);
  assert.equal((await send(pending!.id, "f".repeat(32))).ok, false);

  // The gate stores the token's hash in MySQL; the user taps 👍, and OpenClaw hands the token to the tool.
  const token = await requestApproval(deps.drafts, pending!);
  const ok = await send(pending!.id, token);
  assert.equal(ok.ok, true, ok.ok ? "" : ok.reason);
  assert.equal((await readdir(dir)).length, 1);
  assert.equal((await deps.drafts.get(pending!.id))?.status, "sent");
  transcript.push(`✅ approved and delivered to ${dir}`);

  // Reusing the token, or a fresh approval, still can't resend it.
  assert.equal((await send(pending!.id, token)).ok, false);
  const sentDraft = await deps.drafts.get(pending!.id);
  const fresh = await requestApproval(deps.drafts, sentDraft!);
  assert.equal((await send(pending!.id, fresh)).ok, false);
  assert.equal((await readdir(dir)).length, 1);

  // Send the listing alert too, then check the next alert only has new listings.
  const [alertDraft] = await query<{ id: string }>(
    "SELECT id FROM email_drafts WHERE user_id = ? AND kind = 'listing_alert' AND status = 'pending_approval' ORDER BY created_at DESC LIMIT 1",
    [user],
  );
  const alert = await deps.drafts.get(alertDraft!.id);
  assert.equal((await send(alert!.id, await requestApproval(deps.drafts, alert!))).ok, true);
  const [saved] = await deps.savedSearches.listFor(to);
  assert.ok(saved && saved.sentListingIds.length > 0);
  const next = await composeListingAlert(saved!);
  if (next.ok) {
    for (const id of next.listingIds ?? []) assert.ok(!saved!.sentListingIds.includes(id), `listing ${id} was already sent`);
    await preview("listing-alert", next.content.html);
  }
});

test("cancel discards the waiting draft", async () => {
  const before = await deps.drafts.latestPending(user);
  assert.ok(before);
  const r = await say("cancel");
  assert.equal(r.status, "success");
  assert.equal((await deps.drafts.get(before!.id))?.status, "discarded");
});

test("similar-homes digest (needs embeddings)", async () => {
  await say("Find homes in Irvine");
  const r = await say(`email me homes similar to #1 at ${to}`);
  assert.ok(["pending_approval", "empty"].includes(r.status), r.response);
  if (r.status === "pending_approval") {
    const d = await deps.drafts.latestPending(user);
    await preview("recommendation-digest", d!.html);
  }
});
