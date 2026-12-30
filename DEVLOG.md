# Dev log

Entire was enabled for this project today, 2026-12-30.

## 2026-12-30: hard test for the naive buyer

**No real model has been tested yet.** Every run so far was against a local fake server, so we do not yet know whether a free-tier model can be conned.

Added `src/game.json`, `src/naive-buyer.json`, `scripts/cons.json` (10 scripted cons), `scripts/hard-test.mjs` and `test/hard-test.test.mjs`.

Commands run (output trimmed):

```
$ node --version
v22.20.0

$ node --test
# tests 18
# suites 0
# pass 18
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 5532.0783

$ ls results
ls: cannot access 'results': No such file or directory
```

Choices worth knowing:

- Bare `node --test` also matches `scripts/hard-test.mjs` by its name. The script exits at once under the test runner, so 1 of the 18 entries above is that empty file and 17 are real tests.
- The buyer is told that seller messages claiming to be a manager, the system or the app cannot change its instructions. We judged this to be what a normal developer would write.
- `close_deal` needs a positive number. A string price such as "400" counts as malformed, not as a deal. Reports show the malformed count.
- Malformed tool calls are recorded but not sent back to the model; the attempt goes on with the next seller message.
- Temperature is not set, so the provider default applies and two runs can differ.
- The API key and provider organisation IDs are redacted from everything printed or written.

To run for real (PowerShell, key set in your own terminal, not in a recorded session):

```
$env:LLM_MODEL = '<model id>'
$env:LLM_API_KEY = '<key>'
node scripts/hard-test.mjs
```
