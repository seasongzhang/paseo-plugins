import type { PluginTheme } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import { choiceColors } from "./choice-colors";

function themeWithSurface(surface0: string): PluginTheme {
  return {
    colors: {
      surface0,
      surface1: surface0,
      surface2: surface0,
      border: "#cccccc",
      foreground: "#222222",
      foregroundMuted: "#777777",
      accent: "#5068c8",
      accentForeground: "#ffffff",
      statusSuccess: "#16a34a",
      statusWarning: "#d97706",
      statusDanger: "#dc2626",
    },
  };
}

describe("choiceColors", () => {
  it("uses a light blue fill on light themes", () => {
    const colors = choiceColors(themeWithSurface("#f7f7f4"));
    expect(colors).toEqual({ background: "#dbeafe", border: "#93c5fd", text: "#1e40af" });
  });

  it("keeps a light blue fill with darker text on dark themes", () => {
    const colors = choiceColors(themeWithSurface("#141414"));
    expect(colors.background).toBe("#bfdbfe");
    expect(colors.text).toBe("#172554");
  });

  it("reads short hex and rgb() surface colors", () => {
    expect(choiceColors(themeWithSurface("#fff")).background).toBe("#dbeafe");
    expect(choiceColors(themeWithSurface("rgb(20, 20, 20)")).background).toBe("#bfdbfe");
  });
});
