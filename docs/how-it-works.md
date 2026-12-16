# How Quota Rings works

The user-facing overview is in the [README](../README.md). This page covers where the rings are
drawn, how colours and identities are computed, where the data comes from, every setting, the CLI
and development.

## Where it sits

An app-wide overlay anchored to the top of the sidebar footer (and above an open plugin card).
BB markup is read, never changed. When the footer is missing, hidden or off screen, nothing is
drawn.

## What is drawn

| Window | Ring |
| --- | --- |
| 5 h | solid arc, filled clockwise from 12 o'clock by usage |
| week | 5 segments by default (`workdaysPerWeek`, 1–7) |
| month | 22 segments by default (`workdaysPerMonth`, 1–31) |

- Cumulative fractional fill: 47% of a week is two full segments and a third at 35%.
- At most two rings: the windows that are furthest ahead of the norm; the outer ring is the
  faster window. A single window means one ring.
- The current segment is marked by an arc on the inner side of the ring, in the ring's colour
  (setting `segmentMark`, off by default).
- Colour follows pace. Norm is the share of the window's time that has passed;
  `r = (used + 0.1·(1−e)) / (e + 0.1·(1−e))`: `r ≤ 1` teal, `1 < r < threshold` amber,
  `r ≥ threshold` red, and always red at 100% used. During the **warm-up** at the start of a
  window the thresholds are eased: `r ≤ A(e)` teal, `A(e) < r < A(e)·redRatio` amber,
  `r ≥ A(e)·redRatio` red (an exhausted window is red regardless). With `segmentSplit` on, week
  and month rings differ before and after the current segment: ahead of the norm — teal before,
  amber after; running out before reset — amber before, red after.
- A second account of the same provider is a separate indicator. An account
  that is only read from cache is never polled for the rings: only its last
  cache; without a cache it is a grey dashed ring, "no data".
- The letter badge (account or pool) is drawn only when two indicators of the same provider
  are on screen.

Hovering or focusing an indicator shows one banner across the full width of the panel above
the rings: provider and account, and for each window the usage, the time to reset and — only
as a warning — the pace.


## Data

Read passively, never polled by this plugin:

- built-in providers — `bb.sdk.system.usageLimits({ refresh: false })`;
- plugins that publish `provider-usage.v1` — discovered through `experimental_discoverRpc`,
  then `listResources` and `getResource({ refresh: false })`;
- plugins and BB usage are read in parallel; every call to a plugin has its own 5 s deadline, so
  a slow resource does not discard the answers of the other resources of the same plugin, and an
  answer that arrives after the deadline is ignored;
- the snapshot is cached for 4.5 minutes; the frontend asks for it at most every 5 minutes and
  only while the tab is visible;
- a confirmed layout save is pushed over the plugin's realtime channel: the signal is published
  only after the write succeeded, and the overlay reads the stored layout with a small
  storage-only call — no snapshot, no source read, and the 5-minute interval is unchanged.

Honest caveat: some usage plugins ignore `refresh` and refresh their own 5-minute cache when it
is stale, so a read can still reach a provider API.

### Identity, stale values and new accounts

Every indicator has an opaque stable identity, kept in the plugin's storage together with its
last known good values. Order and visibility are addressed by that identity, so they survive a
change of source, a failure and a restart. The layout that leaves the plugin — the snapshot, the
CLI and `layout_set` — keeps its old shape and references `account.id`; the stable order is kept
inside.

- Two sources are merged only by the opaque `accountKey` a source provides. Without a shared
  key, sources are never merged by provider name or label: both rows live and update on their
  own, the previous row stays where it was and the unmatched row is appended at the end.
- When a source fails (a resource, `listResources`, a deadline, or the plugin missing from the
  catalogue) the row keeps its place and its last known values, drawn dimmed with a muted dot
  in the top left corner, and the banner says how old the reading is. A row without history
  shows "no data"; the first failure of a resource that is in the list shows "no data" too. An
  answer older than the last successful one does not replace it on screen. The mark is removed
  as soon as a source answers again.
- A row of a previous version that cannot be matched to a source yet stays in the list as
  "no data" until its source id is seen again. Once that source reports the same key as another
  source, the saved row wins and takes over the indexes and the history of the other one.
- An account discovered after the first run is visible by default and pinned at the end of the
  saved order in the same write that discovers it; with an empty order the first snapshot fixes
  the base order. A row that replaced a placeholder of a first failure stands where that
  placeholder stood and inherits its visibility. It is marked with a dot in the top right corner (and "New" in the settings
  list and in the "+N" chip). The mark is cleared only by an explicit action on that row —
  hiding it or moving it. A toggle changes that row's flag alone; a move changes that row's
  place alone. `bb quota-rings layout --reset` picks the base order again.

A confirmed save takes effect at once in every open window: the server announces a stored layout
and the overlay applies it without waiting for the next snapshot, so a move or a toggle is visible
immediately. The stored layout carries a revision: an older snapshot that was already on its way
does not roll the new order back, while a snapshot that has just committed the hidden flags of the
rows it discovered is applied together with them in one update. The storage-only answer of a
confirmed save names the identities its state knows — the registry, not the order, so an explicit
reset does not hide the rows — and an open window drops the rows that state no longer has at the
same moment it applies the layout, while the rows it still knows keep their marks and readings and
new rows wait for the next snapshot. When the state of a changed snapshot cannot be stored, the
snapshot answers with the pair that is still stored: rows that exist only in the refused attempt
appear with the next successful collection, never under the old revision.

The identity is a digest: the `accountKey` of a source is not republished in it, and no raw
error text of a source is published — a stale row carries a short code instead.

## Settings

All settings live in the plugin's own storage and are drawn on the plugin page in three groups:
**Indicator appearance** (icon size, maximum rows, workdays per week and month, red threshold,
warm-up length and start, colour by position, current segment mark), **Provider icons** (source,
provider id → icon name, style) and **Providers and data** (the list of indicators with their
on/off switches). The appearance group also shows the effective warm-up curve as text. BB's declarative
settings are not used, so `bb plugin config` does not see them — use the plugin CLI:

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

`workdaysPerWeek` (default 5, valid 1–7) and `workdaysPerMonth` (default 22, valid 1–31) set
only the number of week/month ring segments and their position-based colouring. They do not
change elapsed time, the pace formula, thresholds or tooltips. Invalid values restore the
corresponding default.

### Warm-up at the start of a window

When the timer starts together with the quota, an early burst makes `r` large for a long time and
the ring warns without a real reason. Two ways to ease it were compared:

- **Hide warnings for the first 10% of the window.** Simple, but a blind spot: 60% of a monthly
  quota spent in the first 3 days is invisible, and at 10% elapsed the warning can appear
  abruptly.
- **Stretch the red threshold from 1000% at the start to 125% at the end of the window.** Keeps
  the idea of a coefficient, but does not work with this pace formula: the largest possible `r`
  falls from 11 at `e = 0` to 5.74 at `e = 0.1`, 1.91 at `e = 0.5` and 1.11 at `e = 0.9`. A
  threshold decreasing linearly from 10 to 1.25 already exceeds that ceiling from `e ≈ 0.01`
  onward — no amber or red would ever be reachable until exhaustion.

The implemented variant combines both: the coefficient is stretched **only inside the first 10%
of the window** (`warmupPercent`), geometrically from `warmupRatio` (default 10 = 1000% of the
norm) to `redRatio` (default 1.25 = 125%), and stays at 125% for the remaining 90%:

`A(e) = (warmupRatio / redRatio)^(1 − e / warmupSpan)`, amber at `r > A(e)`, red at
`r ≥ A(e)·redRatio`; `A(e) = 1` after the warm-up span.

| Elapsed | Amber from | Red from |
| --- | --- | --- |
| 0% | 800% (70% used) | 1000% (90% used) |
| 2% | 528% (52.5% used) | 660% (68% used) |
| 5% | 283% (31.5% used) | 354% (42% used) |
| 10% and later | 100% (10% used) | 125% (14.7% used) |

The curve is continuous at 10% elapsed (no cliff), a genuinely large early burst is still caught,
and 100% used is red at any moment. `warmupPercent` (0–50, default 10; `0` disables the warm-up)
and `warmupRatio` (1.25–20, default 10; at or below `redRatio` there is no warm-up) are shown on
the settings page together with the resulting curve, and are available through
`bb quota-rings config`. Warm-up changes only colours and the warning phrase in the banner: `r`,
window selection and urgency are unchanged.

On first start after an update the previous declarative values are migrated into the plugin's
storage, so an upgrade does not reset anyone's choices.

### Provider icons

Provider marks belong to their owners. This plugin neither ships nor distributes them and does
not depend on any icon package. By default every indicator shows the first letter of the
provider label.

- `iconSource` — an HTTPS URL template with `{name}`, for example
  `https://unpkg.com/@lobehub/icons-static-svg@latest/icons/{name}.svg`;
- `iconMap` — one `provider-id = icon-name` mapping per line;
- `iconStyle` — `mono-tint` (default) recolours the monochrome icon to the theme colour;
  `mono-plate` draws it as is on a plate that follows the theme; `color` uses the colour
  variant from the same source (`{variant}` in the template, or the suffix `-color`).

Icons are downloaded when the setting is saved and on first use, sanitised (no scripts, event
handlers or external references; 64 KB limit) and cached in the plugin's storage; downloads
repeat at most once a day. A failed download or a missing icon falls back to the letter,
without any error in the UI. Confirmed settings are sent to open overlays immediately, and an
icon read is retried with each passive snapshot; neither path adds a provider poll.

The plugin claims no rights to modify protected content. Recolouring and any other treatment of
a mark happen only because you chose that style. If you are in doubt whether using or
recolouring a mark is legitimate, choose another style, or clear the icon source.

### Space under the sidebar footer

The Plugin SDK has no surface that lets a plugin reserve a strip there — nothing shifts the
thread list or the footer — so when the free band under the footer is smaller than the row, the
row is drawn over the bottom rows of the thread list. The row itself does not take clicks, so
the list stays usable; the overlap is visual. A single 1× row needs 28 px, 2× needs 54 px; rows
and size are reduced first, and the row then carries a note. What would remove the overlap: an
SDK surface that reserves a strip in the sidebar footer area, or a bottom inset on the thread
list scroller that a plugin can set.

## CLI

```
bb quota-rings snapshot [--json]          # indicators and their windows
bb quota-rings layout [--reset] [--json]  # order and hidden indicators (stable identities)
bb quota-rings config [--json]            # settings
bb quota-rings config set <key> <value>
```

`snapshot --json` keeps the fields it always had (`id`, `source`, `pluginId`, `providerId`,
`providerLabel`, `accountLabel`, `accountKey`, `mnemonic`, `status`, `statusText`, `windows`,
`observedAt`) and adds `identity`, `stale`, `staleReason` and `isNew`. `layout` keeps its shape
and its meaning: the entries are the `account.id` of the rows this snapshot returns, so existing
consumers and `layout_set` calls by `account.id` keep working. Two rows can share one source id
(an account whose key changed); `identityLayout` carries the same order and visibility by
identity and is what the plugin's own overlay and settings page use. The list is bounded by 200
entries; a save that would exceed the bound is refused with an error and nothing is changed. The
length of a source id is not bounded by the plugin.

## Development

```
npm test             # node --test over the pure modules
npx tsc --noEmit     # types
bb plugin build      # dist/app.js + dist/server.js
bb plugin install .  # local path install
bb plugin reload quota-rings
```

