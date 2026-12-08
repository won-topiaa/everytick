/** The question box: Enter sends, Shift+Enter breaks the line, and Enter that ends a Korean/Japanese/Chinese
 * composition only commits the syllable (isComposing, or keyCode 229 on browsers that report it that way). */
export interface EnterKey { key: string; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean; keyCode?: number }
export const sendsOnEnter = (e: EnterKey) =>
  e.key === "Enter" && !e.shiftKey && !e.altKey && !e.isComposing && e.keyCode !== 229;
