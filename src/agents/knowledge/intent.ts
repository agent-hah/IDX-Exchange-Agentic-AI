import { parseMarketQuery } from "../marketStats/parser.ts";

/**
 * Week 8 — recognize knowledge questions: definitions of real estate terms
 * and questions about the MLS fields and tables. Pure functions (no database).
 *
 *   "What does DOM mean?"                    → knowledge
 *   "What is a list-to-close ratio?"         → knowledge
 *   "What columns are in california_sold?"   → knowledge
 *   "What is the median price in Irvine?"    → not knowledge (market stats for a place)
 */

// "what does X mean", "what is a/an X", "define X", "X stands for", "meaning of X", "explain the term X"
const DEFINITION =
  /\b(what\s+(?:does|do)\b.*\b(?:mean|stand for)|what(?:\s+is|\s+are|'s)\s+(?:a|an)\b|what(?:\s+is|\s+are|'s)\s+(?:meant by|the (?:term|definition|difference))|define|definition of|meaning of|stands? for|explain (?:what|the term|the difference))\b/i;

// Questions about the data itself: tables, columns, fields, schema.
const SCHEMA =
  /\b(rets_property|california_sold)\b|\b(columns?|fields?|schema)\b.*\b(table|database|mls|data(?:set)?)\b|\bwhat (?:columns|fields)\b/i;

// A field name like L_SystemPrice or LM_Int2_3.
const FIELD_NAME = /\b[A-Z]{1,3}_[A-Za-z0-9_]+\b/;

export function isKnowledgeQuestion(text: string): boolean {
  if (SCHEMA.test(text) || FIELD_NAME.test(text)) return true;
  if (!DEFINITION.test(text)) return false;
  // "What is a good time to buy in San Diego?" names a place: that's a market question.
  const { city, zip } = parseMarketQuery(text);
  return !city && !zip;
}
