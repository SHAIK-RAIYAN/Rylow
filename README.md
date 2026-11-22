# Rylow

A terminal-native, multi-provider AI coding agent CLI.

## Monorepo Packages

- `@rylow-ai/cli`: Command-line executable and interactive terminal application.
- `@rylow/protocol`: Core event, message, and schema definitions.
- `@rylow/ai`: Multi-provider LLM adapters, streaming codecs, and credential management.
- `@rylow/core`: Pure event-sourced session store, agent turn runner, and settings manager.
- `@rylow/tools`: Canonical filesystem, grep, and git tool implementations.
- `@rylow/sandbox`: Path jail, command classifier, and process confinement runner.
- `@rylow/tui`: Terminal renderer, color capabilities, and UI components.
- `@rylow/bench`: Benchmark suites and golden frame verifications.
- `@rylow/testkit`: Test fixtures, scenarios, and mock providers.

## Development

```bash
# Install dependencies
npm ci

# Run build
npm run build

# Run tests
npm test

# Run lint and typecheck
npm run lint
npm run typecheck
```

## License

Apache-2.0
