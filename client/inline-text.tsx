/**
 * Draws one compact string with inline Markdown (code spans, emphasis, links) using nested
 * `<Text>` runs, because Paseo's block `<Markdown>` cannot be nested inside a table cell.
 */
import { openExternalUrl } from "@getpaseo/plugin/client";
import { Text, type StyleProp, type TextStyle } from "react-native";
import { isOpenableHref, parseInlineMarkdown } from "../shared/inline-markdown";

export interface InlineMarkdownTextProps {
  text: string;
  style?: StyleProp<TextStyle>;
  monoStyle?: StyleProp<TextStyle>;
  linkStyle?: StyleProp<TextStyle>;
  /** Background painted behind `code` spans. */
  codeBackgroundColor: string;
  numberOfLines?: number;
  selectable?: boolean;
}

export function InlineMarkdownText({
  text,
  style,
  monoStyle,
  linkStyle,
  codeBackgroundColor,
  numberOfLines,
  selectable,
}: InlineMarkdownTextProps) {
  const spans = parseInlineMarkdown(text);

  if (spans.length === 0) {
    return (
      <Text numberOfLines={numberOfLines} selectable={selectable} style={style}>
        {text}
      </Text>
    );
  }

  if (spans.length === 1 && spans[0].kind === "text") {
    return (
      <Text numberOfLines={numberOfLines} selectable={selectable} style={style}>
        {spans[0].text}
      </Text>
    );
  }

  return (
    <Text numberOfLines={numberOfLines} selectable={selectable} style={style}>
      {spans.map((span, index) => {
        const key = `${index}-${span.kind}`;
        switch (span.kind) {
          case "code":
            return (
              <Text
                key={key}
                style={[monoStyle, { backgroundColor: codeBackgroundColor, borderRadius: 3 }]}
              >
                {span.text}
              </Text>
            );
          case "bold":
            return (
              <Text key={key} style={{ fontWeight: "600" }}>
                {span.text}
              </Text>
            );
          case "italic":
            return (
              <Text key={key} style={{ fontStyle: "italic" }}>
                {span.text}
              </Text>
            );
          case "boldItalic":
            return (
              <Text key={key} style={{ fontWeight: "600", fontStyle: "italic" }}>
                {span.text}
              </Text>
            );
          case "strike":
            return (
              <Text key={key} style={{ textDecorationLine: "line-through" }}>
                {span.text}
              </Text>
            );
          case "link": {
            const href = span.href ?? "";
            const openable = isOpenableHref(href);
            return (
              <Text
                key={key}
                accessibilityRole={openable ? "link" : undefined}
                onPress={openable ? () => void openExternalUrl(href) : undefined}
                style={linkStyle}
              >
                {span.text}
              </Text>
            );
          }
          default:
            return <Text key={key}>{span.text}</Text>;
        }
      })}
    </Text>
  );
}
