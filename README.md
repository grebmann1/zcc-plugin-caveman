# Caveman

Caveman is an optional Zana plugin for reducing the command output an agent reads. It offers short replies, a filter for piped output and local usage statistics. It never runs a command on your behalf or changes the model, permissions, reasoning effort or required checks.

## Install

Caveman is an independent Git plugin for Zana 2.8.1 or later with plugin SDK 0.2.0 or later. Once the official listing is available, choose **Caveman** in **Plugins → Browse**, or run `zcc marketplace install caveman@official`. Zana installs the compiled plugin from the revision approved by the catalog. Direct Git installation is disabled by Zana policy.

**Auto requires Caveman 0.3.0 or later. Auto and Compact require a Zana CLI with piped input support.** Check that `zcc --help` lists `--zcc-stdin`. If it does not, use Concise until you have updated the desktop and CLI. No separate service or account is required. Codex uses your existing provider credentials.

## Start with one Project

1. Install **Caveman** and enable the plugin.
2. Open **Settings → Plugins → Caveman** and choose a Project.
3. Select **Auto** to filter large piped results without adding instructions to Codex. Choose **Concise** to request shorter replies, or **Compact** to also suggest filtering noisy commands. Every Project starts **Off**.
4. In Auto or Compact, try **Tests**, **Logs**, **Search** or **Diff**. Try short and long samples, then switch between **Summary** and **Original**. Pasted text stays in the preview panel and does not contribute to usage.
5. Start a new visible, top-level Codex thread. After it runs a command, click **Refresh** in Caveman.

The original Light and Balanced settings and their CLI aliases map to Concise. Existing preferences are preserved on upgrade. Choose Auto or Compact explicitly to start filtering. Open threads keep the instructions they received at launch. Off immediately stops collection. After a plugin reload or restart, start a new thread. CLI Agent terminals, child threads, forks, plugin-launched or hidden conversations and other providers do not receive the rule.

## Auto for noisy commands

Auto decides **whether to shorten output already piped to Caveman**. It does not intercept general shell commands. Zana’s tool completion event arrives after the provider receives the output. Add a pipe once to the command or script you already use. Auto adds no mode-specific instructions to ordinary Codex threads. Compact adds an instruction suggesting the pipe, and the agent decides whether to use it.

The following Bash or Zsh examples assume a new, visible Codex thread in a Project where you selected Auto. Keep `--zcc-stdin` last. The `pipefail` option preserves a failing test status when Caveman succeeds. Use `2>&1` when you need both output streams. The filter cannot see the preceding command's exit status.

```sh
set -o pipefail
pnpm test 2>&1 | zcc caveman auto tests --zcc-stdin
cat build.log | zcc caveman auto logs --zcc-stdin
rg -n 'retry' src | zcc caveman auto search --zcc-stdin
git diff | zcc caveman auto diff --zcc-stdin
```

Auto passes through inputs below **8 KiB**. At or above that threshold, it requires at least **20% fewer UTF-8 bytes** including the summary header and recovery command, or the JSON envelope when requested. If important lines will not fit, it returns the original. Only shortened results get a recovery ID. An existing `zcc caveman compact` pipe follows the stricter Auto rules when Auto is selected. An explicit `auto` pipe also works in Compact mode. Start a new thread after switching modes.

- **Tests and logs** keep failure details, warnings and totals. Obvious passing lines and identical consecutive messages can be collapsed.
- **Auto logs** put recovery instructions above the log block. The JSON field `sourceLines` maps each shortened log row to its first original one-based line number.
- **Search** combines repeated identical hits on consecutive lines of the same file. A list of distinct declarations stays intact.
- **Diff** keeps changed lines and hunk headers, preserves recognized enclosing declarations and limits removal to distant context. Review the original when the full context matters.

### Limits and Compact mode

From an operator shell outside a thread, include `--project <project-id>` before `--zcc-stdin` and on recovery commands. The CLI needs the running desktop control socket. A remote shell without that connection cannot use this filter. Input must be UTF-8 text without NUL bytes, at most 1 MiB, 100,000 lines and 144 KiB after gzip. Combined CLI output is capped at 1 MiB including formatting. If JSON escaping exceeds that limit, try plain text or narrow the input. Oversized responses fail before recording a result. Save important output to a private file first if you need a durable copy. Never rerun a side-effecting command just to inspect output.

Compact uses a more aggressive selection policy.

- **Tests** keeps failures, warnings, nearby context and totals while dropping repeated passing output.
- **Logs** collapses identical lines with a count and prioritizes diagnostic lines. Numbers down the left are original line numbers.
- **Search** prioritizes the first matches per file in numbered search output.
- **Diff** prioritizes file and hunk headers, renames, conflicts, binary changes, untracked paths and security-sensitive edits. A summary cannot replace a complete review.

Short results pass through intact. For larger results, the summary body is limited to 5,600 UTF-8 bytes. Its header reports lines omitted, clipped lines and any priority lines that did not fit. Always inspect the original if information is missing. The original remains available even if the preview stripped terminal colors.

## Retrieve omitted details

Run the `zcc caveman show <id>` command printed with a shortened result. Use the same Project and, for thread calls, the same thread and execution host. Each response returns up to 16,000 UTF-16 code units without splitting a surrogate pair. Copy the next offset printed on stderr to request the next page.

```sh
zcc caveman show <id> [offset] --json
zcc caveman show <id> --lines 12-18 --json
```

Line ranges are one-based and inclusive. Use a smaller range or the offset form for long lines. JSON preserves exact line endings. Concatenate each `text` field and stop when `next` is null. Plain-text CLI output may add a terminating newline. Short output has no recovery reference. Keep IDs private. The plugin retains up to 16 originals in memory across Projects for at most ten minutes of access. Capacity pressure can evict them sooner. Switching modes, clearing history or reloading the plugin removes access. Archived and deleted threads lose their recovery entries when the lifecycle event arrives.

## Usage and privacy

Do not pipe secrets. The CLI sends explicitly piped data to the selected plugin over the local control channel. Compression is not encryption or redaction. The filter never writes originals into the plugin database. Ordinary shell and provider histories may still include the displayed summary or retrieved text.

The **Input compression** panel and `zcc caveman stats --json` report the same in-memory counters. The `compression.netBytesSaved` value is input bytes minus returned bytes minus all recovered bytes. A negative result means the exchange grew. For example, shortening 12,000 bytes to 1,000 and then retrieving 12,000 uses 1,000 extra bytes. Every recovery counts, including repeat reads and page hints. The standard CLI may add a final newline. JSON wrappers can add bytes even when the source passes through.

Preview counts include the plain-text CLI footer when applicable. Previewing text never changes counters. Counters reset on a mode change, a history clear or a plugin reload. Byte changes cannot establish model token or billing savings.

**Observed usage** shows the latest cumulative totals for threads observed in the last 30 days, capped at 10,000 summaries across Projects. Earlier usage in a long thread can be included. Fresh input excludes cached input. Output includes reasoning. Missing or decreasing counters may leave a thread incomplete. A snapshot can lag a turn. Only the 512 most recently admitted sessions are tracked in memory.

Expand **Tool activity** for counts, reported sizes, duration, failures and cancellations. A zero size means an empty result. An unknown size means the host supplied no size. Notifications are best effort. Codex reports commands and file changes separately. Shell searches and tests count as commands. Other names are discarded. Older summaries appear as **Earlier observations**.

The local database contains Project and thread IDs, rule version, mode, time and numeric counters. It stores no commands, prompts, replies or result text. To erase records, expand **Measurement details**, choose **Clear history** and approve the Project in the desktop sheet. This stops tracking open sessions but leaves the mode unchanged. Select Off and disable or uninstall the plugin to stop using it.

## CLI controls

```sh
zcc caveman status
zcc caveman on
zcc caveman mode auto
zcc caveman mode concise
zcc caveman mode compact
zcc caveman stats --json
zcc caveman off
```

`on` selects Compact. Stats and status return the same Project summary. History clearing requires the desktop approval sheet. There is no cross-plugin mutation API.


## Development

Use Node 22.19 or later, pnpm 11.25.0 and the Zana CLI on your PATH. The CLI provides the plugin compiler and shared UI. The committed JavaScript bundles run without a development checkout.

```sh
pnpm install --frozen-lockfile
zcc plugin types . --check
pnpm typecheck
pnpm build
pnpm test
```

Set `CAVEMAN_DENO` to the absolute path to a trusted Deno 2 executable to include the optional isolated evaluator tests. See [benchmark instructions](benchmark/README.md).

For integration tests only, set `ZANA_CHECKOUT` to a prepared disposable checkout of [Zana](https://github.com/salesforce/zana) with CLI stdin support. Run `pnpm test:host` for SDK, UI and provider checks, or `pnpm test:host --electron` for the Git installation and scripted Codex tests. These commands stage tests in a temporary folder in that checkout and clean up afterward. The Electron build may regenerate artifacts there.

## Releases

Build and test before committing. Commit both JavaScript bundles, their metadata and the manifest together. Publish a new immutable revision and update catalog references to the same tested commit. The package uses Git distribution and is private to npm.
