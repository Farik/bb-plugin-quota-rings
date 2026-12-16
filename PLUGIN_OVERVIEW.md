Keep subscription quotas in view at the bottom of the BB sidebar, as compact
rings around each provider's icon.

## What you get

- A row of quota indicators above the sidebar footer: a provider icon with up to
  two concentric rings (5 h as a solid arc, a week as 5 segments and a month as 22
  by default; `workdaysPerWeek` / `workdaysPerMonth` change those segment counts).
- Ring colour follows pace: teal within the norm, amber ahead of it, red when the
  window will run out before it resets. A configurable warm-up eases the warning
  threshold from 1000% of the norm at the start of a window to 125% by 10% elapsed.
- A tooltip per indicator: provider, account, each window's usage, time to reset
  and the pace in one sentence.
- A `bb quota-rings snapshot` command that prints the same indicators from a shell.

## How it works

Quotas are read passively from BB's own provider usage and from the
`provider-usage.v1` RPC of any installed usage plugins. The plugin polls no
provider of its own; a second account of the same provider that is not polled
is shown from its last cache only — never polled for the rings. Nothing leaves
the machine except the provider-icon download, and only if you set an icon
source.

## For agents

The bundled skill describes `bb quota-rings snapshot` and the plugin settings,
including `workdaysPerWeek` (5 by default), `workdaysPerMonth` (22 by default) and
the warm-up settings `warmupPercent` (10 by default) and `warmupRatio` (10 = 1000%
by default).
