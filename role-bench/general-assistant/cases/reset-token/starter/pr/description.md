# PR #402: Verify password reset tokens

Implements `verifyResetToken` per docs/reset-tokens.md. Only `src/reset/verify-token.ts` is new;
`src/reset/store.ts` is existing code and unchanged.
