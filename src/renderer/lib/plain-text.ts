/**
 * Chat layout redesign: assistant replies render as plain text on the chat
 * surface — no decorative markdown artifacts (no asterisk emphasis, no bold
 * markers). Numbered lists stay because the content warrants them.
 */

// Strip emphasis/bold markers while keeping the words. Handles **bold**,
// *italic*, __bold__, _italic_ — single and paired occurrences.
const EMPHASIS = /(\*\*|__)(.*?)\1|(\*|_)(.*?)\3/g;

export function stripMarkdownEmphasis(text: string): string {
  return text.replace(EMPHASIS, (_m, _b1, bold, _i1, italic) => bold ?? italic ?? '');
}

// Unwrap simple inline code and heading markers so headings render as plain
// text too (the leading "# " markers go, the words stay).
export function plainAssistantText(text: string): string {
  return stripMarkdownEmphasis(text)
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '');
}
