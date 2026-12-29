/**
 * A deliberately small bash parser: a narrow subset of bash that is either
 * parsed correctly or rejected, never silently mis-parsed. Intended for
 * contexts where acting on a wrong parse is worse than rejecting a command
 * outright — an unsupported construct costs you a rejection, not a wrong
 * answer.
 *
 * `bashParser` is the entry point. It parses a whole script and fails
 * unless the entire input is consumed.
 *
 * ```ts
 * const result = bashParser("git commit -m 'hi'");
 * if (result.success) console.log(result.result);
 * ```
 *
 * The AST is shaped for consumers asking "what command is this, and what
 * does it operate on?" — a `SimpleCommand` carries `command`, `args`,
 * `assignments` and `redirects` as separate fields. There is no
 * `subcommands` field: no syntactic rule separates `git status` from
 * `echo status`, so `args` is one ordered list.
 *
 * SUPPORTED
 * - Simple commands: a name, arguments, and `name=value` assignments
 *   before it. A line that is only an assignment (`FOO=bar`) is a command
 *   with a null `command`.
 * - Words: bare words (letters, digits, and `_ - . = : +`), paths
 *   (any word containing `/`), single and double quotes, `$var` and
 *   `${var}`, and `-f` / `--flag` / `--flag=value` flags.
 * - The exit status `$?`, bare and inside double quotes, as a variable
 *   named `?`. Not braced: `${?}` is rejected.
 * - Globs: an unquoted word containing `* ? [`, kept unexpanded as a
 *   `glob` word (`*.ts`, `~/*.md`). `]` is accepted only inside a glob
 *   word; `a]b` is rejected. Never a command word or a redirect target.
 * - A leading `~` (`~`, `~/x`, `~user/x`), kept as written in a literal
 *   or path word.
 * - `~` and `^` inside a literal or path word (`HEAD~1`, `HEAD^`), which
 *   bash reads as text. A `~` after `=` or `:` is rejected, because bash
 *   expands it there. Not in a flag value: `--since=HEAD~1` is rejected.
 * - One brace group in an argument (`src/{a,b}.ts`), read as the words bash
 *   expands it to: `src/a.ts` and `src/b.ts`. No node says it was a brace.
 * - `--` as an end-of-flags marker (`git checkout -- file`), as a flag
 *   whose name is `--`. Words after it are still parsed as usual, so a
 *   consumer decides what a `-x` after it means.
 * - Double quotes interpolate `$var` and handle `\"`, `\\`, `\$`, `` \` ``.
 * - Words built from adjacent parts: `$HOME/bin`, `"a"b`, `"$HOME"/x`.
 * - Redirects: `>`, `>>`, `<`, and `&>`, with an optional attached file
 *   descriptor on the first three (`2> err.txt`), and the dup forms
 *   `2>&1` / `>&2`: an optional fd, then `>&`, then one digit, no space.
 * - Pipelines (`a | b | c`), flat, binding tighter than `&&` / `||`. A
 *   stage is a simple command or a `( ... )` group.
 * - `&&` / `||` chains (one precedence level, left-associative, as in
 *   bash) and `( ... )` grouping.
 * - Commands separated by `;` or newlines, including CRLF.
 *
 * REJECTED, and worth knowing because a reader would not predict them
 * - `|&`, background (`&`), and `;` inside `( ... )` — so
 *   `(a && b) || c` parses but `a && (b; c)` does not. A `|` must be
 *   followed by its stage on the same line.
 * - A quoted or variable word followed by a glob or a tilde (`$HOME/*.ts`,
 *   `'a'~`). Bash reads those as one word; splitting them would change
 *   the command, so they are rejected.
 * - Reserved words ANYWHERE, not only at command position: `echo if` and
 *   `echo done` are valid bash and are rejected here.
 * - A bare `-` for stdin (`cat -`).
 * - Compound commands: `if`, `for`, `while`, `case`, function definitions.
 * - Command substitution `$(...)`, backticks, arithmetic `$((...))`,
 *   parameter expansion beyond `${name}` (`${x:-y}`), and the special
 *   parameters `$@` / `$$`.
 * - Any other brace expansion: a range (`{1..3}`), an empty choice
 *   (`a{,.bak}`), two groups in a word, a quote or a variable in the word,
 *   and a group in a command name, an assignment or a redirect's target.
 * - Heredocs and here-strings, comments (`#`), and escapes outside double
 *   quotes (`echo a\ b`).
 * - Characters outside the word set above, including `@` and `%`.
 */
export * from "./types.js";
export * from "./astToBash.js";
export * from "./parsers.js";
