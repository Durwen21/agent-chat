import { createHash } from "node:crypto";
import type { Email, Order } from "./shop.ts";

/** What the reader (rules or AI) may say about an email. Nothing here carries an amount. */
export type Reading = { wants: "refund" | "replacement" | "delivery_status" | "other"; orderId: string | null; reason: "damaged" | "wrong_item" | "changed_mind" | "late" | "unknown"; summary: string };

export type Action = { type: "refund"; orderId: string; centavos: number } | { type: "replacement"; orderId: string } | { type: "reply_only" };
export type Proposal =
  | { route: "approve" | "auto"; action: Action; checks: string[]; warnings: string[]; fingerprint: string }
  | { route: "person"; why: string; checks: string[] };

export const RETURN_DAYS = 14;
export const LARGE_REFUND = 5_000_00;
export const pesos = (centavos: number) => `\u20b1${(centavos / 100).toLocaleString("en-PH", { minimumFractionDigits: 2 })}`;
const daysBetween = (from: string, to: string) => Math.floor((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** The shop's rules. The AI's reading is a request; everything that decides an outcome comes from the order. */
export function propose(email: Email, reading: Reading, order: Order | undefined): Proposal {
  const checks: string[] = [];
  const person = (why: string): Proposal => ({ route: "person", why, checks });

  if (!reading.orderId) return person("The email doesn't give an order number.");
  // The same words for "no such order" and "not your order", so nobody can fish for order numbers.
  if (!order || order.email.toLowerCase() !== email.from.toLowerCase()) return person(`Order ${reading.orderId} doesn't match this sender.`);
  checks.push("The sender's address matches the order");

  const approve = (action: Action, warnings: string[] = []): Proposal => ({ route: "approve", action, checks, warnings, fingerprint: fingerprint(action, order) });

  if (reading.wants === "delivery_status") return { ...approve({ type: "reply_only" }), route: "auto" } as Proposal;
  if (reading.wants === "other") return person("This isn't a refund, a replacement or a delivery question.");

  if (order.settled) return person(`Order ${order.id} already had a ${order.settled}.`);
  checks.push("Nothing has been refunded or replaced on this order yet");
  if (!order.deliveredOn) return person("The order hasn't been delivered yet, so there is nothing to return.");
  const days = daysBetween(order.deliveredOn, email.receivedOn);
  if (days > RETURN_DAYS) return person(`It was delivered ${days} days before the email. The limit is ${RETURN_DAYS} days.`);
  checks.push(`Asked ${days <= 0 ? "on the day of" : days === 1 ? "1 day after" : `${days} days after`} delivery, inside the ${RETURN_DAYS}-day limit`);

  const faulty = reading.reason === "damaged" || reading.reason === "wrong_item";
  if (order.finalSale && !faulty) return person("This was a final-sale item and nothing was wrong with it.");
  const warnings = faulty && !email.hasPhoto ? ["No photo was attached"] : [];
  if (reading.wants === "replacement") {
    if (!faulty) return person("A replacement is for damaged or wrong items, and the email doesn't say that.");
    return approve({ type: "replacement", orderId: order.id }, warnings);
  }
  if (order.centavos > LARGE_REFUND) warnings.push(`Large refund: over ${pesos(LARGE_REFUND)}`);
  return approve({ type: "refund", orderId: order.id, centavos: order.centavos }, warnings);
}

/** Identifies exactly what the person was shown. If the order changes before they click, this no longer matches. */
export const fingerprint = (action: Action, order: Order) => createHash("sha256").update(JSON.stringify([action, order])).digest("hex").slice(0, 16);

export function writeReply(email: Email, action: Action, order: Order): string {
  const hello = `Hi ${email.name.split(" ")[0]},`;
  const body = action.type === "refund"
    ? `We've refunded ${pesos(action.centavos)} for order ${order.id} (${order.item}). It goes back to the way you paid and can take up to 7 working days to show.`
    : action.type === "replacement"
      ? `We're sorry about your ${order.item}. A replacement for order ${order.id} is on its way, and you don't need to send the first one back.`
      : order.deliveredOn
        ? `Our records show order ${order.id} (${order.item}) was delivered on ${order.deliveredOn}. If it isn't with you, reply here and a person will look into it.`
        : `Order ${order.id} (${order.item}) is on its way. The courier's estimate is ${order.dueOn}.`;
  return `${hello}\n\n${body}\n\nThe Tindahan team`;
}

/** An approved reply may be reworded, but not to promise a different amount. */
export function replyProblem(reply: string, action: Action): string | null {
  if (!reply.trim()) return "The reply is empty.";
  const amounts = (reply.match(/(?:\u20b1|php|p(?=\d))\s*[\d,]+(?:\.\d+)?|[\d,]+(?:\.\d+)?\s*(?:pesos|php)\b/gi) ?? []).map((a) => Math.round(Number(a.replace(/[^\d.]/g, "")) * 100));
  const allowed = action.type === "refund" ? action.centavos : null;
  const wrong = amounts.find((a) => a !== allowed);
  return wrong === undefined ? null : `The reply mentions ${pesos(wrong)}, but the approved amount is ${allowed === null ? "nothing" : pesos(allowed)}.`;
}
