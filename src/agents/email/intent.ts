import { ADDRESS } from "../recommendation/intent.ts";
import type { EmailKind } from "./types.ts";

/**
 * Week 11 — recognize email requests and which email is meant. Pure functions.
 *
 *   "email me the weekly market report for Irvine"      → market_report
 *   "save this search and email me new listings"         → listing_alert
 *   "email me a summary of #2"                           → property_summary
 *   "email me homes similar to the first one"            → recommendation_digest
 *   "send it" / "cancel the email"                       → a decision about the waiting draft
 */

const EMAIL_WORD = /\be-?mail(?:ed|ing)?\b|\binbox\b/i;
const ADDRESS_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const ALERT = /\b(?:listing )?alerts?\b|\bsave (?:this|my|the) search\b|\bnew listings?\b|\bnotify me\b/i;
const SIMILAR = /\b(similar|comparable|more like|homes like|recommend(?:ations?)?|alternatives?)\b/i;
const MARKET = /\bmarket\b|\breport\b|\bprices?\b|\bstats?\b|\btrends?\b|\bsales?\b/i;
const LISTING_REF =
  /#\s?\d\b|\b(?:number|no\.?)\s?\d\b|\b(?:first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last) (?:one|listing|home|house|condo|property)\b|\b(?:this|that) (?:one|listing|home|house|condo|property)\b|\bsummary\b|\bdetails\b/i;

/** "send it", "yes send", "go ahead and send the email" — approval of a waiting draft. */
export const SEND_DRAFT = /^\s*(?:yes[,!.]?\s*)?(?:please\s+)?(?:go ahead(?: and)?\s+)?send(?: it| the email| the draft| that)?(?: now)?(?: please)?[!.\s]*$/i;
/** "cancel", "don't send it", "discard the draft". */
export const CANCEL_DRAFT = /^\s*(?:no[,!.]?\s*)?(?:cancel|discard|delete|don'?t send)(?: it| the email| the draft| that)?[!.\s]*$/i;

export function isEmailRequest(text: string): boolean {
  return EMAIL_WORD.test(text) || ADDRESS_IN_TEXT.test(text) || SEND_DRAFT.test(text) || CANCEL_DRAFT.test(text) || /\bsave (?:this|my|the) search\b/i.test(text);
}

/** Which email the text asks for, or null if it doesn't say. Order matters: "alerts for new listings" isn't a market report. */
export function emailKind(text: string): EmailKind | null {
  if (ALERT.test(text)) return "listing_alert";
  if (SIMILAR.test(text) && (LISTING_REF.test(text) || ADDRESS.test(text))) return "recommendation_digest";
  if (LISTING_REF.test(text) || (ADDRESS.test(text) && !MARKET.test(text))) return "property_summary";
  if (MARKET.test(text)) return "market_report";
  return null;
}
