import type { PluginTheme } from "@getpaseo/plugin";

export interface ChoiceColors {
  readonly background: string;
  readonly border: string;
  readonly text: string;
}

// Light blue fill for buttons that ask the user to choose the next step, so they
// stand out from the neutral gray controls around them.
const LIGHT: ChoiceColors = { background: "#dbeafe", border: "#93c5fd", text: "#1e40af" };
const DARK: ChoiceColors = { background: "#bfdbfe", border: "#60a5fa", text: "#172554" };

function rgbChannels(color: string): [number, number, number] | null {
  const value = color.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
  if (hex) {
    const full =
      hex.length === 3 || hex.length === 4
        ? hex
            .split("")
            .map((c) => c + c)
            .join("")
        : hex;
    if (full.length === 6 || full.length === 8) {
      return [
        parseInt(full.slice(0, 2), 16),
        parseInt(full.slice(2, 4), 16),
        parseInt(full.slice(4, 6), 16),
      ];
    }
    return null;
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(value);
  if (!rgb) return null;
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
}

function isDarkColor(color: string): boolean {
  const channels = rgbChannels(color);
  if (!channels) return false;
  const [r, g, b] = channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 120;
}

export function choiceColors(theme: PluginTheme): ChoiceColors {
  return isDarkColor(theme.colors.surface0) ? DARK : LIGHT;
}
