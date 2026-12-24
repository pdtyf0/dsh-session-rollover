# Session Rollover

Split long DeepSeek Harness conversations into volumes and continue with a snapshot of the current work. Supports DSH Web and desktop.

## Features

- Counts actual user messages and creates the next volume after the current turn finishes safely. Default threshold: 10 messages. System context and handoff messages do not count.
- Adds a first-message handoff card with todos, all active steps, constraints, file references and unfinished job states. Expand the summary, inspect or copy the full JSON, and navigate to the source volume.
- Displays message count, threshold, volume number and archive state. Each series supports up to 9 volumes; start an independent series with a snapshot to continue beyond that limit.
- Archives previous volumes as read-only. The input-area switch can allow writing again or restore read-only mode, and persists across reloads and restarts.
- Provides **Roll over now**, **New independent conversation** and **Usage guide** in the conversation header's `⋯` menu. Current action labels and the built-in guide are in Chinese.

![Handoff card and task progress](./screenshots/host-rollover.png)

## Getting started

Install and enable `dsh-session-rollover` through the DSH plugin manager or marketplace. Desktop users must select the actual desktop profile and restart the host through the desktop app. Open a main conversation and continue working; rollover waits for a safe point after the threshold is reached. Use the source link to inspect the previous volume.

The optional `dsh-todo-progress` plugin shows live task progress. The handoff card remains a historical snapshot. R3 does not require R2 to split conversations.

## Configuration

| Setting | Default | Meaning |
| --- | --- | --- |
| `mode` | `auto` | `auto`: automatic rollover; `manual`: threshold notice only; `off`: no automatic evaluation |
| `threshold` | `10` | Number of actual user messages |
| `forceAuto` | `false` | Prevent external part markers from switching auto to manual; safety checks still apply |
| `dataDir` | Automatic | Custom local data directory |

Explicit manual actions bypass the mode and count threshold, but still require a safe session state. Subsessions do not roll over automatically. Restoring write access to an archived volume does not restart automatic rollover for that volume.

## Data and limits

Default storage: `<DSH_HOME>/plugin-data/dsh-session-rollover`, or `~/.dsh/plugin-data/dsh-session-rollover` without DSH_HOME. Uninstalling preserves data. Renaming the public package does not change storage or service interfaces. Snapshots may contain conversation constraints and local paths; review them before sharing.

Summaries use deterministic extraction, without another model call or API key. Conversation continuation uses the model configured in DSH. Background jobs are recorded as handles and states; processes are not moved, resumed or restarted. Summary text is limited to 1500 characters and the full handoff message to 16 KiB; oversized handoffs fail with a notice. Automatic failures get at most two further retries, triggered by subsequent user messages. A rollover interrupted by a host or plugin restart finishes automatically on the next start, or retries once after discarding the untitled volume; the old volume keeps its title and content.

Version `1.3.0` supports DSH `0.2.1-rc.5`, `0.2.2-rc.1`, and every 0.x release from `0.3.0-rc.5` onward (`>=0.3.0-rc.5 <1.0.0`). `0.3.0-rc.5` was loaded in an isolated host and profile, where the plugin activated, reported a compatible host, registered its routes and enforced owner authentication; that run also exposed and fixed a panel-route 500 caused by the stricter `connection.authentication` access rule. The ten-message rollover, model and workspace inheritance, todo continuation, archive controls and restart recovery acceptance stays recorded for `0.2.2-rc.1` under version `1.2.0`. Version `1.1.1` excludes `0.2.2-rc.1` and newer hosts; upgrade the plugin while retaining its data directory. This is not full acceptance for production models, Bot group channels or future host versions. Older hosts may omit this long description; the conversation `⋯` menu includes a built-in usage guide.

Replace the old `@deepseek-ai/dsh-session-rollover` dependency and bundle rather than loading both versions. Back up profile configuration and plugin data before upgrading. See the Chinese [publishing and migration guide](./PUBLISHING.md).

[Source](https://github.com/Oak-liuhj/dsh-session-rollover) · [Issues](https://github.com/Oak-liuhj/dsh-session-rollover/issues)

Maintained by Oak-liuhj. Distributed with Apache-2.0 and MIT notices. This is a community plugin, not an official DeepSeek product.
