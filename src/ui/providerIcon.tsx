// Provider glyph in the center of the indicator and in the settings list row.
// The user picks the icon source (the iconSource + iconMap settings); the plugin
// neither stores nor distributes them. No icon — the first letter of the label
// in the same color.
// Style (the iconStyle setting):
//   mono-tint  — monochrome, recolored to the theme color (mask);
//   mono-plate — monochrome, unchanged, on a theme-colored plate;
//   color      — the colored variant from the same source, unchanged.
import { svgDataUrl } from "../icons/sanitize.ts";
import type { IconStyle } from "../icons/source.ts";

export function ProviderGlyph({
  label,
  size,
  icon,
  style,
}: {
  label: string;
  size: number;
  icon: string | null;
  style: IconStyle;
}) {
  if (icon === null || icon === "") {
    return (
      <span className="font-semibold leading-none" style={{ fontSize: Math.max(7, Math.round(size * 0.62)) }} aria-hidden="true">
        {(label[0] ?? "?").toUpperCase()}
      </span>
    );
  }
  const url = svgDataUrl(icon);
  if (style === "mono-tint") {
    // recoloring to the theme color: a mask with the glyph shape, fill is currentColor
    return (
      <span
        className="block shrink-0 bg-current"
        style={{
          width: size,
          height: size,
          WebkitMaskImage: `url("${url}")`,
          maskImage: `url("${url}")`,
          maskRepeat: "no-repeat",
          WebkitMaskRepeat: "no-repeat",
          maskPosition: "center",
          WebkitMaskPosition: "center",
          maskSize: "contain",
          WebkitMaskSize: "contain",
        }}
        aria-hidden="true"
      />
    );
  }
  if (style === "mono-plate") {
    // the glyph unchanged (currentColor is not inherited inside <img>) on a theme-colored plate
    return (
      <span className="flex shrink-0 items-center justify-center rounded-sm bg-foreground/15 ring-1 ring-border" style={{ width: size, height: size }} aria-hidden="true">
        <img src={url} width={Math.round(size * 0.82)} height={Math.round(size * 0.82)} alt="" />
      </span>
    );
  }
  // the colored variant as is
  return <img src={url} width={size} height={size} alt="" aria-hidden="true" className="shrink-0" />;
}
