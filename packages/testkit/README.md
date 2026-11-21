# @rylow/testkit

Offline testing harness for Rylow. Provides deterministic fake clocks, reproducible ID generators, isolated synthetic fixture repositories, and a scripted mock LLM provider (`mock/scripted`).

---

## Utilities

### 1. FakeClock (`src/clock.ts`)
Controls time deterministically in tests.
```ts
import { FakeClock } from "@rylow/testkit";

const clock = new FakeClock(1700000000000);
clock.advance(5000); // advance 5 seconds
console.log(clock.now()); // 1700000005000
clock.install(); // overrides Date.now()
clock.uninstall(); // restores original Date.now()
```

### 2. Deterministic IDs (`src/ids.ts`)
Generates reproducible ULIDs and prefixed IDs from a seed.
```ts
import { createDeterministicIdGenerator } from "@rylow/testkit";

const ids = createDeterministicIdGenerator(42);
const eventId = ids.nextEventId(); // always identical on every run with seed 42
```

### 3. Fixture Builder (`src/fixtures.ts`)
Creates an isolated git repository from synthetic fixtures in a temporary directory.
```ts
import { createFixture } from "@rylow/testkit";

const fixture = createFixture("ts-small", { git: true });
console.log(fixture.root); // path to temp directory
console.log(fixture.commitSha); // deterministic commit SHA
fixture.cleanup(); // removes temp directory
```

### 4. Scripted Mock Provider (`src/mock-provider/`)
Replays multi-turn LLM interactions from scenario files or objects with strict turn-by-turn verification and fault injection.

```ts
import { createScriptedModelClient, loadScenario } from "@rylow/testkit";

const scenario = loadScenario("packages/testkit/scenarios/edit-and-verify-basic.yaml");
const client = createScriptedModelClient(scenario);

for await (const event of client.stream(request)) {
  console.log(event.type);
}
```

#### Fault Injection
Supported fault kinds:
- `http429`: Rate limit error with optional `retryAfterMs`.
- `http500`: Server error retryable.
- `http401`: Invalid credentials.
- `http400`: Bad request.
- `contextOverflow`: Context length exceeded.
- `disconnectMidStream`: Drops stream abruptly after emitting partial events.
- `malformedToolArgs`: Emits invalid JSON arguments to test agent tool argument repair.
- `emptyResponse`: Emits empty assistant response.

---

## Bundled Synthetic Fixtures

- `ts-small`: Minimal 6-file TypeScript repository with `node --test` tests and an intentional bug in `src/math.ts`.
