/** Words and characters (code points) of a note, for the status bar. */
export function countText(text: string): { words: number; chars: number } {
  const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
  const pairs = (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g) ?? []).length;
  return { words, chars: text.length - pairs };
}
