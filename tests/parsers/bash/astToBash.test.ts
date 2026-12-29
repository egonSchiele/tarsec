/**
 * Tests for astToBash — turning a parsed AST back into a bash command.
 *
 * The headline property is the round trip: for anything the parser
 * produced, emitting and re-parsing must give back an equal AST. String
 * equality is deliberately NOT the property — the AST does not record
 * where a redirect sat among the arguments, and whitespace normalizes.
 */
import { execFileSync } from "child_process";
import { describe, expect, it } from "vitest";
import { astToBash } from "@/lib/parsers/bash/astToBash";
import { bashParser } from "@/lib/parsers/bash/parsers";
import {
  BashAST,
  Command,
  SimpleCommand,
  Word,
  literalWord,
} from "@/lib/parsers/bash/types";

function parse(input: string): BashAST {
  const result = bashParser(input);
  if (!result.success) throw new Error(`parse failed: ${result.message}`);
  return result.result;
}

/** Emit, re-parse, and hand back both ASTs for comparison. */
function roundTrip(input: string): { before: BashAST; after: BashAST; emitted: string } {
  const before = parse(input);
  const emitted = astToBash(before);
  const after = parse(emitted);
  return { before, after, emitted };
}

const firstCommand = (input: string): SimpleCommand =>
  parse(input)[0] as SimpleCommand;

const onlyArg = (input: string): Word => firstCommand(input).args[0];

// ---------------------------------------------------------------------------
// The round-trip property
// ---------------------------------------------------------------------------

describe("round trip", () => {
  const corpus = [
    "cp design/{a.js,b.js} dest/",
    "echo {1,2}>out",
    "echo",
    "echo hello",
    "echo hello world",
    "git status",
    "git log --oneline",
    "git diff HEAD~1 HEAD^",
    "git log origin/main~2",
    "git checkout -- file.txt",
    "git diff main -- src/app.ts",
    "ls -la",
    "ls -la src",
    "cat file.txt",
    "cat src/main.ts",
    "ls | wc -l",
    "grep -rn foo src | head -20 | sort",
    "a | b && c",
    "a && b | c",
    "(a && b) | c",
    "a && (b | c)",
    "cat f 2> err | wc -l",
    "make 2>&1",
    "echo x >&2",
    "cmd >out 2>&1",
    "make 2>&1 | tail -100",
    "ls *.txt",
    "grep foo src/*.ts",
    "cat src/**/*.md",
    "echo '*.ts'",
    "grep -rn x --include=*.ts src",
    "cat ~/notes.txt",
    "echo ~",
    "ls ~/.ssh",
    "cat ~/*.md",
    "cmd --name=[abc",
    "cmd 12>&1",
    "/usr/bin/env node",
    "ls /",
    "echo 'hello world'",
    'echo "hello world"',
    "echo ''",
    'echo "$HOME"',
    "echo $HOME",
    "echo ${HOME}",
    "echo $HOME/bin",
    "echo $HOME.txt",
    'echo "$HOME"/x',
    'echo "a"b',
    "echo $A$B",
    "FOO=bar echo hi",
    "FOO= echo hi",
    "FOO=1 BAR=2 echo hi",
    "FOO=bar",
    "PATH=$HOME/bin cmd",
    "env FOO=bar",
    "echo hi > out.txt",
    "echo hi >> out.txt",
    "grep x < in.txt",
    "cmd 2> err.txt",
    "cmd 3> x",
    "cmd &> all.txt",
    "echo 2 > out.txt",
    "make && echo finished",
    "make || echo failed",
    "a && b && c",
    "a || b && c",
    "(echo hi)",
    "(a && b) || c",
    "echo a; echo b",
    "curl http://example.com",
    "chmod +x run.sh",
    "gcc -I/usr/include main.c",
    "cmd --file=a/b",
    "gh pr view 1 --json title,body",
    "gh pr view 1 --json=title,body",
    "gh issue create --assignee @me",
    "date +%Y",
    "cut -d, -f1 a.txt",
    "sort -k2,2n a.txt",
    "gh api repos/{owner}/{repo}/pulls/1/comments",
    "git show HEAD@{1}",
    "echo {a}",
    "echo x{}y",
    "echo {out} >/dev/null",
    "echo $?",
    'echo "exit=$?"',
    'echo "a$?b"',
    "echo $?x",
    'pnpm test; echo "exit=$?"',
    "[ -d x ] || mkdir x",
    "[ ! -d x ]",
    '[ "$a" != b ]',
    "test ! -e x",
    "echo [ ]",
    "x=! y",
  ];

  it.each(corpus)("re-parses to the same AST: %s", (input) => {
    const { before, after } = roundTrip(input);
    expect(after).toEqual(before);
  });

  it("produces output the parser accepts for every corpus entry", () => {
    for (const input of corpus) {
      const emitted = astToBash(parse(input));
      expect(bashParser(emitted).success, `emitted: ${emitted}`).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Quoting rules
// ---------------------------------------------------------------------------

describe("words", () => {
  it("emits a plain word bare", () => {
    expect(astToBash(onlyArg("echo hello"))).toBe("hello");
  });

  it("emits a path bare", () => {
    expect(astToBash(onlyArg("cat src/main.ts"))).toBe("src/main.ts");
  });

  it("emits a variable", () => {
    expect(astToBash(onlyArg("echo $HOME"))).toBe("$HOME");
  });

  it("emits a flag", () => {
    expect(astToBash(onlyArg("ls -la"))).toBe("-la");
  });

  it("emits a flag with a value", () => {
    expect(astToBash(onlyArg("git --format=oneline"))).toBe("--format=oneline");
  });

  it("emits a single-quoted word", () => {
    expect(astToBash(onlyArg("echo 'a b'"))).toBe("'a b'");
  });

  it("emits a double-quoted word", () => {
    expect(astToBash(onlyArg('echo "a b"'))).toBe('"a b"');
  });

  it("emits a variable inside double quotes", () => {
    expect(astToBash(onlyArg('echo "$HOME"'))).toBe('"$HOME"');
  });

  it("emits an interpolated word with no separator", () => {
    expect(astToBash(onlyArg("echo $HOME/bin"))).toBe("$HOME/bin");
  });
});

describe("quoting text that could not have come from the parser", () => {
  // The parser's word charset cannot produce these, but a consumer can
  // construct them. Emitting them bare would change the command.
  it("quotes a literal containing a space", () => {
    expect(astToBash(literalWord("a b"))).toBe("'a b'");
  });

  it("quotes a literal containing a semicolon", () => {
    expect(astToBash(literalWord("; rm -rf /"))).toBe("'; rm -rf /'");
  });

  it("quotes a literal containing a dollar sign", () => {
    expect(astToBash(literalWord("$HOME"))).toBe("'$HOME'");
  });

  it("quotes an empty literal", () => {
    expect(astToBash(literalWord(""))).toBe("''");
  });

  it("quotes a literal with a tilde bash would expand", () => {
    // `~` is a word character now, but after `=` or `:` bash expands it.
    expect(astToBash(literalWord("DIR=~/x"))).toBe("'DIR=~/x'");
    expect(astToBash(literalWord("a:~b"))).toBe("'a:~b'");
  });

  it("quotes a literal that starts with a caret", () => {
    expect(astToBash(literalWord("^a"))).toBe("'^a'");
  });

  it("leaves a tilde or caret inside a literal bare", () => {
    expect(astToBash(literalWord("HEAD~1"))).toBe("HEAD~1");
    expect(astToBash(literalWord("HEAD^"))).toBe("HEAD^");
  });

  it("leaves braces bash does not expand bare", () => {
    expect(astToBash(literalWord("HEAD@{1}"))).toBe("HEAD@{1}");
    expect(astToBash({ tag: "path", text: "repos/{owner}/{repo}" })).toBe("repos/{owner}/{repo}");
  });

  it("quotes braces bash would expand", () => {
    // Bare, bash would run these as `ab ac` and `x1 x2 x3`.
    expect(astToBash(literalWord("a{b,c}"))).toBe("'a{b,c}'");
    expect(astToBash(literalWord("x{1..3}"))).toBe("'x{1..3}'");
    expect(astToBash({ tag: "singleQuoted", text: "a{b,c}" })).toBe("'a{b,c}'");
  });

  it("quotes a lone brace", () => {
    expect(astToBash(literalWord("{"))).toBe("'{'");
    expect(astToBash(literalWord("}"))).toBe("'}'");
  });

  it("emits a standalone word bare as an argument", () => {
    expect(astToBash(literalWord("["))).toBe("[");
    expect(astToBash(literalWord("!="))).toBe("!=");
  });

  it("quotes a standalone word that cannot name a command", () => {
    // A bare `!` would negate `rm` instead of running a command named `!`.
    const command: SimpleCommand = {
      tag: "simpleCommand",
      assignments: [],
      command: literalWord("!"),
      args: [literalWord("rm")],
      redirects: [],
    };
    expect(astToBash(command)).toBe("'!' rm");
  });

  it("escapes a single quote inside a single-quoted word", () => {
    // bash has no escape inside single quotes; the idiom is to close,
    // emit an escaped quote, and reopen.
    const word: Word = { tag: "singleQuoted", text: "it's" };
    expect(astToBash(word)).toBe("'it'\\''s'");
  });

  it("escapes a double quote inside a double-quoted word", () => {
    const word: Word = { tag: "doubleQuoted", parts: [literalWord('a"b')] };
    expect(astToBash(word)).toBe('"a\\"b"');
  });

  it("escapes a dollar sign inside a double-quoted word", () => {
    const word: Word = { tag: "doubleQuoted", parts: [literalWord("cost: $5")] };
    expect(astToBash(word)).toBe('"cost: \\$5"');
  });
});

describe("fields that cannot be made safe by quoting", () => {
  // Quoting rescues word TEXT: `'; rm -rf /'` is one argument. It cannot
  // rescue a variable name, an assignment target or a redirect operator —
  // quoting those stops them being a variable, a target or an operator at
  // all. The only way to keep the "always safe" guarantee is to refuse.
  it("throws on a variable name that is not an identifier", () => {
    expect(() => astToBash({ tag: "variable", name: "HOME; rm -rf /" })).toThrow();
  });

  it("accepts a valid variable name", () => {
    expect(astToBash({ tag: "variable", name: "HOME" })).toBe("$HOME");
  });

  it("accepts a positional parameter", () => {
    expect(astToBash({ tag: "variable", name: "1" })).toBe("$1");
  });

  it("writes the exit status bare, and never braces it, even before text", () => {
    expect(astToBash({ tag: "variable", name: "?" })).toBe("$?");
    expect(astToBash(parse("echo $?x"))).toBe("echo $?x");
    expect(astToBash(parse('echo "exit=$?"'))).toBe('echo "exit=$?"');
  });

  it("throws on other special parameters", () => {
    expect(() => astToBash({ tag: "variable", name: "@" })).toThrow();
    expect(() => astToBash({ tag: "variable", name: "$" })).toThrow();
  });

  it("throws on an assignment name that is not an identifier", () => {
    expect(() =>
      astToBash({
        tag: "assignment",
        name: "FOO; rm -rf /",
        value: literalWord("b"),
      }),
    ).toThrow();
  });

  it("throws on a redirect operator the parser does not support", () => {
    expect(() =>
      astToBash({ tag: "redirect", op: "; rm -rf /", target: literalWord("f") }),
    ).toThrow();
  });

  it("throws on a file descriptor attached to &>", () => {
    // The parser rejects `2&> f` — bash reads the 2 as an argument — so
    // emitting it would produce something that cannot be read back.
    expect(() =>
      astToBash({ tag: "redirect", fd: 2, op: "&>", target: literalWord("f") }),
    ).toThrow();
  });

  it("accepts a file descriptor on an operator that takes one", () => {
    expect(
      astToBash({ tag: "redirect", fd: 2, op: ">", target: literalWord("err.txt") }),
    ).toBe("2> err.txt");
  });
});

describe("flags with unsafe text", () => {
  // A flag CAN be rescued by quoting: the whole token becomes one
  // argument. It reads back as a quoted word rather than a flag, which is
  // the documented trade for hand-built nodes.
  it("quotes a flag whose value contains a metacharacter", () => {
    expect(astToBash({ tag: "flag", flagName: "-x", flagValue: "; rm -rf /" })).toBe(
      "'-x=; rm -rf /'",
    );
  });

  it("quotes a flag whose name contains a metacharacter", () => {
    expect(astToBash({ tag: "flag", flagName: "; rm -rf /" })).toBe("'; rm -rf /'");
  });

  it("leaves an ordinary flag bare", () => {
    expect(astToBash({ tag: "flag", flagName: "--format", flagValue: "oneline" })).toBe(
      "--format=oneline",
    );
  });
});

describe("a variable followed by text needs braces", () => {
  it("braces a variable when the next part could continue its name", () => {
    // `$Abc` would parse as a variable named "Abc" — a different command.
    const word: Word = {
      tag: "interpolatedVariable",
      parts: [{ tag: "variable", name: "A" }, literalWord("bc")],
    };
    expect(astToBash(word)).toBe("${A}bc");
  });

  it("braces a variable followed by a digit", () => {
    const word: Word = {
      tag: "interpolatedVariable",
      parts: [{ tag: "variable", name: "A" }, literalWord("1")],
    };
    expect(astToBash(word)).toBe("${A}1");
  });

  it("does not brace when the next part cannot continue the name", () => {
    const word: Word = {
      tag: "interpolatedVariable",
      parts: [{ tag: "variable", name: "HOME" }, literalWord("/bin")],
    };
    expect(astToBash(word)).toBe("$HOME/bin");
  });

  it("round-trips a braced variable through the parser", () => {
    const word: Word = {
      tag: "interpolatedVariable",
      parts: [{ tag: "variable", name: "A" }, literalWord("bc")],
    };
    const reparsed = firstCommand(`echo ${astToBash(word)}`).args[0];
    expect(reparsed).toEqual(word);
  });
});

describe("a tilde or caret in a part of a word", () => {
  // The parser refuses `~` and `^` in a word built from parts, so a part
  // holding one is quoted. Bare, the word could not be read back.
  it("quotes a part with a tilde inside", () => {
    const word: Word = {
      tag: "interpolatedVariable",
      parts: [{ tag: "variable", name: "X" }, literalWord("/a~b")],
    };
    expect(astToBash(word)).toBe("$X'/a~b'");
    expect(firstCommand(`echo ${astToBash(word)}`).args).toHaveLength(1);
  });

  it("quotes a part with a caret inside", () => {
    const word: Word = {
      tag: "interpolatedVariable",
      parts: [{ tag: "variable", name: "X" }, literalWord("a^")],
    };
    expect(astToBash(word)).toBe("${X}'a^'");
  });

  it("quotes a part that starts with a tilde", () => {
    // Joined bare this is `a=~/y`, and bash expands the tilde.
    const word: Word = {
      tag: "interpolatedVariable",
      parts: [literalWord("a="), literalWord("~/y")],
    };
    expect(astToBash(word)).toBe("a='~/y'");
  });
});

describe("commands", () => {
  it("emits a simple command", () => {
    expect(astToBash(parse("echo hello world"))).toBe("echo hello world");
  });

  it("emits assignments before the command", () => {
    expect(astToBash(parse("FOO=bar echo hi"))).toBe("FOO=bar echo hi");
  });

  it("emits an assignment with no value", () => {
    expect(astToBash(parse("FOO= echo hi"))).toBe("FOO= echo hi");
  });

  it("emits an assignment-only command", () => {
    expect(astToBash(parse("FOO=bar"))).toBe("FOO=bar");
  });

  it("emits a redirect", () => {
    expect(astToBash(parse("echo hi > out.txt"))).toBe("echo hi > out.txt");
  });

  it("emits a redirect with a file descriptor", () => {
    expect(astToBash(parse("cmd 2> err.txt"))).toBe("cmd 2> err.txt");
  });

  it("emits redirects after the arguments", () => {
    // The AST does not record where the redirect sat, so it goes last.
    expect(astToBash(parse("cmd > out.txt arg"))).toBe("cmd arg > out.txt");
  });

  it("emits an && chain", () => {
    expect(astToBash(parse("make && echo done2"))).toBe("make && echo done2");
  });

  it("emits an || chain", () => {
    expect(astToBash(parse("make || echo failed"))).toBe("make || echo failed");
  });

  it("emits parens", () => {
    expect(astToBash(parse("(echo hi)"))).toBe("(echo hi)");
  });

  it("joins multiple commands with a semicolon", () => {
    expect(astToBash(parse("echo a; echo b"))).toBe("echo a; echo b");
  });
});

describe("a right-nested chain needs parens", () => {
  it("parenthesizes an or nested on the right of an and", () => {
    // Flat, `a && b || c` re-parses left-associatively as Or(And(a,b),c) —
    // a different tree.
    const a = parse("a")[0];
    const b = parse("b")[0];
    const c = parse("c")[0];
    const nested: Command = {
      tag: "and",
      left: a,
      right: { tag: "or", left: b, right: c },
    };
    expect(astToBash(nested)).toBe("a && (b || c)");
  });

  it("does not parenthesize a left-nested chain", () => {
    expect(astToBash(parse("a && b && c"))).toBe("a && b && c");
  });
});

// ---------------------------------------------------------------------------
// Differential: does bash build the argv the AST describes?
// ---------------------------------------------------------------------------

/** Is a bash binary available? The differential assertions below shell
 *  out, so they are skipped rather than failed where bash is missing. */
const hasBash = (() => {
  try {
    execFileSync("bash", ["-c", "exit 0"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const describeIfBash = hasBash ? describe : describe.skip;

describeIfBash("emitted commands run as the AST describes", () => {
  /** Run the emitted text with a function that prints its own argv. */
  function bashArgv(command: string): string[] {
    const script = `cmd() { printf '%s\\0' "$@"; }\nHOME=/h; export HOME\n${command}\n`;
    const out = execFileSync("bash", ["-c", script], {
      encoding: "buffer",
      stdio: ["pipe", "pipe", "ignore"],
    });
    const parts = out.toString("utf8").split("\0");
    parts.pop();
    return parts;
  }

  const cases: [string, string[]][] = [
    ["cmd a b", ["a", "b"]],
    ["cmd 'a b'", ["a b"]],
    ["cmd \"a b\"", ["a b"]],
    ["cmd $HOME/x", ["/h/x"]],
    ["cmd \"$HOME\"/x", ["/h/x"]],
    ["cmd file.txt", ["file.txt"]],
    // Real bash agrees these are plain text: no tilde or history expansion.
    ["cmd HEAD~1 HEAD^ a~b", ["HEAD~1", "HEAD^", "a~b"]],
    ["cmd -- -x", ["--", "-x"]],
    ["cmd HEAD~1:src/x.ts", ["HEAD~1:src/x.ts"]],
    ["cmd title,body @me +%Y -d, --json=a,b", ["title,body", "@me", "+%Y", "-d,", "--json=a,b"]],
    // Real bash agrees a brace with no `,` or `..` inside is plain text.
    ["cmd repos/{owner}/x HEAD@{1} {a} x{}y", ["repos/{owner}/x", "HEAD@{1}", "{a}", "x{}y"]],
    // Real bash agrees these are plain text when they stand alone.
    ["cmd [ ] ! !=", ["[", "]", "!", "!="]],
  ];

  it.each(cases)("%s keeps its argv through a round trip", (input, expected) => {
    const emitted = astToBash(parse(input));
    expect(bashArgv(emitted)).toEqual(expected);
  });

  it("does not let a constructed literal break out into new words", () => {
    // The whole point of quoting on the way out: this must stay ONE
    // argument, not a second command.
    const command: SimpleCommand = {
      tag: "simpleCommand",
      assignments: [],
      command: { tag: "literal", text: "cmd" },
      args: [literalWord("; rm -rf /")],
      redirects: [],
    };
    expect(bashArgv(astToBash(command))).toEqual(["; rm -rf /"]);
  });
});

describe("dup redirects are checked on render", () => {
  it("throws for a dup whose target is not one digit", () => {
    const command: SimpleCommand = {
      tag: "simpleCommand",
      assignments: [],
      command: literalWord("cmd"),
      args: [],
      redirects: [{ tag: "redirect", fd: 2, op: ">&", target: literalWord("out") }],
    };
    expect(() => astToBash(command)).toThrow(/digit/);
  });
});

describe("globs are checked on render", () => {
  it("throws for text that is not a glob the parser could produce", () => {
    const command: SimpleCommand = {
      tag: "simpleCommand",
      assignments: [],
      command: literalWord("ls"),
      args: [{ tag: "glob", text: "*; rm -rf /" }],
      redirects: [],
    };
    expect(() => astToBash(command)).toThrow(/glob/);
  });
});
