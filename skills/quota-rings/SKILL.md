---
name: quota-rings
description: Read the quota-ring indicators (provider quotas, pace, reset times) and change the plugin settings.
---

# Quota Rings

The plugin draws quota indicators above the BB sidebar footer and exposes the
same snapshot through one command.

## Read the indicators

```
bb quota-rings snapshot          # human-readable
bb quota-rings snapshot --json   # accounts, windows, reset times
```

Each account lists its windows (`five-hour`, `weekly`, `monthly`, `unknown`)
with `usedPercent` and `resetsAt`. A window without a reset time has no norm:
its pace cannot be judged. An account with `status: "no-data"` was not polled —
most often a reserve account that is only read from its last cache.

Each row also carries `identity` (opaque and stable — order and visibility are kept by it),
`stale` with `staleReason` (the values are the last known good state, not the current answer of
the source; the reason is a short code, never the source's error text) and `isNew` (discovered
after the first run and not acted on yet). When a source fails, its rows keep their place and
their last values; a row without history shows "no data". An answer older than the last
successful one does not replace it on screen.

## Settings

```
bb quota-rings config
bb quota-rings config set redRatio 1.5
bb quota-rings config set warmupPercent 10
bb quota-rings config set warmupRatio 10
bb quota-rings config set scale 2
bb quota-rings config set maxRows 2
bb quota-rings config set workdaysPerWeek 5
bb quota-rings config set workdaysPerMonth 22
```

- `redRatio` (default `1.25`): a ring turns red when `r = (used + 0.1) / (norm + 0.1)`
  reaches it; `norm` is the share of the window's time that has passed.
- `warmupPercent` (default `10`, valid 0–50) and `warmupRatio` (default `10` = 1000% of the
  norm, valid above `redRatio` up to 20): warm-up at the start of a window, when the timer
  starts together with the quota. During the first `warmupPercent`% of elapsed time the warning
  threshold eases geometrically from `warmupRatio` at 0% elapsed to `redRatio` at the end of the
  warm-up (1000% → 354% at 5% → 125% at 10% with defaults), then stays at `redRatio`. Amber
  starts one `redRatio` earlier than red; 100% used is always red. `warmupPercent 0` or a
  `warmupRatio` at/below `redRatio` turns the warm-up off. Only colours and the warning phrase
  change: `r`, window selection and urgency stay as they were. The settings page draws the
  effective curve under "Indicator appearance".
- `segmentSplit` (default on): on week and month rings the colour differs before
  and after the current segment — ahead of the norm: teal before, amber after;
  the window will run out before reset: amber before, red after. Off: one colour
  per ring.
- `scale` (default `2`): icon size, 1× or 2×. When 2× does not fit under the sidebar footer, 1× is drawn.
- `maxRows` (default `1`): how many rows may be used (1–4); indicators that do not
  fit go to the «+N» chip.
- `workdaysPerWeek` (default `5`, valid 1–7) and `workdaysPerMonth` (default `22`,
  valid 1–31): the number of segments on the week and month rings. These settings
  do not change elapsed time, pace, thresholds or tooltips.
- `segmentMark` (default off): draw the arc that marks the current segment on week
  and month rings. Ring colours do not depend on it. When there is not enough room under the sidebar footer,
  rows are reduced first, then the size (down to 1×), and the row carries a note.

Order and visibility are edited on the plugin page (Settings → Plugins → Quota
Rings): drag a row by its handle (or use the arrow keys on a focused row) and
flip the Visible/Invisible switch. Indicators missing from that list are appended
by urgency. `bb quota-rings layout --reset` clears the order and hidden list.

Order and visibility are stored by the stable identity of an indicator, so they survive a
change of source, a failure and a restart; `snapshot.layout` and the CLI keep their old shape and
reference the `account.id` of the returned rows, while `snapshot.identityLayout` carries the same
order and visibility by identity for the plugin's own UI. A new account is pinned at the end of the saved order in the same
write that discovers it, and with an empty order the first snapshot fixes the base order. A
toggle changes that row's flag alone and a move changes that row's place alone, so a save from a
page that is out of date does not undo neighbouring edits. An account discovered later is
visible by default and marked "New" until the user hides or moves that row.

## Constraints

- The plugin never polls a provider itself and sends `refresh: false`, but some
  usage plugins ignore that flag and refresh their own cache (5 minutes) when it
  is stale. The snapshot is therefore taken at most once every 5 minutes and only
  while the tab is visible. Do not expect a fresh number right after asking.
- Reserve accounts must not be polled for display: reading them with `refresh: true`
  is the executor router's decision moment, not this plugin's job.
