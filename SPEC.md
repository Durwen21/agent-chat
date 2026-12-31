# Spec: Approval inbox (V1)

## Objective
A shop gets emails asking for refunds, replacements and delivery news. An agent reads each one, checks the order and
prepares the fix. A person approves anything that costs money. For shop owners who want help, not a robot with a wallet.

**Success criteria**
1. Runs from a clean clone with no API key.
2. No money moves and no replacement ships without a recorded decision by a person.
3. The amount always comes from the order, never from the email or the AI.
4. If the program is killed at any step and restarted, the customer is paid exactly once and emailed exactly once.
5. If the order changed after the proposal was shown, the old approval does not count.
6. Two emails about one order, both approved, still lead to one payment.
7. Someone writing from a different address learns nothing about the order.

## Stack
Node 22.18+, LangGraph (steps, pausing and resuming), Node's built-in SQLite, no framework in the browser.

## Structure
`src/agent.ts` the steps · `src/policy.ts` the shop's rules · `src/shop.ts` orders, decisions, history · `src/provider.ts` stand-in payment service · `src/checkpoints.ts` LangGraph storage on built-in SQLite · `tests/crash.test.ts` the kill test

## Boundaries
- Always: put money rules in `policy.ts`, with a test.
- Ask first: letting any action skip approval.
- Never: pass an amount from the model to the provider.

## Out of scope (V1)
Real mailboxes and payment providers, staff accounts, attachments.
