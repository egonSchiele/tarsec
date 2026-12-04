/** The character tables the parser and astToBash share. One table, so a
 * word the parser accepts unquoted is a word the renderer emits unquoted. */

export const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const DIGITS = "0123456789";

/** Characters that are ordinary text to bash wherever they sit in a word:
 * `--json title,body`, `--assignee @me`, `date +%Y`. */
const PLAIN_PUNCTUATION = ",@%";

/** Characters allowed inside a bare word. Includes `=` because an
 * assignment-shaped ARGUMENT is an ordinary word: `env FOO=bar`. */
export const BARE_WORD_CHAR_STRING = LETTERS + DIGITS + "_-.=:+" + PLAIN_PUNCTUATION;

/** Characters a bare word may START with. No `-`: that is a flag. `~`
 * starts a word here (`~/x`, `~user`); inside a word it is one of
 * `INNER_WORD_CHAR_STRING`. */
export const BARE_WORD_START_CHAR_STRING = LETTERS + DIGITS + "_.=:+~" + PLAIN_PUNCTUATION;

/** Characters allowed in a flag name or a flag value. No `=`: it splits
 * `--format=oneline` into a name and a value. The plain punctuation is
 * here so `cut -d, -f1` and `sort -k2,2n` are flags like any other. */
export const FLAG_CHAR_STRING = LETTERS + DIGITS + "_-./" + PLAIN_PUNCTUATION;

/** Characters a literal or path word may hold after its first character,
 * beyond the bare word set. Bash expands `~` only at the start of a word
 * and reads `^` as text outside interactive history, so `HEAD~1` and
 * `HEAD^` are plain words. Not in the bare word set itself: a word built
 * from parts (`$X~/y`, `'a'~`) and a glob still refuse them. */
export const INNER_WORD_CHAR_STRING = "~^";

/** Braces, which a literal or path word may hold at any position when bash
 * would not expand them: `repos/{owner}/{repo}`, `HEAD@{1}`. Not in the
 * bare word set: a word built from parts and a glob still refuse them. */
export const BRACE_CHAR_STRING = "{}";

/** True when bash could brace-expand the text: a `{`, then a `,` or `..`
 * somewhere after it, then a `}` after that. This refuses more than bash
 * expands (`{a..}` is literal to bash), which is the safe direction.
 *
 * Checking between the first `{` and the last `}` gives the same answer as
 * checking every pair, in linear time. A regex with two open-ended runs
 * takes seconds on a few kilobytes of `{,{,{,`. */
export function hasBraceExpansion(text: string): boolean {
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (open === -1 || close < open) {
    return false;
  }
  const inside = text.slice(open + 1, close);
  return inside.includes(",") || inside.includes("..");
}

/** True for `{name}`, a variable name in braces. Joined to a redirect
 * (`{fd}>log`), bash 4.1 and later read it as a file descriptor to open
 * and store in `name`, not as an argument. */
export function isDescriptorName(text: string): boolean {
  return /^\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(text);
}

/** True for a word that is a lone brace, which opens or closes a group. */
export function isLoneBrace(text: string): boolean {
  return text === "{" || text === "}";
}

/** Words that are plain text only when they stand alone: the words of
 * `[ -d x ]`, `[ ! -d x ]` and `[ "$a" != b ]`. A lone `[` or `]` cannot
 * be a bracket expression, and a shell that isn't interactive reads `!`
 * as text in an argument. Joined to other text they mean something else
 * (`[ab]` is a glob), so they are not bare word characters. */
export const STANDALONE_ARGUMENTS: readonly string[] = ["[", "]", "!", "!="];

/** The standalone words that can name a command. `[` is the test
 * command. At the start of a command `!` negates the command after it,
 * and `]` names nothing. */
export const STANDALONE_COMMAND_NAMES: readonly string[] = ["["];

/** True when a `~` follows `=` or `:`. Bash expands that tilde in an
 * assignment-shaped word (`PATH=~/bin:~/tools`), so the word is not the
 * text it shows. */
export function hasAssignmentTilde(text: string): boolean {
  return text.includes("=~") || text.includes(":~");
}

/** The flag that ends the flags: `git checkout -- file`. */
export const END_OF_FLAGS = "--";

/** Characters a glob word may contain beyond a path's. */
export const GLOB_WORD_CHARS = "*?[]";

/** The ones that make a word a glob. A lone `]` is ordinary text in bash:
 * `echo a]b` prints `a]b`. */
export const GLOB_TRIGGER_CHARS = "*?[";

const GLOB_START = new Set(BARE_WORD_START_CHAR_STRING + "/" + GLOB_WORD_CHARS);
const GLOB_BODY = new Set(BARE_WORD_CHAR_STRING + "/" + GLOB_WORD_CHARS);
const GLOB_TRIGGERS = new Set(GLOB_TRIGGER_CHARS);

/** True for text the glob word parser could have produced: a first
 * character from the start set (so `~/*.md` is a glob and `-*` is not),
 * the rest path or glob characters, and at least one trigger. */
export function isGlobText(text: string): boolean {
  if (text.length === 0) return false;
  if (!GLOB_START.has(text[0])) return false;
  let triggered = GLOB_TRIGGERS.has(text[0]);
  for (const character of text.slice(1)) {
    if (!GLOB_BODY.has(character)) return false;
    if (GLOB_TRIGGERS.has(character)) triggered = true;
  }
  return triggered;
}

const GLOB_CHARS = new Set(GLOB_WORD_CHARS);

/** True when any glob character, trigger or not, appears in the text. */
export function hasGlobChar(text: string): boolean {
  for (const character of text) {
    if (GLOB_CHARS.has(character)) return true;
  }
  return false;
}
