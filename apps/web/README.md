# Shadow OS Web

Open the workspace at http://localhost:5173. Sign in for PostgreSQL tasks or use browser-only tasks to work locally. Shadow Security shows the signed-in profile, permissions and security activity available to the account.

See the [Core API guide](../../services/core-api/README.md) for startup, owner initialization and verification.

## Shadow Brain context

Each request sends the current draft and as many recent complete question-and-answer pairs as fit. The browser keeps the full visible transcript. Cancelled, failed, interrupted, empty and output-limited replies stay visible, along with their original prompts. Both messages in those incomplete turns are omitted from later requests. An oversized draft stays in the composer so it can be edited.

Input estimates charge one token per three consecutive ASCII letters or digits, rounded up per run, and one token per UTF-8 byte for other text. This gives punctuation, code, Tamil and emoji more room. The estimate adds eight tokens per message for framing. Model tokenizers and templates vary, so actual input usage can be higher or lower. The budget reserves 256 tokens for server instructions and chat framing, plus the requested output allowance. The current discovery API exposes no runtime budget settings. The browser uses explicit request options when provided and otherwise estimates from the verified 2,048-token context and 256-token output defaults. The context panel shows measured usage only when the provider returns it.

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `tsrs` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.
