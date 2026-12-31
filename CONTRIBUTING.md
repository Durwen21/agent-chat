# Contributing

1. `npm test` and `npm run typecheck` must pass.
2. Rules about money go in `src/policy.ts`, with a test on both sides of the limit.
3. If you add a step that does something in the outside world, give it a key and add its crash points to `tests/crash.test.ts`.

Good first additions: a real mailbox, partial refunds, sign-in.
