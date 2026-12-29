import { CaptureParser, failure, Parser, ParserResult, success } from "../../types.js";
import { And, Assignment, BashAST, Command, Pipeline, PipelineStage, DoubleQuotedWord, FlagWord, GlobWord, InterpolatedVariableWord, literalWord, LiteralWord, Or, Parens, PathWord, Redirect, ScriptName, SimpleCommand, SingleQuotedWord, VariableWord, Word } from "./types.js";
import { buildExpressionParser, capture, char, committed, digit, eof, fail, not, label, lazy, letter, many, many1, many1WithJoin, manyWithJoin, map, noneOf, num, oneOf, optional, or, peek, sepBy, sepBy1, seq, seqC, seqR, set, space, spaces, str, trace } from "../../index.js";
export const RESERVED_WORDS = [
  "if", "then", "elif", "else", "fi",
  "do", "done", "while", "until", "for", "in",
  "case", "esac", "function",
  "select", "coproc", "time", "[[", "]]",
];

function result<T>(parser: Parser<T>): CaptureParser<T, { result: T }> {
  return capture(parser, "result")
}

function getResult<T>(parser: Parser<{ result: T }>): Parser<T> {
  return (input: string): ParserResult<T> => {
    const result = parser(input);
    if (result.success) {
      return success(result.result.result, result.rest);
    } else {
      return result;
    }
  };
}

import { BARE_WORD_CHAR_STRING, BARE_WORD_START_CHAR_STRING, BRACE_CHAR_STRING, DIGITS, END_OF_FLAGS, FLAG_CHAR_STRING, GLOB_WORD_CHARS, hasAssignmentTilde, hasBraceExpansion, hasGlobChar, INNER_WORD_CHAR_STRING, isDescriptorName, isGlobText, isLoneBrace, LETTERS, STANDALONE_ARGUMENTS, STANDALONE_COMMAND_NAMES } from "./chars.js";

/** Characters allowed inside a VARIABLE name. Deliberately narrower than
 * `wordChars`: a dot or hyphen ends the name, so `$HOME.txt` is `$HOME`
 * followed by the text ".txt", as in bash. */
export const varNameChars: Parser<string> = label(
  "a variable name character",
  oneOf(LETTERS + DIGITS + "_")
);

/** Characters allowed in a flag name or a flag value. Wider than
 * `varNameChars` because filenames routinely contain dots and hyphens
 * (`my-file.txt`).
 *
 * Deliberately excludes `=`, unlike `bareWordChars`: `--format=oneline`
 * splits into a name and a value on that `=`, so a flag name that could
 * swallow it would take the whole thing as the name. */
export const wordChars: Parser<string> = label(
  "a word character",
  oneOf(FLAG_CHAR_STRING)
);

/** Characters allowed in a bare word — a command name, a filename, an
 * argument. Includes `=` because an assignment-shaped ARGUMENT is an
 * ordinary word: `env FOO=bar` passes "FOO=bar" to env in one piece.
 * (A leading assignment is still an assignment: those are parsed before
 * the command name.) */
export const bareWordChars: Parser<string> = label(
  "a word character",
  oneOf(BARE_WORD_CHAR_STRING)
);

/** A bare word may not START with `-`: that is a flag. Without this rule
 * `subcommands` (bare literals, parsed before `args`) swallows a leading
 * flag as a literal and `FlagWord` is unreachable for `ls -la`. A hyphen
 * inside a word (`my-file`) is still fine. */
export const bareWordStartChars: Parser<string> = label(
  "a word character",
  oneOf(BARE_WORD_START_CHAR_STRING)
);

/** The first character of a literal or path word: the bare word start set
 * plus braces (`{a}`). */
const wordStartChars: Parser<string> = label(
  "a word character",
  oneOf(BARE_WORD_START_CHAR_STRING + BRACE_CHAR_STRING)
);

/** Characters after the first one of a literal or path word: the bare
 * word set plus `~` and `^` (`HEAD~1`, `HEAD^`, `main~2`) and braces
 * (`HEAD@{1}`). One set, so each character is one lookup. */
const wordBodyChars: Parser<string> = label(
  "a word character",
  oneOf(BARE_WORD_CHAR_STRING + INNER_WORD_CHAR_STRING + BRACE_CHAR_STRING)
);

/** Refuse a word bash would not read as written: one with a `~` after
 * `=` or `:`, which bash expands (`make DIR=~/x`). */
function rejectAssignmentTilde<T extends { text: string }>(
  result: ParserResult<T>,
  input: string
): ParserResult<T> {
  if (result.success && hasAssignmentTilde(result.result.text)) {
    return failure("A `~` after `=` or `:` is expanded by bash.", input);
  }
  return result;
}

/** Refuse a word bash would not read as written: one whose braces bash
 * could expand (`a{b,c}`, which `braceArgsParser` reads as an argument), a lone brace, which opens or closes a group, or
 * a `{name}` joined to a redirect (`{fd}>log`), which names a descriptor. */
function rejectBraces<T extends { text: string }>(
  result: ParserResult<T>,
  input: string
): ParserResult<T> {
  if (!result.success) {
    return result;
  }
  const text = result.result.text;
  if (hasBraceExpansion(text)) {
    return failure("A brace with a `,` or `..` inside is expanded by bash.", input);
  }
  if (isLoneBrace(text)) {
    return failure("A lone brace opens or closes a group.", input);
  }
  if (isDescriptorName(text) && /^[<>]/.test(result.rest)) {
    return failure("A `{name}` joined to a redirect names a file descriptor.", input);
  }
  return result;
}

/** Characters that end a bare word: whitespace and the operators that
 * separate commands. */
const WORD_END_CHARS = " \t\n\r&|;()<>";

/**
 * Whitespace WITHIN a command: spaces and tabs only.
 *
 * Deliberately not tarsec's `spaces`, which includes `\n`. A newline is a
 * command SEPARATOR, and eating it as whitespace merges commands —
 * `ls\nrm -rf /tmp/x` becomes a single `ls` with arguments, so anything
 * that inspects the command name sees `ls` while bash runs the `rm`.
 */
const blanks: Parser<string> = manyWithJoin(oneOf(" \t"));

/**
 * Require that a word ran all the way to a boundary.
 *
 * Without this a word parser happily matches the FRONT of a longer token
 * — `src` out of `src/main.ts`, `FOO` out of `FOO=bar` — and the leftover
 * (`/main.ts`) matches nothing, so the whole command fails to parse with
 * no indication of why. Stopping mid-token is never right: whatever
 * follows is part of the same word.
 */
function wholeWord<T>(parser: Parser<T>): Parser<T> {
  // The boundary is REQUIRED, not optional: `optional(peek(...))` succeeds
  // whether or not a boundary follows, which makes the whole check a no-op
  // and lets `src` match out of `src/main.ts` again. `eof` covers the word
  // that ends the input, which is the only reason it looked optional.
  return getResult(seqC(result(parser), or(peek(oneOf(WORD_END_CHARS)), eof)));
}

/** An identifier: `[A-Za-z_][A-Za-z0-9_]*`. `manyWithJoin`, not `many1`,
 * so a one-character name (`x=1`, `$A`) is valid. */
const identifierParser: Parser<string> = map(seqR(
  or(letter, char("_")),
  manyWithJoin(varNameChars)
), (result) => result.join(""))

/** The name in `$name` / `${name}`. A lone digit is a positional
 * parameter (`$1`); unbraced, `$12` is `$1` followed by "2". */
export const varNameParser: Parser<string> = trace("varNameParser", or(
  identifierParser,
  digit
))

/** The target of an assignment. Unlike `varNameParser` this refuses a
 * digit: bash runs `1x=1` as a command literally named "1x=1", so
 * recording it as an assignment would misreport what runs. */
export const assignmentNameParser: Parser<string> = trace("assignmentNameParser", identifierParser)

/** Reserved words are refused everywhere, not only at command position:
 * this is a small subset of bash, and refusing to parse something valid is
 * cheaper than mis-parsing it. */
function rejectReservedWord<T extends { text: string }>(
  result: ParserResult<T>,
  input: string
): ParserResult<T> {
  if (result.success && RESERVED_WORDS.includes(result.result.text)) {
    return failure(`Reserved word "${result.result.text}" cannot be used.`, input);
  }
  return result;
}

export const literalWordParser: Parser<LiteralWord> = wholeWord((input: string) => {
  const result = trace("literalWordParser", seqC(
    set("tag", "literal"),
    capture(map(seqR(wordStartChars, manyWithJoin(wordBodyChars)), (r) => r.join("")), "text")
  ))(input)
  return rejectBraces(rejectAssignmentTilde(rejectReservedWord(result, input), input), input);
})

// Slashes are scanned as part of the run rather than used as separators,
// so a LEADING slash is just another character: `sepBy1` needed a segment
// before the first separator, which made every absolute path unparseable.
// A bare "/" and a trailing "/" are both real paths (`ls /`, `ls src/`).
export const pathWordParser: Parser<PathWord> = wholeWord((input: string) => {
  const result = trace("pathWordParser", seqC(
    set("tag", "path"),
    capture(map(seqR(
      or(wordStartChars, char("/")),
      manyWithJoin(or(wordBodyChars, char("/")))
    ), (parts) => parts.join("")), "text")
  ))(input);

  if (result.success) {
    const text = result.result.text;
    if (!text.includes("/")) {
      return failure(`Path must contain at least one "/".`, input);
    }
  }
  return rejectBraces(rejectAssignmentTilde(result, input), input);
})

const globChars: Parser<string> = label("a glob character", oneOf(GLOB_WORD_CHARS));

/** A bare or path word containing at least one glob character. Tried
 * before the literal and path words, which would fail on the `*`. The
 * post-check mirrors the one pathWordParser does for `/`. The first
 * character comes from the start set, so `-*` stays a rejected flag. */
export const globWordParser: Parser<GlobWord> = wholeWord((input: string) => {
  const result = trace("globWordParser", seqC(
    set("tag", "glob"),
    capture(map(seqR(
      or(bareWordStartChars, char("/"), globChars),
      manyWithJoin(or(bareWordChars, char("/"), globChars))
    ), (parts) => parts.join("")), "text")
  ))(input);
  if (result.success && !isGlobText(result.result.text)) {
    return failure("Not a glob.", input);
  }
  return result;
});

export const flagNameParser: Parser<string> = trace("flagNameParser", map(seqR(
  char("-"),
  optional(char("-")),
  many1WithJoin(wordChars)
), (result) => result.join("")))

export const flagWordNameOnlyParser: Parser<FlagWord> = trace("flagWordNameOnlyParser", seqC(
  set("tag", "flag"),
  capture(flagNameParser, "flagName"),
))

/** A flag value is either plain flag text or a glob. A value with a glob
 * character that is not a glob (`--name=a]b`) is refused, the same
 * post-check globWordParser makes, because the renderer would have to
 * quote it and the quoted form reads back as a different word. */
export const flagWordNameAndValueParser: Parser<FlagWord> = trace("flagWordNameAndValueParser", (input: string) => {
  const result = seqC(
    set("tag", "flag"),
    capture(flagNameParser, "flagName"),
    char("="),
    capture(many1WithJoin(or(wordChars, globChars)), "flagValue")
  )(input);
  if (!result.success) {
    return result;
  }
  const flag: FlagWord = result.result;
  const value = flag.flagValue ?? "";
  if (hasGlobChar(value)) {
    if (!isGlobText(value)) {
      return failure("Not a glob.", input);
    }
    flag.valueIsGlob = true;
  }
  return success(flag, result.rest);
})

/** A bare `--`, which ends the flags: `git checkout -- file`. It is a
 * flag whose name is `--`. The words after it are parsed as usual, so a
 * `-x` after it is still tagged a flag; a consumer that honours `--`
 * reads every later word as an operand. */
export const endOfFlagsParser: Parser<FlagWord> = trace("endOfFlagsParser", seqC(
  set("tag", "flag"),
  capture(str(END_OF_FLAGS), "flagName"),
))

export const flagWordParser: Parser<FlagWord> = trace("flagWordParser", wholeWord(or(
  flagWordNameAndValueParser,
  flagWordNameOnlyParser,
  endOfFlagsParser
)))

export const singleQuotedWordParser: Parser<SingleQuotedWord> = trace("singleQuotedWordParser", seqC(
  set("tag", "singleQuoted"),
  char("'"),
  capture(manyWithJoin(noneOf("'")), "text"),
  char("'")
))

// A run of ordinary text inside double quotes. Stops at `$` so an
// expansion is not swallowed as text, and at `\` so an escape is not.
const doubleQuotedLiteralParser: Parser<LiteralWord> = trace("doubleQuotedLiteralParser", map(
  many1WithJoin(noneOf('"$\\')),
  literalWord
))

/** The characters a backslash escapes inside double quotes. Before
 * anything else the backslash is ordinary text: bash prints `"a\zb"` as
 * `a\zb`, but `"a\"b"` as `a"b`. */
const DOUBLE_QUOTE_ESCAPABLE = '"$`\\';

const doubleQuotedEscapeParser: Parser<LiteralWord> = trace("doubleQuotedEscapeParser", or(
  map(seqR(char("\\"), oneOf(DOUBLE_QUOTE_ESCAPABLE)), (results) =>
    literalWord(results[1] as string)),
  map(char("\\"), () => literalWord("\\"))
))

// No alternative can match empty, so `many` below always terminates.
const doubleQuotedPartParser: Parser<Word> = trace("doubleQuotedPartParser", or(
  lazy(() => variableWordParser),
  doubleQuotedEscapeParser,
  doubleQuotedLiteralParser
))

/** Merge adjacent literal parts. An escape splits the text run in three
 * (`a`, `"`, `b`), which is an artifact of how it was parsed rather than
 * anything a consumer should have to reassemble. */
function mergeLiterals(parts: Word[]): Word[] {
  return parts.reduce<Word[]>((merged, part) => {
    const previous = merged[merged.length - 1];
    if (part.tag === "literal" && previous?.tag === "literal") {
      merged[merged.length - 1] = literalWord(previous.text + part.text);
      return merged;
    }
    merged.push(part);
    return merged;
  }, []);
}

/** Double quotes interpolate: `"$HOME"` expands, so the parts are text runs
 * interleaved with variables. Recording the whole thing as literal text
 * would pass a dollar sign through to the command instead of its value.
 *
 * A `$` that starts no supported expansion (`"$(date)"`, a bare `"$"`)
 * fails the parse rather than degrading to text. */
export const doubleQuotedWordParser: Parser<DoubleQuotedWord> = trace("doubleQuotedWordParser", seqC(
  set("tag", "doubleQuoted"),
  char('"'),
  capture(map(many(doubleQuotedPartParser), mergeLiterals), "parts"),
  char('"')
))

/** `$?`, the exit status of the last command. It holds a number, so a
 * consumer can treat it as text it does not know. Only the bare form:
 * `${?}`, `$@`, and `$$` stay rejected. Bash reads `$?x` as `$?` then
 * `x`, which is what a one-character name gives. */
const exitStatusName: Parser<string> = char("?")

export const variableWordNoBracesParser: Parser<VariableWord> = trace("variableWordNoBracesParser", seqC(
  set("tag", "variable"),
  char("$"),
  capture(or(varNameParser, exitStatusName), "name")
))

export const variableWordWithBracesParser: Parser<VariableWord> = trace("variableWordWithBracesParser", seqC(
  set("tag", "variable"),
  char("$"),
  char("{"),
  capture(varNameParser, "name"),
  char("}")
))

export const variableWordParser: Parser<VariableWord> = trace("variableWordParser", or(
  variableWordWithBracesParser,
  variableWordNoBracesParser
))

// A run of ordinary text inside an unquoted word. Slashes are included so
// `$HOME/bin` keeps its suffix; `$` is excluded so a variable is not eaten
// as text.
const interpolatedLiteralParser: Parser<LiteralWord> = trace("interpolatedLiteralParser", map(
  many1WithJoin(or(bareWordChars, char("/"))),
  literalWord
))

// Quoted words are parts too: `"$HOME"/x` and `"a"b` are single words.
// The literal run cannot contain a quote, so these never overlap.
const interpolatedPartParser: Parser<
  LiteralWord | VariableWord | SingleQuotedWord | DoubleQuotedWord
> = trace("interpolatedPartParser", or(
  variableWordParser,
  singleQuotedWordParser,
  doubleQuotedWordParser,
  interpolatedLiteralParser
))

/**
 * An unquoted word that mixes literal text and variables: `$HOME.txt`,
 * `$HOME/bin`, `prefix$NAME`, `$A$B`.
 *
 * These are ONE word in bash. Parsed as separate words they become
 * separate arguments, which changes what the command means — and in an
 * assignment (`PATH=$HOME/bin cmd`) it changes which program runs.
 *
 * Only matches when the word genuinely mixes: two or more adjacent
 * parts, in any combination. A single part keeps its own simpler type, so
 * a plain `file.txt` stays a `LiteralWord` and a lone `$HOME` stays a
 * `VariableWord` rather than every word acquiring a `parts` array a
 * consumer has to walk.
 */
export const interpolatedVariableWordParser: Parser<InterpolatedVariableWord> =
  wholeWord((input: string) => {
    const result = trace("interpolatedVariableWordParser",
      many1(interpolatedPartParser))(input);
    if (!result.success) return result;
    const parts = result.result as InterpolatedVariableWord["parts"];
    // Two or more parts is what makes a word interpolated. A single part
    // keeps its own simpler type: `file.txt` stays a LiteralWord, `$HOME`
    // a VariableWord, `"a b"` a DoubleQuotedWord.
    if (parts.length < 2) {
      return failure("Not an interpolated word: nothing to interpolate.", input);
    }
    return success(
      { tag: "interpolatedVariable", parts } satisfies InterpolatedVariableWord,
      result.rest
    );
  })

/** Every word that is not a glob, in the order they are tried. */
const plainWordParsers: Parser<Word>[] = [
  flagWordParser,
  // Before every single-part parser: each of those would match only the
  // FIRST part of an interpolated word and leave the rest to become a
  // separate argument.
  interpolatedVariableWordParser,
  singleQuotedWordParser,
  doubleQuotedWordParser,
  variableWordParser,
  pathWordParser,
  literalWordParser,
];

/** One of `words`, standing alone as a whole word. Each word checks its
 * own boundary, so the order of the list does not matter: `!=` is never
 * read as `!` followed by `=`. */
function standaloneWordParser(words: readonly string[]): Parser<LiteralWord> {
  return or(...words.map((word) => wholeWord(map(str(word), literalWord))));
}

/** `[`, `]`, `!` or `!=` as an argument (see `STANDALONE_ARGUMENTS`).
 * Tried before the glob parser, which would take `[` as a glob. */
export const standaloneArgumentParser: Parser<LiteralWord> = trace("standaloneArgumentParser",
  standaloneWordParser(STANDALONE_ARGUMENTS))

/** The boundary check sits on the whole word, not only on the bare-word
 * alternatives. A quoted or variable word is one word with whatever
 * follows it (`$HOME/*.ts`, `'a'~`); the interpolated parser absorbs the
 * parts it knows, and anything left over must end the word, or the
 * command is rejected. Without this, the leftover (`/*.ts`, `~`) would
 * parse as a SECOND word and the rendered text would run a different
 * command. */
export const wordParser: Parser<Word> = trace("wordParser", wholeWord(or(
  standaloneArgumentParser,
  globWordParser,
  ...plainWordParsers,
)))

/** A redirect target is any word but a glob: `> *.txt` is rejected. */
export const redirectTargetParser: Parser<Word> = trace("redirectTargetParser", wholeWord(or(
  ...plainWordParsers,
)))

/** A command name. Of the standalone words only `[` names a command (see
 * `STANDALONE_COMMAND_NAMES`). */
export const scriptNameParser: Parser<ScriptName> = trace("scriptNameParser", or(
  standaloneWordParser(STANDALONE_COMMAND_NAMES),
  pathWordParser,
  literalWordParser,
))

export const emptyAssignmentParser: Parser<Assignment> = trace("emptyAssignmentParser", seqC(
  set("tag", "assignment"),
  capture(assignmentNameParser, "name"),
  char("="),
  set("value", null)
))

export const assignmentWithValueParser: Parser<Assignment> = trace("assignmentWithValueParser", seqC(
  set("tag", "assignment"),
  capture(assignmentNameParser, "name"),
  char("="),
  capture(wordParser, "value")
))

export const assignmentParser: Parser<Assignment> = trace("assignmentParser", or(
  assignmentWithValueParser,
  emptyAssignmentParser
))

// No `<<` or `<<<`: a heredoc's body lives on the lines AFTER the
// command, so `cat <<EOF` is not a redirect to a file named "EOF".
// Parsing it as one is a silent mis-parse; leaving the operator out means
// the `<` alternative fails on the second `<` and the command is rejected
// instead. Longest alternative first, so `>>` beats `>`.
const fdRedirectOp: Parser<string> = or(str(">>"), str(">"), str("<"));

// `&>` takes NO file descriptor. Bash reads the `2` in `cmd 2&> f` as an
// ordinary argument, so accepting `2&>` as "fd 2" makes that argument
// vanish from the AST — a silent mis-parse, not a rejection.
const bareRedirectOp: Parser<string> = str("&>");

// `2>&1` and `>&2`: one stream duplicated onto another. The target is one
// digit and nothing else; `2>&12`, `2>& 1` and `2>&out` are rejected
// rather than read as a dup followed by something. Tried first because
// the fd form would otherwise consume `2>` and fail on `&1`.
const dupRedirectParser: Parser<Redirect> = seqC(
  set("tag", "redirect"),
  optional(capture(map(num, parseInt), "fd")),
  capture(str(">&"), "op"),
  capture(wholeWord(map(digit, literalWord)), "target")
);

export const redirectParser: Parser<Redirect> = trace("redirectParser", or(
  dupRedirectParser,
  seqC(
    set("tag", "redirect"),
    optional(capture(map(num, parseInt), "fd")),
    capture(fdRedirectOp, "op"),
    blanks,
    capture(redirectTargetParser, "target")
  ),
  seqC(
    set("tag", "redirect"),
    capture(bareRedirectOp, "op"),
    blanks,
    capture(redirectTargetParser, "target")
  )
))

export const argParser: Parser<Word> = trace("argParser", or(
  flagWordParser,
  wordParser
))

/** Run a parser, then eat any trailing whitespace.
 *
 * The discipline: every token-shaped parser consumes its own TRAILING
 * space, and leading space is eaten once at the start of the command.
 * `sepBy(spaces, ...)` cannot express this — it only puts a separator
 * BETWEEN elements of one group, so the space between the command name
 * and its first argument, or between the last argument and a redirect,
 * had nothing to consume it and the rest of the command was left
 * unparsed. */
function token<T>(parser: Parser<T>): Parser<T> {
  return map(seqR(parser, blanks), (results) => results[0] as T);
}

/** A redirect or an argument, tried in that order.
 *
 * Interleaved rather than parsed as two separate groups, for two reasons.
 * A digit attached to an operator is a FILE DESCRIPTOR, not an argument —
 * bash reads `cmd 3> x` as "redirect fd 3, no arguments" — and args-first
 * would always claim the `3`. And bash allows a redirect anywhere among
 * the arguments (`cmd > out.txt arg`), which two fixed groups reject. */
const argOrRedirectParser: Parser<Word | Redirect> = trace("argOrRedirectParser", or(
  redirectParser,
  argParser
))

const isRedirect = (item: Word | Redirect): item is Redirect =>
  item.tag === "redirect";

/** The most words one brace group may stand for. */
const MAX_BRACE_CHOICES = 100;

/** Text with one brace group and nothing bash would read first: no quote,
 * no `$`, no backslash, no backtick. */
const ONE_BRACE_GROUP = /^([^{}'"$\\`]*)\{([^{}'"$\\`]*)\}([^{}'"$\\`]*)$/;

/** The texts bash makes of a word with one brace group, in order:
 * `a{b,c}d` gives `abd` and `acd`. Null for any other word, among them a
 * range (`{1..3}`), an empty choice (`a{,b}`) and more than one group. */
function braceChoices(text: string): string[] | null {
  const group = ONE_BRACE_GROUP.exec(text);
  if (group === null) {
    return null;
  }
  const [, before, inside, after] = group;
  const choices = inside.split(",");
  if (choices.length < 2 || choices.length > MAX_BRACE_CHOICES || choices.includes("")) {
    return null;
  }
  return choices.map((choice) => before + choice + after);
}

/** The length of the unquoted word at the start of `input`. */
function wordLength(input: string): number {
  let end = 0;
  while (end < input.length && !WORD_END_CHARS.includes(input[end])) {
    end += 1;
  }
  return end;
}

/** An argument with one brace group, as the words bash expands it to:
 * `src/{a,b}.ts` is `src/a.ts` and `src/b.ts`. Bash expands braces before
 * anything else, so each result is read by `argParser` like any other
 * argument, and one it refuses refuses the whole word. Only arguments:
 * a command name, an assignment's value and a redirect's target still
 * refuse a brace bash would expand. */
const braceArgsParser: Parser<Word[]> = trace("braceArgsParser", (input: string) => {
  const length = wordLength(input);
  const texts = braceChoices(input.slice(0, length));
  if (texts === null) {
    return failure("Not a word with one brace group.", input);
  }
  const words: Word[] = [];
  for (const text of texts) {
    const parsed = argParser(text);
    if (!parsed.success || parsed.rest !== "") {
      return failure("A brace group must expand to plain arguments.", input);
    }
    words.push(parsed.result);
  }
  return success(words, input.slice(length));
});

/** `argOrRedirectParser`, with a brace group's words in its place. */
const commandItemsParser: Parser<(Word | Redirect)[]> = or(
  braceArgsParser,
  map(argOrRedirectParser, (item) => [item])
);

/** What follows the assignments of a simple command. */
type CommandBody = {
  command: ScriptName | null;
  items: (Word | Redirect)[];
};

/** A command name, then arguments and redirects in any order. */
const namedCommandBody: Parser<CommandBody> = trace("namedCommandBody", seqC(
  capture(token(scriptNameParser), "command"),
  capture(map(many(token(commandItemsParser)), (items) => items.flat()), "items")
))

/** No command name, so a bare `FOO=bar` line parses. Only redirects may
 * follow (`FOO=1 > out`). Any other word would be the command bash runs:
 * `FOO=1 ! rm x` runs a command named `!`, and `FOO=1 'rm' x` runs `rm`.
 * Reading such a word as an argument would report no command at all. */
const unnamedCommandBody: Parser<CommandBody> = trace("unnamedCommandBody", seqC(
  set("command", null),
  capture(many(token(redirectParser)), "items")
))

const simpleCommandShape = seqC(
  set("tag", "simpleCommand"),
  blanks,
  capture(many(token(assignmentParser)), "assignments"),
  // Bash requires at least one of a command name or an assignment; that
  // check is below.
  capture(or(namedCommandBody, unnamedCommandBody), "body")
)

export const simpleCommandParser: Parser<SimpleCommand> = trace("simpleCommandParser",
  (input: string): ParserResult<SimpleCommand> => {
    const parsed = simpleCommandShape(input);
    if (!parsed.success) return parsed;
    const { assignments, body } = parsed.result as unknown as {
      assignments: Assignment[];
      body: CommandBody;
    };
    const { command, items } = body;
    // Neither a command nor an assignment means nothing was parsed at all;
    // without this every input "succeeds" as an empty command.
    if (command === null && assignments.length === 0) {
      return failure("Expected a command or an assignment.", input);
    }
    return success({
      tag: "simpleCommand",
      assignments,
      command,
      args: items.filter((item): item is Word => !isRedirect(item)),
      redirects: items.filter(isRedirect),
    } satisfies SimpleCommand, parsed.rest);
  }
)

/** An operator in a `&&` / `||` chain, absorbing the whitespace around it.
 * `buildExpressionParser` applies this directly to the remaining input, so
 * it has to eat its own surrounding space; optional, so `a&&b` works too. */
const chainOperator = (symbol: "&&" | "||"): Parser<string> =>
  map(seqR(blanks, str(symbol), blanks), () => symbol);

/**
 * `a && b || c`, plus `( ... )` grouping.
 *
 * Built with `buildExpressionParser` rather than by hand because the naive
 * shape is left-recursive: an `and` parser whose first move is to call the
 * command parser recurses forever on the same input. Here the atom
 * (`simpleCommandParser`) always consumes before any operator is tried.
 *
 * Both operators sit at ONE precedence level, left-associative, because
 * that is what bash does: `a || b && c` is `((a || b) && c)`, not
 * `(a || (b && c))`. Splitting them across two levels would silently
 * change the meaning of every mixed chain.
 */
export const commandParser: Parser<Command> = trace("commandParser", buildExpressionParser<Command>(
  lazy(() => pipelineParser),
  [[
    {
      op: chainOperator("&&"),
      assoc: "left",
      apply: (left, right): And => ({ tag: "and", left, right }),
    },
    {
      op: chainOperator("||"),
      assoc: "left",
      apply: (left, right): Or => ({ tag: "or", left, right }),
    },
  ]],
  // Parentheses are a pipeline STAGE, parsed inside pipelineParser.
  // buildExpressionParser tries its paren parser BEFORE the atom and
  // returns when it succeeds, so a real paren parser here would consume
  // `(a && b)` whole and `(a && b) | c` could never be a pipeline.
  fail("parentheses are parsed as a pipeline stage")
))

/** The `|` of a pipeline, absorbing the whitespace around it. Not `||`,
 * which is a chain operator, and not `|&`, which stays rejected. */
const pipeOperator: Parser<string> =
  map(seqR(blanks, char("|"), not(oneOf("|&")), blanks), () => "|");

const pipelineStage: Parser<PipelineStage> = trace("pipelineStage", or(
  lazy(() => parensParser),
  simpleCommandParser
));

/** `a | b | c`, flat. The operator COMMITS: once a `|` is seen, a missing
 * stage is a parse error, not the end of the pipeline. Without the commit,
 * `sepBy` returns past a matched separator and `ls |` would parse as `ls`.
 * One stage is that command; two or more are a Pipeline. */
export const pipelineParser: Parser<Command> = trace("pipelineParser", map(
  seqR(pipelineStage, many(committed(pipeOperator, pipelineStage))),
  (parsed) => {
    const [first, rest] = parsed as unknown as [PipelineStage, PipelineStage[]];
    if (rest.length === 0) {
      return first;
    }
    const pipeline: Pipeline = { tag: "pipeline", stages: [first, ...rest] };
    return pipeline;
  }
));

export const parensParser: Parser<Parens> = trace("parensParser", seqC(
  set("tag", "parens"),
  char("("),
  capture(lazy(() => commandParser), "command"),
  char(")")
))

/** What separates two commands: a `;` or a newline.
 *
 * The trailing run absorbs blank lines and a `;` followed by a newline,
 * but NOT a second `;` — `echo a ;; echo b` stays a parse error. */
export const commandSeparator = seqR(
  blanks,
  or(char(";"), char("\n"), char("\r")),
  manyWithJoin(oneOf(" \t\n\r"))
)

/** Blank lines before the first command. `simpleCommandParser` only eats
 *  blanks (spaces and tabs), so without this a script starting with a
 *  newline — or any CRLF file — is rejected outright. */
const leadingSeparators: Parser<string> = manyWithJoin(oneOf(" \t\n\r"))

/** Parse a whole script: commands separated by `;` or newlines. */
export function bashParser(input: string): ParserResult<BashAST> {
  const result = trace("bashParser", seqR(
    leadingSeparators,
    sepBy1(commandSeparator, commandParser)
  ))(input);
  if (!result.success) return result;
  const commands = (result.result as unknown as [string, BashAST])[1];
  if (result.rest.trim() !== "") {
    // `result.rest`, not `input`: tarsec derives position from
    // originalInput.length - rest.length, so returning the whole input
    // would report every error at column 1.
    return failure(`Unexpected input after commands: "${result.rest}"`, result.rest);
  }
  return success(commands, result.rest);
}
