# Quota Rings

Keep subscription quotas in view at the bottom of the BB sidebar: each provider's icon with up to
two rings around it — the 5-hour window, the week, the month — coloured by how fast you are
spending.

![The same indicator row in the light and the dark theme, split diagonally](docs/screenshots/themes-split.png)

**Privacy:** the plugin reads only what BB and your usage plugins already know. It polls no
provider itself and sends nothing anywhere. The only outgoing request is the provider-icon
download, and only if you set an icon source.

<img src="docs/screenshots/sidebar.png" width="320" alt="The BB sidebar with the quota rings above its footer, half light and half dark theme; the thread list in the middle is cut out">

*The rings sit right above the sidebar footer (here at 1×; the default 2× fits fewer per row in a
narrow sidebar). Below — the same row in each icon style.*

![Indicator row, light theme](docs/screenshots/rings-light.png)
![Indicator row, dark theme](docs/screenshots/rings-dark.png)

## Quick start

1. Install (BB 0.51 or newer):

   ```
   bb plugin install git:https://github.com/Farik/bb-plugin-quota-rings@^0.1.0
   ```

   BB builds the plugin on install. The `^0.1.0` range keeps it on compatible updates.

2. The row appears above the sidebar footer. Out of the box it shows the providers BB itself
   reports usage for — Claude Code and Codex.

3. **More providers** come from usage plugins: any installed plugin that publishes
   `provider-usage.v1` (z.ai, Kimi, MiniMax, Qwen, Ollama and others) is picked up
   automatically, with no setup in this plugin. If you see two rings and expected ten, the
   missing providers have no usage plugin yet.

4. Optional: [set up provider icons](#provider-icons) — until then each indicator shows the first
   letter of the provider.

## How to read a ring

| | What it means |
| --- | --- |
| <img src="docs/screenshots/legend/normal.png" width="56" alt="Two teal rings"> | **Within the norm.** Up to two rings per provider: the two windows furthest ahead of their norm, the more urgent one outside. Teal — you spend no faster than time passes. |
| <img src="docs/screenshots/legend/five-hour.png" width="56" alt="One solid ring"> | **A solid arc** is the 5-hour window, filled clockwise from 12 o'clock. One window — one ring. |
| <img src="docs/screenshots/legend/month.png" width="56" alt="Ring of 22 segments"> | **Segments** are workdays: a week has 5, a month 22 (`workdaysPerWeek`, `workdaysPerMonth`). 47% of a week is two full segments and a third at 35%. |
| <img src="docs/screenshots/legend/ahead.png" width="56" alt="Amber inner ring"> | **Amber — ahead of the norm.** You spend faster than time passes, but not yet enough to run out. |
| <img src="docs/screenshots/legend/running-out.png" width="56" alt="Red and amber ring"> | **Red — runs out before the reset** at this pace (or is already at 100%). With *colour by position* the part before the current segment shows how far ahead you are, the part after it shows the forecast. |
| <img src="docs/screenshots/legend/warm-up.png" width="56" alt="Teal ring early in the week"> | **Warm-up.** An early burst right after a reset does not turn the ring red: here 30% of the week is spent five hours after the reset, and the ring stays teal. The threshold eases from 1000% of the norm to the usual 125% over the first 10% of the window. |
| <img src="docs/screenshots/legend/stale.png" width="56" alt="Dimmed ring with a dot top left"> | **Stale** — dimmed, with a dot in the top-left corner: the source did not answer, the ring shows the last known values. Hover to see how old they are. |
| <img src="docs/screenshots/legend/no-data.png" width="56" alt="Grey dashed ring"> | **No data** — grey dashed ring: the source has not reported this account yet. |
| <img src="docs/screenshots/legend/new.png" width="56" alt="Ring with a dot top right"> | **New** — dot in the top-right corner: an account that appeared since you last arranged the row. It clears when you move or hide that indicator. |
| <img src="docs/screenshots/legend/two-accounts.png" width="112" alt="Two indicators with letter badges"> | **Two accounts of one provider** get a letter badge each, only while both are on screen. |
| <img src="docs/screenshots/legend/more.png" width="28" alt="+9 chip"> | **+N** — indicators that did not fit. Hover for the list with each one's most urgent window; a dot means a new indicator is among them. |
| <img src="docs/screenshots/legend/room.png" width="28" alt="Amber exclamation mark"> | **!** — the size or the number of rows you asked for does not fit under the sidebar footer right now; hover for details. |

Hover or focus any indicator for the details: usage of every window, time to reset and, only as
a warning, the pace. A stale indicator also says how old its reading is.

![Hover banner with a pace warning](docs/screenshots/hover-banner.png)

## Provider icons

The plugin ships no provider marks. Point it at an icon set and map provider ids to icon names —
for example, the [Lobe Icons](https://github.com/lobehub/lobe-icons) static SVG set:

```
bb quota-rings config set iconSource 'https://unpkg.com/@lobehub/icons-static-svg@latest/icons/{name}.svg'
bb quota-rings config set iconMap $'claude-code = claudecode\ncodex = codex\nacp-opencode = opencode\nacp-antigravity = antigravity\nacp-kimi = kimi\nacp-grok = grok\nqwen = qwen\nzai = zai\nminimax = minimax\nollama = ollama\ntencent = tencentcloud'
```

The provider id of every indicator is shown under its name in the settings list (*plugin ·
provider id*). Usage plugins may use their own ids — add a line for each one you see there. The
same fields are on the settings page; the mapping is applied on **Save**.

Icons are downloaded once, cleaned (no scripts or external references) and cached; a missing icon
falls back to the letter. **Icon style** picks between *mono-tint* (recoloured to the theme),
*mono-plate* (as is, on a plate) and *color*. Provider marks belong to their owners; if in doubt
whether a style is fine for a mark, choose another style or clear the icon source.

## Settings

Settings → Plugins → Quota Rings:

![Settings page](docs/screenshots/settings.png)

- **Icon size** — 2× by default; when 2× does not fit under the footer, 1× is drawn.
- **Maximum rows** — 1–4; what does not fit goes to the **+N** chip.
- **Workdays per week / month** — the number of segments on the week and month rings.
- **Red threshold** and **warm-up** — when a ring turns amber and red; the page shows the
  resulting curve.
- **Providers and data** — drag to reorder, switch to hide. Order and visibility survive
  restarts and source failures.

Everything is also available from a shell:

```
bb quota-rings snapshot          # the indicators and their windows
bb quota-rings config            # all settings
bb quota-rings config set maxRows 2
bb quota-rings layout --reset    # back to the default order
```

## FAQ

**Only Claude Code and Codex show up.** Those are the providers BB reports usage for itself. Every
other provider needs a usage plugin that publishes `provider-usage.v1`; once one is installed its
accounts appear on their own, marked as new.

**The rings cover the bottom of the thread list.** BB gives plugins no way to reserve space under
the sidebar footer, so when there is no free strip the row is drawn over the last list rows. The
row does not take clicks — the list underneath stays usable. Fewer rows or 1× reduce the overlap;
the **!** chip tells you when the plugin already had to cut down.

**A ring is red right after the week started.** The warm-up already ignores ordinary early
bursts; red that early means a really large share is gone. If your usage is bursty by nature,
raise *Warm-up length* or *Warm-up start* in the settings.

**An account shows a grey dashed ring.** Its source has not reported it yet, or failed before the
first successful reading. A second account of the same provider is only shown from its source's
cache — this plugin never polls it — and without a cache it stays dashed.

**A ring looks faded.** It is stale: the source did not answer the last time. The ring keeps its
place and last values until the source is back; hover to see the age of the reading.

![Hover banner of a stale indicator](docs/screenshots/hover-stale.png)

**How do I hide a provider or change the order?** In the settings, under *Providers and data*:
drag the handle (or use the arrow keys) and flip the switch.

**Does it cost API calls?** The plugin itself makes none: it reads BB's and the usage plugins'
answers at most every 5 minutes, only while the window is visible. Some usage plugins refresh
their own cache when it is stale, so a read can still reach a provider through them.

## More

- [How it works](docs/how-it-works.md) — colour formula, warm-up maths, data sources, stable
  identities, every setting and the CLI output.
- The bundled agent skill describes the CLI and settings for agents.

## License

MIT, see [LICENSE](LICENSE). Third-party code in the build output is listed in [NOTICE](NOTICE).
